/// <reference types="vite/client" />
import { L, setLocale } from '../i18n';
import { ensureCheerpJLoader, LWJGL_SHIM_JAR_URL } from '../launcher/boot';
import { installConsoleLogCapture } from '../launcher/logCapture';
import {
  attachLoopbackServerPort,
  configureMineWebNet,
  createNetNatives,
  detachLoopbackServerPort,
  fetchJavaHttp,
} from '../natives/net';
import { createComputePool, type ComputePool } from './computePool';
import type {
  MainToServerWorkerMessage,
  ServerWorkerLaunchConfig,
  ServerWorkerStatusState,
  ServerWorkerToMainMessage,
} from './protocol';

const COMPAT_VANILLA_JAR_URL = '/mineweb-compat-vanilla.jar';

const NON_SYNC_DIRECT_NET_NATIVES = new Set<string>([
  'Java_org_lwjgl_system_MineWebNetBridge_selectorWait',
  'Java_org_lwjgl_system_MineWebNetBridge_socketWaitConnect',
  'Java_org_lwjgl_system_MineWebNetBridge_socketReadBlocking',
]);

const SERVER_LOG4J2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Configuration status="WARN" shutdownHook="disable">
    <Appenders>
        <Console name="SysOut" target="SYSTEM_OUT">
            <PatternLayout pattern="[Server][%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n%ex" />
        </Console>
    </Appenders>
    <Loggers>
        <Root level="info" includeLocation="false">
            <filters>
                <MarkerFilter marker="NETWORK_PACKETS" onMatch="DENY" onMismatch="NEUTRAL" />
            </filters>
            <AppenderRef ref="SysOut"/>
        </Root>
    </Loggers>
</Configuration>
`;

interface OptionalKernelsModule {
  installGlobalComputeKernels?: (pool?: ComputePool) => unknown;
}

interface OptionalOpfsVfsModule {
  upgradeFilesMountToOpfs?: (options?: {
    onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
    opfsRootDirName?: string;
    skipIdbMigration?: boolean;
  }) => Promise<{ enabled: boolean; migratedFiles: number; reason?: string }>;
  flushOpfsFilesMount?: () => Promise<void>;
}

const optionalKernelsModules = import.meta.glob('../wasm/kernels.ts') as Record<
  string,
  () => Promise<OptionalKernelsModule>
>;
const optionalOpfsVfsModules = import.meta.glob('../storage/opfsVfs.ts') as Record<
  string,
  () => Promise<OptionalOpfsVfsModule>
>;

interface CheerpOSGlobals {
  cheerpjFSMounts?: Array<{
    mountPoint: string;
    files: Record<string, { inodeId: number; data?: Uint8Array }>;
    lastInode: number;
    mountOps: Record<string, unknown>;
    inodeOps: Record<string, unknown>;
    clearCached: (fileName: string) => void;
    __minewebDirTree?: Map<string, { inodeId: number; children: Set<string> }>;
  }>;
  CheerpJFileData?: {
    new (
      parent: unknown,
      path: string,
      len: number,
      inodeId: number,
      permType: number,
      lastModified: number,
      uid: number,
      gid: number,
    ): { mount: unknown; data: Uint8Array | null; length: number; inodeId: number };
    S_IFDIR: number;
    S_IFREG: number;
  };
  cheerpOSAddStringFile?: (name: string, data: Uint8Array) => void;
  cheerpOSStat?: (path: string, fileRef: { permType?: number; fileLength?: number }, cb: () => void) => void;
  cheerpOSCreateDir?: (path: string, fileRef: Record<string, unknown>, mode: number, cb: (ret: number) => void) => void;
  cheerpOSOpen?: (fds: unknown[], path: string, mode: string, cb: (fd: number) => void) => void;
  cheerpOSWrite?: (
    fds: unknown[],
    fd: number,
    buf: Uint8Array,
    off: number,
    len: number,
    cb: (written: number) => void,
  ) => void;
  cheerpOSClose?: (fds: unknown[], fd: number, cb: () => void) => void;
  __mwCheerpOSCwd?: string;
  __mwConsoleIn?: (buf: Uint8Array | Record<number, number>, off: number, len: number, cb: (n: number) => void) => void;
  __mwFetchJavaHttp?: typeof fetchJavaHttp;
  __mwPageOrigin?: string;
}

let started = false;
let stopRequested = false;

// Stdin command queue feeding DedicatedServer's "Server console handler" thread
const consoleInputQueue: Uint8Array[] = [];
let pendingConsoleReader: {
  buf: Uint8Array | Record<number, number>;
  off: number;
  len: number;
  cb: (n: number) => void;
} | null = null;

function flushConsoleInputReader(): void {
  if (!pendingConsoleReader || consoleInputQueue.length === 0) return;
  const req = pendingConsoleReader;
  pendingConsoleReader = null;
  const chunk = consoleInputQueue[0];
  const n = Math.min(req.len, chunk.byteLength);
  if (req.buf instanceof Uint8Array || ArrayBuffer.isView(req.buf)) {
    (req.buf as Uint8Array).set(chunk.subarray(0, n), req.off >>> 0);
  } else {
    for (let i = 0; i < n; i++) {
      req.buf[(req.off + i) >>> 0] = chunk[i];
    }
  }
  if (n >= chunk.byteLength) {
    consoleInputQueue.shift();
  } else {
    consoleInputQueue[0] = chunk.subarray(n);
  }
  req.cb(n);
}

function enqueueServerConsoleCommand(cmd: string): void {
  const bytes = new TextEncoder().encode(cmd.endsWith('\n') ? cmd : `${cmd}\n`);
  consoleInputQueue.push(bytes);
  flushConsoleInputReader();
}

function postToMain(msg: ServerWorkerToMainMessage): void {
  const g = globalThis as unknown as { postMessage: (data: unknown) => void };
  g.postMessage(msg);
}

function postStatus(state: ServerWorkerStatusState, detail: string): void {
  postToMain({ type: 'status', state, detail });
}

function postLog(level: 'info' | 'warn' | 'error', message: string): void {
  postToMain({
    type: 'log',
    entry: {
      timestamp: Date.now(),
      level,
      source: 'launcher',
      message: `[Server] ${message}`,
    },
  });
}

function installServerJitOverflowGuard(): void {
  if (typeof globalThis.eval !== 'function') return;
  const originalEval = globalThis.eval;
  globalThis.eval = function guardedServerCheerpJEval(code: string): unknown {
    if (typeof code === 'string' && code.startsWith('(function J_')) {
      if (code.length > 8192 && code.includes(',t255=')) {
        throw new Error('MineWeb: skipped CheerpJ JIT method with uint8 register overflow');
      }
      try {
        return originalEval.call(globalThis, code);
      } catch (err) {
        if (err instanceof SyntaxError && code.includes('){}catch(e){')) {
          const fixed = code.replace(/\)\{\}catch\(e\)\{/g, '){}}catch(e){');
          if (fixed !== code) {
            try {
              return originalEval.call(globalThis, fixed);
            } catch {
              // Fall through to original error so CheerpJ stays on interpreter
            }
          }
        }
        throw err;
      }
    }
    return originalEval.call(globalThis, code);
  } as typeof eval;
}

async function fetchPublicJar(url: string, name: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Failed to fetch public/${name} (HTTP ${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(`${name} is not a valid JAR/ZIP archive`);
  }
  return bytes;
}

/**
 * Upgrade CheerpOS's `/str/` mount in place to support nested directories
 * (`/str/jars/...`, `/str/os/...`) without loading any client assets.
 */
function upgradeServerStrMount(): { mountFile: (fullPath: string, data: Uint8Array) => void } {
  const g = globalThis as unknown as CheerpOSGlobals;
  const strMount = g.cheerpjFSMounts?.find((m) => m.mountPoint === '/str/');
  const FileDataCtor = g.CheerpJFileData;

  if (!strMount || !FileDataCtor) {
    if (typeof g.cheerpOSAddStringFile !== 'function') {
      throw new Error('CheerpOS VFS (/str/) is not initialized in serverWorker');
    }
    return {
      mountFile(fullPath: string, data: Uint8Array): void {
        g.cheerpOSAddStringFile!(fullPath, data);
      },
    };
  }

  if (!strMount.__minewebDirTree) {
    const dirTree = new Map<string, { inodeId: number; children: Set<string> }>();
    dirTree.set('', { inodeId: 1, children: new Set<string>() });
    strMount.__minewebDirTree = dirTree;

    strMount.mountOps = {
      statAsync(
        mp: NonNullable<CheerpOSGlobals['cheerpjFSMounts']>[number],
        path: string,
        fileRef: { fileLength?: number; permType?: number; inodeId?: number },
        cb: () => void,
      ) {
        const dir = dirTree.get(path);
        if (dir) {
          fileRef.permType = FileDataCtor.S_IFDIR | 0o555;
          fileRef.inodeId = dir.inodeId;
          cb();
          return;
        }
        if (Object.prototype.hasOwnProperty.call(mp.files, path)) {
          const file = mp.files[path];
          fileRef.fileLength = file.data ? file.data.length : 0;
          fileRef.permType = FileDataCtor.S_IFREG | 0o444;
          fileRef.inodeId = file.inodeId;
        } else {
          fileRef.permType = 0;
        }
        cb();
      },
      listAsync(
        mp: NonNullable<CheerpOSGlobals['cheerpjFSMounts']>[number],
        path: string,
        fileRef: string[],
        cb: () => void,
      ) {
        const dir = dirTree.get(path);
        if (dir) {
          for (const child of dir.children) {
            fileRef.push(child);
          }
        }
        if (path === '') {
          for (const key of Object.keys(mp.files)) {
            if (key.startsWith('/') && key.indexOf('/', 1) === -1) {
              const name = key.slice(1);
              if (!dir?.children.has(name)) {
                fileRef.push(name);
              }
            }
          }
        }
        cb();
      },
      makeFileData(
        mp: NonNullable<CheerpOSGlobals['cheerpjFSMounts']>[number],
        path: string,
        _mode: number,
        _uid: number,
        _gid: number,
        cb: (fileData: unknown) => void,
      ) {
        const dir = dirTree.get(path);
        if (dir) {
          const fd = new FileDataCtor(mp, path, 0, dir.inodeId | 0, FileDataCtor.S_IFDIR | 0o777, 0, 0, 0);
          fd.mount = mp.inodeOps;
          cb(fd);
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(mp.files, path)) {
          cb(null);
          return;
        }
        const entry = mp.files[path];
        if (!entry.data) {
          cb(null);
          return;
        }
        const fd = new FileDataCtor(
          mp,
          path,
          entry.data.length | 0,
          entry.inodeId | 0,
          FileDataCtor.S_IFREG | 0o444,
          0,
          0,
          0,
        );
        fd.mount = mp.inodeOps;
        fd.data = entry.data;
        cb(fd);
      },
      createDirAsync: null,
      renameAsync: null,
      linkAsync: null,
      unlinkAsync: null,
    };

    strMount.inodeOps = {
      readAsync(
        fileData: { data: Uint8Array | null },
        fileOffset: number,
        buf: Uint8Array | Record<number, number>,
        off: number,
        len: number,
        _flags: number,
        cb: (n: number) => void,
      ) {
        const src = fileData.data;
        if (!src) {
          cb(0);
          return;
        }
        const toRead = Math.min(len, Math.max(0, src.length - fileOffset));
        if (toRead === 0) {
          cb(0);
          return;
        }
        if (buf instanceof Uint8Array || ArrayBuffer.isView(buf)) {
          (buf as Uint8Array).set(src.subarray(fileOffset, fileOffset + toRead), off >>> 0);
        } else {
          for (let i = 0; i < toRead; i++) {
            buf[(off + i) >>> 0] = src[(fileOffset + i) | 0];
          }
        }
        cb(toRead);
      },
      writeAsync: null,
      close: null,
    };
  }

  const dirTree = strMount.__minewebDirTree;
  return {
    mountFile(fullPath: string, data: Uint8Array): void {
      if (!fullPath.startsWith('/str/')) {
        throw new Error(`Expected /str/... path, got ${fullPath}`);
      }
      const relPath = fullPath.slice('/str'.length);
      const parts = relPath.split('/').filter(Boolean);
      let currentDir = '';
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        dirTree.get(currentDir)!.children.add(seg);
        const nextDir = `${currentDir}/${seg}`;
        if (!dirTree.has(nextDir)) {
          const dirInode = strMount.lastInode | 0;
          strMount.lastInode = (strMount.lastInode + 1) | 0;
          dirTree.set(nextDir, { inodeId: dirInode, children: new Set<string>() });
        }
        currentDir = nextDir;
      }
      if (parts.length > 0) {
        dirTree.get(currentDir)!.children.add(parts[parts.length - 1]);
      }
      const inodeId = strMount.lastInode | 0;
      strMount.lastInode = (strMount.lastInode + 1) | 0;
      strMount.files[relPath] = { inodeId, data };
      strMount.clearCached(relPath);
    },
  };
}

function cheerpOsStatExists(path: string): Promise<boolean> {
  const g = globalThis as unknown as CheerpOSGlobals;
  if (typeof g.cheerpOSStat !== 'function') return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const ref: { permType?: number } = {};
    g.cheerpOSStat!(path, ref, () => {
      resolve(Boolean(ref.permType));
    });
  });
}

async function cheerpOsMkdirP(fullPath: string): Promise<void> {
  const g = globalThis as unknown as CheerpOSGlobals;
  if (typeof g.cheerpOSCreateDir !== 'function') return;
  const parts = fullPath.split('/').filter(Boolean);
  // Start after mount point ("files")
  let cur = '/files';
  for (let i = 1; i < parts.length; i++) {
    cur += `/${parts[i]}`;
    await new Promise<void>((resolve) => {
      g.cheerpOSCreateDir!(cur, {}, 0o777, () => resolve());
    });
  }
}

async function cheerpOsWriteFile(fullPath: string, bytes: Uint8Array): Promise<boolean> {
  const g = globalThis as unknown as CheerpOSGlobals;
  if (
    typeof g.cheerpOSOpen !== 'function' ||
    typeof g.cheerpOSWrite !== 'function' ||
    typeof g.cheerpOSClose !== 'function'
  ) {
    return false;
  }
  const fds: unknown[] = [];
  const fd = await new Promise<number>((resolve) => {
    g.cheerpOSOpen!(fds, fullPath, 'w', (openedFd) => resolve(openedFd));
  });
  if (fd < 0) return false;
  try {
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = await new Promise<number>((resolve) => {
        g.cheerpOSWrite!(fds, fd, bytes, offset, bytes.byteLength - offset, (n) => resolve(n));
      });
      if (written <= 0) break;
      offset += written;
    }
    return offset === bytes.byteLength;
  } finally {
    await new Promise<void>((resolve) => {
      g.cheerpOSClose!(fds, fd, () => resolve());
    });
  }
}

function buildDefaultServerProperties(config: ServerWorkerLaunchConfig): string {
  return [
    '# MineWeb Dual-JVM Local Dedicated Server Properties',
    'accepts-transfers=false',
    'allow-flight=true',
    'broadcast-console-to-ops=true',
    'broadcast-rcon-to-ops=false',
    'difficulty=normal',
    'enable-command-block=true',
    'enable-jmx-monitoring=false',
    'enable-legacy-status=false',
    'enable-query=false',
    'enable-rcon=false',
    'enable-status=true',
    'enforce-secure-profile=false',
    'enforce-whitelist=false',
    'gamemode=survival',
    `level-name=${config.levelName}`,
    'management-server-enabled=false',
    'max-players=4',
    'max-tick-time=-1',
    'motd=MineWeb Dual-JVM Local Server',
    'network-compression-threshold=-1',
    'online-mode=false',
    'pvp=true',
    'server-ip=127.0.0.1',
    `server-port=${config.serverPort}`,
    `simulation-distance=${config.simulationDistance}`,
    'spawn-protection=0',
    'sync-chunk-writes=false',
    'use-native-transport=false',
    `view-distance=${config.viewDistance}`,
    'white-list=false',
  ].join('\n') + '\n';
}

function mountMinimalOshiProcfs(mountFile: (fullPath: string, data: Uint8Array) => void): void {
  const enc = new TextEncoder();
  const mountText = (p: string, s: string) => mountFile(p, enc.encode(s));
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const cpuCount = Math.max(1, Math.min(64, Number(nav?.hardwareConcurrency) || 4));
  const memGiB = Math.max(
    2,
    Math.min(64, Number((nav as { deviceMemory?: number } | undefined)?.deviceMemory) || 4),
  );
  const memKB = Math.round(memGiB * 1024 * 1024);
  const rangeStr = cpuCount > 1 ? `0-${cpuCount - 1}` : '0';

  mountText(
    '/str/os/oshi.properties',
    [
      'oshi.util.proc.path=/str/os/proc',
      'oshi.util.sys.path=/str/os/sys',
      'oshi.os.linux.allowudev=false',
      'oshi.os.linux.allowsystemd=false',
      'oshi.os.linux.procfs.logwarning=false',
    ].join('\n') + '\n',
  );

  const cpuInfoParts: string[] = [];
  const statLines: string[] = ['cpu  100 0 50 1000 0 0 0 0 0 0'];
  for (let i = 0; i < cpuCount; i++) {
    cpuInfoParts.push(
      [
        `processor\t: ${i}`,
        'vendor_id\t: Browser',
        'cpu family\t: 6',
        'model\t\t: 1',
        'model name\t: WebAssembly Dedicated Server CPU',
        'stepping\t: 0',
        'cpu MHz\t\t: 2400.000',
        'cache size\t: 4096 KB',
        'physical id\t: 0',
        `siblings\t: ${cpuCount}`,
        `core id\t\t: ${i}`,
        `cpu cores\t: ${cpuCount}`,
      ].join('\n'),
    );
    statLines.push(`cpu${i} 10 0 5 100 0 0 0 0 0 0`);
    mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/physical_package_id`, '0\n');
    mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/core_id`, `${i}\n`);
    mountText(`/str/os/sys/devices/system/cpu/cpu${i}/topology/thread_siblings_list`, `${i}\n`);
    mountText(`/str/os/sys/devices/system/cpu/cpu${i}/cpufreq/cpuinfo_max_freq`, '2400000\n');
  }
  const bootEpochSec = Math.floor(Date.now() / 1000) - 60;
  statLines.push(`btime ${bootEpochSec}`, 'processes 1', 'procs_running 1', 'procs_blocked 0');

  mountText('/str/os/proc/cpuinfo', cpuInfoParts.join('\n\n') + '\n');
  mountText('/str/os/proc/stat', statLines.join('\n') + '\n');
  mountText(
    '/str/os/proc/meminfo',
    [
      `MemTotal:       ${memKB} kB`,
      `MemFree:        ${Math.floor(memKB / 2)} kB`,
      `MemAvailable:   ${Math.floor(memKB / 2)} kB`,
      'Buffers:               0 kB',
      'Cached:                0 kB',
      'SwapTotal:             0 kB',
      'SwapFree:              0 kB',
    ].join('\n') + '\n',
  );
  mountText('/str/os/proc/version', 'Linux version 6.0.0-mineweb-server (WebAssembly CheerpJ 5.0) #1 SMP\n');
  mountText('/str/os/proc/uptime', '60.00 60.00\n');
  mountText('/str/os/proc/self/stat', '1 (mcserver) R 0 1 1 0 -1 4194304 0 0 0 0 10 5 0 0 20 0 1 0 1 2147483648 262144 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0\n');
  mountText('/str/os/proc/self/status', 'Name:\tmcserver\nState:\tR (running)\nPid:\t1\nPPid:\t0\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\nVmSize:\t2097152 kB\nVmRSS:\t1048576 kB\nThreads:\t4\n');
  mountText('/str/os/proc/self/cmdline', 'mcserver\0');
  mountText('/str/os/proc/self/cgroup', '0::/\n');
  mountText('/str/os/sys/devices/system/cpu/present', `${rangeStr}\n`);
  mountText('/str/os/sys/devices/system/cpu/online', `${rangeStr}\n`);
  mountText('/str/os/sys/devices/system/cpu/possible', `${rangeStr}\n`);
  mountText('/str/os/etc/os-release', 'NAME="MonaLauncher Server"\nVERSION="26.4"\nID=mineweb\n');
}

async function startServerRuntime(config: ServerWorkerLaunchConfig): Promise<void> {
  if (config.locale) {
    setLocale(config.locale, { persist: false });
  }

  const g = globalThis as unknown as CheerpOSGlobals & {
    cheerpjInit?: (options: { version?: number; javaProperties?: string[]; natives?: Record<string, unknown> }) => Promise<void>;
    cheerpjRunMain?: (className: string, classPath: string, ...args: string[]) => Promise<number>;
    crossOriginIsolated?: boolean;
  };
  g.__mwPageOrigin = config.pageOrigin;
  g.__mwCheerpOSCwd = config.worldDir;
  g.__mwFetchJavaHttp = fetchJavaHttp;
  g.__mwConsoleIn = (buf, off, len, cb) => {
    pendingConsoleReader = { buf, off, len, cb };
    flushConsoleInputReader();
  };

  let computePool: ComputePool | undefined;
  let opfsVfsMod: OptionalOpfsVfsModule | null = null;
  let readyAnnounced = false;

  const detachConsole = installConsoleLogCapture((entry) => {
    if (!readyAnnounced && entry.message.includes('Done (') && entry.message.includes('For help')) {
      readyAnnounced = true;
      postStatus(
        'ready',
        L(
          `ローカル Dedicated Server 起動完了 (127.0.0.1:${config.serverPort})`,
          `Local Dedicated Server ready (127.0.0.1:${config.serverPort})`,
        ),
      );
    }
    postToMain({
      type: 'log',
      entry: {
        ...entry,
        message: entry.message.startsWith('[Server]') ? entry.message : `[Server] ${entry.message}`,
      },
    });
  });

  try {
    postStatus(
      'booting',
      L(
        'ヘッドレス Dedicated Server JVM (CheerpJ 5.0) を起動中...',
        'Starting headless Dedicated Server JVM (CheerpJ 5.0)...',
      ),
    );

    // Attach SAB loopback server MessagePort BEFORE JVM boots so early client connects queue cleanly
    attachLoopbackServerPort(config.loopbackPort, {
      onListening: (host, port) => {
        postStatus(
          'listening',
          L(
            `ローカル Dedicated Server 待機中 (${host}:${port} / SAB Loopback)`,
            `Local Dedicated Server listening (${host}:${port} / SAB Loopback)`,
          ),
        );
      },
    });

    configureMineWebNet({
      proxyMode: 'direct',
      proxyUrl: '',
      authMode: 'offline',
      onLog: (level, msg) => postLog(level, msg),
    });

    // Enable Wasm SIMD128 + SAB ComputePool for server-side worldgen (Perlin, Beardifier, RTree, Light BFS)
    try {
      const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
      const serverWorkers = hw >= 8 ? 2 : 1;
      computePool = createComputePool({
        workerCount: serverWorkers,
        enableSab: Boolean(g.crossOriginIsolated),
      });
    } catch {
      computePool = undefined;
    }

    const kernelsLoader = optionalKernelsModules['../wasm/kernels.ts'];
    if (kernelsLoader) {
      try {
        const kernelsMod = await kernelsLoader();
        kernelsMod.installGlobalComputeKernels?.(computePool);
      } catch {
        // Wasm SIMD kernels are optional; JS fast paths remain active
      }
    }

    // Load CheerpJ 5.0 runtime + minimal shim JARs in parallel (zero WebGPU/WebGL/SDL/OpenAL!)
    const [, shimBytes, compatVanillaBytes] = await Promise.all([
      ensureCheerpJLoader((entry) => postToMain({ type: 'log', entry })),
      fetchPublicJar(LWJGL_SHIM_JAR_URL, 'lwjgl-web-shim.jar'),
      fetchPublicJar(COMPAT_VANILLA_JAR_URL, 'mineweb-compat-vanilla.jar').catch(() => null),
    ]);

    if (stopRequested) {
      postStatus('stopped', L('サーバー起動がキャンセルされました', 'Server startup canceled'));
      postToMain({ type: 'exited', exitCode: 0 });
      return;
    }

    installServerJitOverflowGuard();

    const netNatives = createNetNatives();
    for (const [name, fn] of Object.entries(netNatives)) {
      if (typeof fn === 'function' && !NON_SYNC_DIRECT_NET_NATIVES.has(name)) {
        (fn as unknown as { __mwSyncDirect?: number }).__mwSyncDirect = 1;
      }
    }

    const javaProperties = [
      'java.awt.headless=true',
      'io.netty.noUnsafe=true',
      'io.netty.noNative=true',
      'log4j.configurationFile=/str/log4j2-server.xml',
      'log4j2.disableJmx=true',
      'oshi.properties.file=/str/os/oshi.properties',
      'oshi.os.linux.allowudev=false',
      'java.nio.file.spi.DefaultFileSystemProvider=org.lwjgl.system.MineWebFileSystemProvider',
      'java.nio.channels.spi.SelectorProvider=org.lwjgl.system.MineWebSelectorProvider',
      `user.dir=${config.worldDir}`,
      'max.bg.threads=2',
    ];

    await g.cheerpjInit!({
      version: 25,
      javaProperties,
      natives: netNatives,
    });

    if (typeof g.cheerpjRunMain !== 'function') {
      throw new Error('cheerpjRunMain was not found after CheerpJ server initialization');
    }

    const { mountFile } = upgradeServerStrMount();

    // Upgrade server's /files/ mount to an isolated OPFS root so it never contends with gameWorker's OPFS handles
    const opfsVfsLoader = optionalOpfsVfsModules['../storage/opfsVfs.ts'];
    if (opfsVfsLoader) {
      try {
        opfsVfsMod = await opfsVfsLoader();
        const opfsRes = await opfsVfsMod.upgradeFilesMountToOpfs?.({
          opfsRootDirName: 'mineweb-local-server-files',
          skipIdbMigration: true,
          onLog: (level, msg) => postLog(level, msg),
        });
        if (opfsRes?.enabled) {
          postLog('info', 'Isolated OPFS /files/ VFS active for Dedicated Server worlds');
        }
      } catch (err) {
        postLog(
          'warn',
          `OPFS /files/ VFS skipped for server: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Mount log4j2 config & virtual OSHI procfs/sysfs
    mountFile('/str/log4j2-server.xml', new TextEncoder().encode(SERVER_LOG4J2_XML));
    mountMinimalOshiProcfs(mountFile);

    // Mount headless server classpath (lwjgl-web-shim FIRST for MineWebSelectorProvider/FileSystemProvider)
    const classPathEntries: string[] = [];
    const shimPath = '/str/jars/lwjgl-web-shim.jar';
    mountFile(shimPath, shimBytes);
    classPathEntries.push(shimPath);

    if (compatVanillaBytes) {
      const compatPath = '/str/jars/mineweb-compat-vanilla.jar';
      mountFile(compatPath, compatVanillaBytes);
      classPathEntries.push(compatPath);
    }

    const clientPath = '/str/jars/client.jar';
    mountFile(clientPath, config.clientJarBytes);
    classPathEntries.push(clientPath);

    for (const lib of config.libraries) {
      const libPath = `/str/jars/${lib.vfsName}`;
      mountFile(libPath, lib.bytes);
      classPathEntries.push(libPath);
    }

    // Prepare dedicated server world directory (/files/.minecraft/local-server/)
    const enc = new TextEncoder();
    await cheerpOsMkdirP(config.worldDir);
    await cheerpOsWriteFile(
      `${config.worldDir}/eula.txt`,
      enc.encode('# Automatically accepted via MineWeb Launcher EULA\neula=true\n'),
    );

    const propsPath = `${config.worldDir}/server.properties`;
    const propsExist = await cheerpOsStatExists(propsPath);
    if (!propsExist) {
      await cheerpOsWriteFile(propsPath, enc.encode(buildDefaultServerProperties(config)));
    }

    if (stopRequested) {
      postStatus('stopped', L('サーバー起動がキャンセルされました', 'Server startup canceled'));
      postToMain({ type: 'exited', exitCode: 0 });
      return;
    }

    const classPath = classPathEntries.join(':');
    const serverArgs = [
      '--nogui',
      '--universe',
      config.worldDir,
      '--port',
      String(config.serverPort),
      '--world',
      config.levelName,
    ];
    postLog(
      'info',
      `Launching net.minecraft.server.Main (${classPathEntries.length} JARs, zero graphics/audio) ${serverArgs.join(' ')}`,
    );

    const exitCode = await g.cheerpjRunMain('net.minecraft.server.Main', classPath, ...serverArgs);
    await opfsVfsMod?.flushOpfsFilesMount?.().catch(() => {});
    await new Promise<void>((r) => globalThis.setTimeout(r, 60));
    postStatus('stopped', L(`ローカルサーバー終了 (code=${exitCode})`, `Local server stopped (code=${exitCode})`));
    postToMain({ type: 'exited', exitCode });
  } catch (err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    postStatus('error', err instanceof Error ? err.message : String(err));
    postToMain({ type: 'error', message });
  } finally {
    await opfsVfsMod?.flushOpfsFilesMount?.().catch(() => {});
    detachLoopbackServerPort('Local Dual-JVM server exited');
    detachConsole();
    computePool?.terminate();
  }
}

globalThis.addEventListener('message', (ev: Event) => {
  const msg = (ev as MessageEvent<MainToServerWorkerMessage>).data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'start' && !started) {
    started = true;
    void startServerRuntime(msg.config);
  } else if (msg.type === 'stop') {
    stopRequested = true;
    postStatus('stopping', L('ローカルサーバーを保存して停止中...', 'Saving and stopping local server...'));
    enqueueServerConsoleCommand('stop');
  }
});
