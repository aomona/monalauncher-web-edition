import { extensionFetch, extensionFetchRaw } from '../extension/bridge';
import { getLocale, L } from '../i18n';
import { createAllWebNatives } from '../natives/index';
import { initWebGpuSession } from '../natives/webgpu';
import { initWebGpuRenderWorker, type WebGpuWorkerHandle } from '../natives/webgpuProxy';
import { configureMineWebNet, fetchJavaHttp, patchCheerpOSSource, resolveQuickPlayTarget } from '../natives/net';
import { createAes128Cfb8 } from '../natives/aesCfb8';
import { preloadShaderCache } from '../natives/shader';
import { getActiveCacheBackend, getCachedFile } from '../mojang/cache';
import { fetchAndCacheResourceObject } from '../mojang/downloader';
import type {
  MineWebCanvasHost,
  MineWebRuntimeStats,
  NativeRegistry,
  VfsBridge,
  VfsEntry,
  VfsOp,
  WebGpuSession,
  WorkerAudioBridge,
  WorkerDiagnostics,
  WorkerInputBridge,
} from '../natives/contracts';
import type { MinecraftDownloadBundle } from '../mojang/downloader';
import type { AuthProfile, NetworkSettings } from '../mojang/auth';
import type { FabricDownloadBundle } from '../mods/fabric';
import type { ModLoaderType, MountedModJar } from '../mods/store';
import { isEulaAccepted } from '../ui/eula';
import {
  getStoredGraphicsBackend,
  type GraphicsBackendPreference,
  type ResolvedGraphicsBackend,
} from '../ui/graphicsBackend';
import {
  getStoredExecutionMode,
  isGameWorkerSupported,
  type ExecutionModePreference,
} from '../ui/workerMode';
import { getEffectiveDpr } from '../ui/renderScale';
import type { ComputePool } from '../workers/computePool';
import {
  attachMainInputHost,
  createMainAudioHost,
  getCanvasMetricsSnapshot,
} from '../workers/mainBridge';
import type { WorkerToMainMessage } from '../workers/protocol';

export const CHEERPJ_BASE_URL = 'https://cjrtnc.leaningtech.com/5.0';
export const CHEERPJ_LOADER_URL = `${CHEERPJ_BASE_URL}/loader.js`;
export const LWJGL_SHIM_JAR_URL = '/lwjgl-web-shim.jar';
const GAME_SHIM_JAR_URL = '/mineweb-game-shim.jar';
const COMPAT_FABRIC_JAR_URL = '/mineweb-compat-fabric.jar';
const COMPAT_VANILLA_JAR_URL = '/mineweb-compat-vanilla.jar';
const WEBGPU_SHIM_JAR_URL = '/mineweb-webgpu-shim.jar';
const WEBGPU_FABRIC_JAR_URL = '/mineweb-webgpu-fabric.jar';

const MINEWEB_LOG4J2_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Configuration status="WARN">
    <Appenders>
        <Console name="SysOut" target="SYSTEM_OUT">
            <PatternLayout pattern="[%d{HH:mm:ss}] [%t/%level]: %msg{nolookups}%n%ex" />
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

export type BootStage =
  | 'loading-runtime'
  | 'fetching-shim'
  | 'init-jvm'
  | 'mounting-vfs'
  | 'starting-main'
  | 'running'
  | 'exited';

export interface LogEntry {
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  source: 'jvm' | 'launcher' | 'native';
  message: string;
}

export interface BootCallbacks {
  onStage?: (stage: BootStage, detail: string) => void;
  onStats?: (stats: Partial<MineWebRuntimeStats>) => void;
  onLog?: (entry: LogEntry) => void;
  onWindowTitle?: (title: string) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onFrameSwapped?: () => void;
  onDiagnostics?: (diag: Partial<WorkerDiagnostics>) => void;
  onOpenFileManager?: (path: string) => void;
  onVfsBridgeReady?: (bridge: VfsBridge) => void;
  onGamepadChange?: (connected: boolean, name?: string) => void;
}

export interface LaunchOptions {
  bundle: MinecraftDownloadBundle;
  loader?: ModLoaderType;
  graphicsBackend?: GraphicsBackendPreference;
  executionMode?: ExecutionModePreference;
  fabric?: FabricDownloadBundle | null;
  mods?: MountedModJar[];
  auth: AuthProfile;
  network?: NetworkSettings;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  onCanvasTransferred?: () => void;
  callbacks?: BootCallbacks;
}

export interface RuntimeLaunchOptions {
  bundle: MinecraftDownloadBundle;
  loader?: ModLoaderType;
  graphicsBackend?: GraphicsBackendPreference;
  fabric?: FabricDownloadBundle | null;
  mods?: MountedModJar[];
  auth: AuthProfile;
  network?: NetworkSettings;
  canvas: HTMLCanvasElement | OffscreenCanvas;
  launchWidth: number;
  launchHeight: number;
  inputBridge?: WorkerInputBridge;
  audioBridge?: WorkerAudioBridge;
  computePool?: ComputePool;
  callbacks?: BootCallbacks;
}

interface CheerpJFileRef {
  parent?: unknown;
  fileLength?: number;
  permType?: number;
  inodeId?: number;
  push?: (name: string) => void;
}

interface CheerpJFileDataInstance {
  mount: unknown;
  data: Uint8Array | null;
  length: number;
  inodeId: number;
}

interface CheerpJFileDataConstructor {
  new (
    parent: unknown,
    path: string,
    len: number,
    inodeId: number,
    permType: number,
    lastModified: number,
    uid: number,
    gid: number,
  ): CheerpJFileDataInstance;
  S_IFDIR: number;
  S_IFREG: number;
}

interface LazyStrFileMeta {
  sha1: string;
  size: number;
  key: string;
}

interface StrMountHandle {
  mountFile: (fullPath: string, data: Uint8Array) => void;
  mountLazyFile: (fullPath: string, lazy: LazyStrFileMeta) => void;
  ensureDir: (fullPath: string) => void;
}

interface CheerpJStrMount {
  mountPoint: string;
  files: Record<string, { inodeId: number; data?: Uint8Array; lazy?: LazyStrFileMeta }>;
  lastInode: number;
  mountOps: {
    statAsync: (mp: CheerpJStrMount, path: string, fileRef: CheerpJFileRef, cb: () => void) => void;
    listAsync: (mp: CheerpJStrMount, path: string, fileRef: string[], cb: () => void) => void;
    makeFileData: (
      mp: CheerpJStrMount,
      path: string,
      mode: number,
      uid: number,
      gid: number,
      cb: (fileData: CheerpJFileDataInstance | null) => void,
    ) => void;
    createDirAsync: null;
    renameAsync: null;
    linkAsync: null;
    unlinkAsync: null;
  };
  inodeOps: {
    readAsync: (
      fileData: CheerpJFileDataInstance,
      fileOffset: number,
      buf: Uint8Array | Record<number, number>,
      off: number,
      len: number,
      flags: number,
      cb: (bytesRead: number) => void,
    ) => void;
    writeAsync: null;
    close: null;
  };
  clearCached: (fileName: string) => void;
  __minewebDirTree?: Map<string, { inodeId: number; children: Set<string> }>;
}

export interface CheerpJInitOptions {
  version?: number;
  javaProperties?: string[];
  natives?: NativeRegistry;
}

interface CheerpJRuntimeModule {
  cj3Init: (
    options: CheerpJInitOptions,
    baseUrl: string,
    module: CheerpJRuntimeModule,
  ) => Promise<void>;
  cheerpjRunMain?: (
    className: string,
    classPath: string,
    ...args: string[]
  ) => Promise<number>;
  cheerpjRunJar?: (...args: unknown[]) => Promise<number>;
  cheerpjRunLibrary?: (...args: unknown[]) => Promise<unknown>;
  cheerpjCreateDisplay?: (...args: unknown[]) => unknown;
  cjFileBlob?: (...args: unknown[]) => unknown;
  cjGetRuntimeResources?: (...args: unknown[]) => unknown;
  cjGetProguardConfiguration?: (...args: unknown[]) => unknown;
  dumpMethod?: (...args: unknown[]) => unknown;
  dumpClass?: (...args: unknown[]) => unknown;
  dumpVT?: (...args: unknown[]) => unknown;
  dumpWasmGCObj?: (...args: unknown[]) => unknown;
  dumpAllThreads?: (...args: unknown[]) => unknown;
}

interface CheerpJCj3Namespace {
  default: (opts: { absPath?: string; buffer?: ArrayBuffer }) => Promise<CheerpJRuntimeModule>;
}

declare global {
  var cheerpjInit: ((options: CheerpJInitOptions) => Promise<void>) | undefined;
  var cheerpjRunMain:
    | ((className: string, classPath: string, ...args: string[]) => Promise<number>)
    | undefined;
  var cheerpjRunJar: ((...args: unknown[]) => Promise<number>) | undefined;
  var cheerpjRunLibrary: ((...args: unknown[]) => Promise<unknown>) | undefined;
  var cheerpjCreateDisplay: ((...args: unknown[]) => unknown) | undefined;
  var cjFileBlob: ((...args: unknown[]) => unknown) | undefined;
  var cjGetRuntimeResources: ((...args: unknown[]) => unknown) | undefined;
  var cjGetProguardConfiguration: ((...args: unknown[]) => unknown) | undefined;
  var dumpMethod: ((...args: unknown[]) => unknown) | undefined;
  var dumpClass: ((...args: unknown[]) => unknown) | undefined;
  var dumpVT: ((...args: unknown[]) => unknown) | undefined;
  var dumpWasmGCObj: ((...args: unknown[]) => unknown) | undefined;
  var dumpAllThreads: ((...args: unknown[]) => unknown) | undefined;
  var cheerpOSAddStringFile: ((name: string, data: Uint8Array | string) => void) | undefined;
  var cheerpjFSMounts: CheerpJStrMount[] | undefined;
  var CheerpJFileData: CheerpJFileDataConstructor | undefined;
}

let cheerpjScriptPromise: Promise<void> | null = null;
let cheerpjInitialized = false;

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (typeof arg === 'number' || typeof arg === 'boolean' || typeof arg === 'bigint') {
    return String(arg);
  }
  if (arg === null) return 'null';
  if (arg === undefined) return 'undefined';
  if (arg instanceof Error) {
    return arg.stack || `${arg.name}: ${arg.message}`;
  }
  try {
    return JSON.stringify(arg, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return String(arg);
  }
}

export function installConsoleLogCapture(onLog: (entry: LogEntry) => void): () => void {
  const origLog = console.log.bind(console);
  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);
  let insideCapture = false;

  const forward = (level: 'info' | 'warn' | 'error', args: unknown[]): void => {
    if (insideCapture) return;
    insideCapture = true;
    try {
      const msg = args.map(formatConsoleArg).join(' ');
      if (msg.trim().length > 0) {
        const mw = globalThis as unknown as {
          __mwSetWorldLoading?: (v: boolean) => void;
          __mwSetInWorld?: (v: boolean) => void;
          __mwIsWorldLoading?: boolean;
          __mwWorldLoadLoggedInAt?: number;
          __mwLevelLoadingAt?: number;
        };
        if (msg.includes('Starting integrated minecraft server')) {
          mw.__mwIsWorldLoading = true;
          mw.__mwWorldLoadLoggedInAt = 0;
          mw.__mwLevelLoadingAt = 0;
          mw.__mwSetWorldLoading?.(true);
        } else if (msg.includes('logged in with entity')) {
          mw.__mwWorldLoadLoggedInAt = Date.now();
          mw.__mwSetInWorld?.(true);
        } else if (msg.includes('Stopping server')) {
          mw.__mwIsWorldLoading = false;
          mw.__mwWorldLoadLoggedInAt = 0;
          mw.__mwLevelLoadingAt = 0;
          mw.__mwSetWorldLoading?.(false);
          mw.__mwSetInWorld?.(false);
        }
        onLog({
          timestamp: Date.now(),
          level,
          source: 'jvm',
          message: msg,
        });
      }
    } finally {
      insideCapture = false;
    }
  };

  console.log = (...args: unknown[]) => {
    origLog(...args);
    forward('info', args);
  };
  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    forward('warn', args);
  };
  console.error = (...args: unknown[]) => {
    origError(...args);
    forward('error', args);
  };

  return () => {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  };
}

let jitOverflowGuardInstalled = false;
let jitOverflowFallbackCb: ((name: string, len: number) => void) | undefined;
let jitSyntaxRepairedCb: ((count: number) => void) | undefined;
let jitSyntaxRepairedCount = 0;

function hasDuplicateCheerpJFrame(code: string): boolean {
  const seen = new Set<string>();
  const re = /\bvar (t\d+)p=/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(code)) !== null) {
    if (seen.has(match[1])) {
      return true;
    }
    seen.add(match[1]);
  }
  return false;
}

/**
 * Fix CheerpJ 5.0 JS JIT codegen bug when an inlined method contains a try/catch block
 * followed by a bailout/stub guard, emitting invalid JS like:
 *   `if((tN!==0)){}catch(e){$j3b(...)} <callerBody> }<throwTail> }catch(e){...}`
 * Repacking into balanced try/catch blocks allows V8 TurboFan to JIT-compile hot packet handlers.
 */
function fixCheerpJInlinedTryCatchSyntax(code: string): string | null {
  let cur = code;
  let modified = false;

  for (let pass = 0; pass < 8; pass++) {
    const m = /if\(\((t\d+)(!==|===)0\)\)\{\}catch\(e\)\{/.exec(cur);
    if (!m) break;

    const condVar = m[1];
    const invertedOp = m[2] === '!==' ? '===' : '!==';
    const ifStart = m.index;
    let pos = ifStart + `if((${condVar}${m[2]}0)){}`.length;

    const catches: string[] = [];
    while (cur.startsWith('catch(e){', pos)) {
      let depth = 0;
      let endBrace = -1;
      for (let i = pos + 'catch(e)'.length; i < cur.length; i++) {
        const ch = cur[i];
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endBrace = i;
            break;
          }
        }
      }
      if (endBrace === -1) return null;
      catches.push(cur.slice(pos, endBrace + 1));
      pos = endBrace + 1;
      if (cur[pos] === '\n') pos++;
      if (cur[pos] === '}' && cur.startsWith('catch(e){', pos + 1)) {
        pos++;
      }
    }
    if (catches.length === 0) return null;

    const callerBodyStart = pos;
    let depth = 0;
    let callerBodyEnd = -1;
    for (let i = callerBodyStart; i < cur.length; i++) {
      const ch = cur[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth === 0) {
          callerBodyEnd = i;
          break;
        }
        depth--;
      }
    }
    if (callerBodyEnd === -1) return null;
    const callerBody = cur.slice(callerBodyStart, callerBodyEnd);

    const tailStart = callerBodyEnd + 1;
    depth = 0;
    let tailEnd = -1;
    for (let i = tailStart; i < cur.length; i++) {
      const ch = cur[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        if (depth === 0) {
          tailEnd = i;
          break;
        }
        depth--;
      }
    }
    if (tailEnd === -1) return null;
    const throwTail = cur.slice(tailStart, tailEnd);

    const closedCatches = catches.map((c) => '}' + c).join('\n');
    cur =
      cur.slice(0, ifStart) +
      `if((${condVar}${invertedOp}0)){\n${throwTail}\n}` +
      closedCatches +
      '\n' +
      callerBody +
      '\n' +
      cur.slice(tailEnd);
    modified = true;
  }

  return modified ? cur : null;
}

/**
 * Work around CheerpJ 5.0's 8-bit JS JIT register allocator bug where very large
 * inlined methods (e.g. SnbtGrammar.createParser) hit t255 and wrap back onto t5,
 * and auto-repair inlined try/catch SyntaxErrors in packet handlers before eval.
 */
function installCheerpJJitOverflowGuard(
  onFallback?: (name: string, len: number) => void,
  onSyntaxRepaired?: (count: number) => void,
): void {
  jitOverflowFallbackCb = onFallback;
  jitSyntaxRepairedCb = onSyntaxRepaired;
  if (jitOverflowGuardInstalled || typeof globalThis.eval !== 'function') {
    return;
  }
  jitOverflowGuardInstalled = true;
  const originalEval = globalThis.eval;
  globalThis.eval = function guardedCheerpJEval(code: string): unknown {
    if (typeof code === 'string' && code.startsWith('(function J_')) {
      if (
        code.length > 8192 &&
        (code.includes(',t255=') || hasDuplicateCheerpJFrame(code))
      ) {
        const paren = code.indexOf('(');
        const fnName = code.slice(10, paren > 10 ? paren : 32);
        jitOverflowFallbackCb?.(fnName, code.length);
        throw new Error('MineWeb: skipped CheerpJ JIT method with uint8 register overflow');
      }
      try {
        return originalEval.call(globalThis, code);
      } catch (err) {
        if (
          err instanceof SyntaxError &&
          code.includes('){}catch(e){')
        ) {
          const fixed = fixCheerpJInlinedTryCatchSyntax(code);
          if (fixed) {
            const compiled = originalEval.call(globalThis, fixed);
            jitSyntaxRepairedCount++;
            jitSyntaxRepairedCb?.(jitSyntaxRepairedCount);
            return compiled;
          }
        }
        throw err;
      }
    }
    return originalEval.call(globalThis, code);
  } as typeof eval;
}

const CHEERPJ_IFACE_DISPATCH_TARGET = 'if((y|0)!=(0|0)){if((HEAP32[20+y>>2]|0)!==0){';
const CHEERPJ_IFACE_DISPATCH_PATCHED =
  'if((y|0)!=(0|0)){if((HEAP32[20+y>>2]|0)!==0&&(HEAP32[40+y>>2]|0)!==0){';

const CHEERPJ_UNPARK_TARGET =
  'f=uN(h);a=f.i27|0;c=(a&65535)>>>8;if((c&8)!==0)f.i27=a&62208;else if((c&16)===0)f.i27=a|4096;';
const CHEERPJ_UNPARK_PATCHED =
  'f=uN(h);if(f===null)return;a=f.i27|0;c=(a&65535)>>>8;if((c&8)!==0)f.i27=a&62208;else if((c&16)===0)f.i27=a|4096;';

const CHEERPJ_ZK_KEY_TARGET = 'c=new Function(aA,av,B);a=aT(h|0);M[a]=c;c=j;f=K;';
const CHEERPJ_ZK_KEY_PATCHED = 'c=new Function(aA,av,B);a=aT(h|0);M[a]=c;M["__k_"+a]=j+f;c=j;f=K;';

const CHEERPJ_IR_HEAD_TARGET =
  'function ir(r,p){var R=null,y=null,v=null,z=0,j=0,E=0,K=0,a=0,n=null,B=null,t=null,l=null,f=0,H=null,M=null,c=0,h=0;R=ay();y=-64+R|0;P(y);a=r.a29|0;v=r.a28;n=v[14];if(n!==null)n=n;else n=aK(r,5);';
const CHEERPJ_IR_HEAD_PATCHED =
  'function ir(r,p){var R=null,y=null,v=null,z=0,j=0,E=0,K=0,a=0,n=null,B=null,t=null,l=null,f=0,H=null,M=null,c=0,h=0;v=r.a28;n=v[14];if(n===null)n=aK(r,5);var _nm,_tp,_cl;if(p!==null&&typeof p==="object"){var _kc=n.__k_clazz,_kn=n.__k_name,_kt=n.__k_type;if(_kc!==undefined&&_kn!==undefined&&_kt!==undefined){_cl=p[_kc];_nm=p[_kn];_tp=p[_kt];}else{_cl=n.clazz(p);_nm=n.name(p);_tp=n.type(p);}if(p.__mwm&&p.__mwc===_cl&&p.__mwn===_nm&&p.__mwt===_tp)return p.__mwm|0;}R=ay();y=-64+R|0;P(y);a=r.a29|0;';

const CHEERPJ_IR_TAIL_TARGET = 'aY(j);aY(z);P(R);return a|0;}function i6(';
const CHEERPJ_IR_TAIL_PATCHED =
  'aY(j);aY(z);P(R);if((a|0)!==0&&p!==null&&typeof p==="object"){p.__mwc=_cl;p.__mwn=_nm;p.__mwt=_tp;p.__mwm=a|0;}return a|0;}function i6(';

const CHEERPJ_LD_TARGET =
  'function lD(f,c){var l=0,h=null,j=null,a=null;h=c[0];j=f.a28;a=j[25];if(a!==null)a=a;else a=aK(f,16);h=a.form(h);a=j[26];if(a!==null)a=a;else a=aK(f,17);h=a.vmentry(h);j=[0];j[0]=((ir(f,h)|0)|0);l=HEAP32[20+(j[0]|0)>>2]|0;h=f.a3;h=h[0+l|0].apply(null, c);return h;}';
const CHEERPJ_LD_PATCHED =
  'var __mwAmpSlotFn=null,__mwAmpKeyRe=/^[A-Za-z_$][A-Za-z0-9_$]*$/;' +
  'function __mwTryBuildAmpSlot(j){var af=j[25],av=j[26],am=j[14];if(af!==null&&af!==undefined&&av!==null&&av!==undefined&&am!==null&&am!==undefined){var kf=af.__k_form,kv=av.__k_vmentry,kc=am.__k_clazz,kn=am.__k_name,kt=am.__k_type;if(kf!==undefined&&kv!==undefined&&kc!==undefined&&kn!==undefined&&kt!==undefined&&__mwAmpKeyRe.test(kf)&&__mwAmpKeyRe.test(kv)&&__mwAmpKeyRe.test(kc)&&__mwAmpKeyRe.test(kn)&&__mwAmpKeyRe.test(kt)){__mwAmpSlotFn=new Function("f","mh","ir","HEAP32","var lf=mh."+kf+";if(lf===null||lf===undefined)return -1;var mn=lf."+kv+";if(mn===null||mn===undefined)return -1;if(mh.__mwLf===lf&&mh.__mwMn===mn&&mn.__mwm&&mh.__mwM===mn.__mwm)return mh.__mwSlot;var cl=mn."+kc+",nm=mn."+kn+",tp=mn."+kt+";var m=(mn.__mwm&&mn.__mwc===cl&&mn.__mwn===nm&&mn.__mwt===tp)?(mn.__mwm|0):(ir(f,mn)|0);var s=m!==0?(HEAP32[20+m>>2]|0):-1;if(s>0){mh.__mwLf=lf;mh.__mwMn=mn;mh.__mwM=m;mh.__mwSlot=s;return s;}return -1;");return true;}}return false;}' +
  'function lD(f,c){var h=c[0],_s=-1;if(h!==null&&h!==undefined){if(__mwAmpSlotFn!==null){_s=__mwAmpSlotFn(f,h,ir,HEAP32);}else if(__mwTryBuildAmpSlot(f.a28)){_s=__mwAmpSlotFn(f,h,ir,HEAP32);}}var fn;if(_s>=0){fn=f.a3[_s];}else{var l=0,j=f.a28,a=j[25];if(a===null)a=aK(f,16);h=a.__k_form!==undefined?h[a.__k_form]:a.form(h);a=j[26];if(a===null)a=aK(f,17);h=a.__k_vmentry!==undefined?h[a.__k_vmentry]:a.vmentry(h);var _m=0,_am=j[14];if(_am!==null&&_am!==undefined&&h!==null&&typeof h==="object"&&h.__mwm&&_am.__k_clazz!==undefined&&_am.__k_name!==undefined&&_am.__k_type!==undefined&&h.__mwc===h[_am.__k_clazz]&&h.__mwn===h[_am.__k_name]&&h.__mwt===h[_am.__k_type]){_m=h.__mwm|0;}else{_m=ir(f,h)|0;}l=HEAP32[20+_m>>2]|0;fn=f.a3[0+l|0];}switch(c.length){case 1:return fn(c[0]);case 2:return fn(c[0],c[1]);case 3:return fn(c[0],c[1],c[2]);case 4:return fn(c[0],c[1],c[2],c[3]);case 5:return fn(c[0],c[1],c[2],c[3],c[4]);case 6:return fn(c[0],c[1],c[2],c[3],c[4],c[5]);case 7:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[6]);case 8:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[6],c[7]);default:return fn.apply(null,c);}}';

const CHEERPJ_AMP_TARGET = 'function aMP(){var a=null;a=Q.a2;return lD(a,arguments);}';
const CHEERPJ_AMP_PATCHED =
  'function aMP(a0,a1,a2,a3,a4,a5,a6,a7){var n=arguments.length,f=Q.a2,_s=-1;if(a0!==null&&a0!==undefined){if(__mwAmpSlotFn!==null){_s=__mwAmpSlotFn(f,a0,ir,HEAP32);}else if(__mwTryBuildAmpSlot(f.a28)){_s=__mwAmpSlotFn(f,a0,ir,HEAP32);}}var fn;if(_s>=0){fn=f.a3[_s];}else{var h=a0,j=f.a28,af=j[25],av=j[26],am=j[14],_m=0;if(af===null)af=aK(f,16);h=af.__k_form!==undefined?h[af.__k_form]:af.form(h);if(av===null)av=aK(f,17);h=av.__k_vmentry!==undefined?h[av.__k_vmentry]:av.vmentry(h);if(am!==null&&am!==undefined&&h!==null&&typeof h==="object"&&h.__mwm&&am.__k_clazz!==undefined&&am.__k_name!==undefined&&am.__k_type!==undefined&&h.__mwc===h[am.__k_clazz]&&h.__mwn===h[am.__k_name]&&h.__mwt===h[am.__k_type]){_m=h.__mwm|0;}else{_m=ir(f,h)|0;}fn=f.a3[HEAP32[20+_m>>2]|0];}switch(n){case 1:return fn(a0);case 2:return fn(a0,a1);case 3:return fn(a0,a1,a2);case 4:return fn(a0,a1,a2,a3);case 5:return fn(a0,a1,a2,a3,a4);case 6:return fn(a0,a1,a2,a3,a4,a5);case 7:return fn(a0,a1,a2,a3,a4,a5,a6);case 8:return fn(a0,a1,a2,a3,a4,a5,a6,a7);default:{var a=new Array(n),i=0;for(;i<n;i++)a[i]=arguments[i];return fn.apply(null,a);}}}';

const CHEERPJ_ID_TARGET =
  'function iD(j,h,f,c){var p=0,a=0,r=null,n=0,l=null;if((T.i0&134217728|0)!==0)debugger;n=j.E|0;p=(((c|0)>=0)?c:0-(c|0)|0);a=~~ +Number(f);if((n|0)!==0){if(n>>>0<128){l=j;if((p|0)!==(~~ +l.BYTES_PER_ELEMENT|0)){l=l.buffer;r=new Uint8Array(l);if((p-2& -3|0)!==0){if((p|0)===8)return BigInt(((r[0+(a+1|0)|0]&255)<<8|r[0+a|0]&255|(r[0+(a+2|0)|0]&255)<<16|(r[0+(a+3|0)|0]&255)<<24)>>>0)|(BigInt(((r[0+(a+5|0)|0]&255)<<8|r[0+(a+4|0)|0]&255|(r[0+(a+6|0)|0]&255)<<16|(r[0+(a+7|0)|0]&255)<<24))<<32n);debugger;return null;}n=(r[0+(a+1|0)|0]&255)<<8|r[0+a|0]&255;if((p|0)===2){if((c|0)<0){n=n<<16>>16;}return n;}return ((r[0+(a+2|0)|0]&255)<<16|(r[0+(a+3|0)|0]&255)<<24|n);}}l=((a>>>0)/(p>>>0)|0);}else l=h+a;return j[l];}';
const CHEERPJ_ID_PATCHED =
  'function iD(j,h,f,c){var p=0,a=0,r=null,n=0,l=null,dv=null;if((T.i0&134217728|0)!==0)debugger;n=j.E|0;p=(((c|0)>=0)?c:0-(c|0)|0);a=~~ +Number(f);if((n|0)!==0){if(n>>>0<128){l=j;if((p|0)!==(l.BYTES_PER_ELEMENT|0)){r=l.buffer;dv=r.__mwDv||(r.__mwDv=new DataView(r));if((p|0)===4)return dv.getInt32(a,true);if((p|0)===8)return dv.getBigInt64(a,true);if((p|0)===2)return (c|0)<0?dv.getInt16(a,true):dv.getUint16(a,true);debugger;return null;}}l=p===1?a:p===2?(a>>>1):p===4?(a>>>2):p===8?(a>>>3):((a>>>0)/(p>>>0)|0);}else l=h+a;return j[l];}';

const CHEERPJ_JI_TARGET =
  'function jI(v,t,r,p,n){var a=0,z=null,j=0,h=0,y=null,c=0,f=0,l=0;if((T.i0&134217728|0)!==0)debugger;j=v.E|0;h=(((n|0)>=0)?n:0-(n|0)|0);a=~~ +Number(r);a:{if((j|0)!==0){if(j>>>0<128){y=v;if((h|0)!==(~~ +y.BYTES_PER_ELEMENT|0)){y=y.buffer;z=new Uint8Array(y);if((h|0)===8){c=Number(p & 0xffffffffn)|0;z[0+a|0]=c;z[0+(a+1|0)|0]=c>>>8;z[0+(a+2|0)|0]=c>>>16;z[0+(a+3|0)|0]=c>>>24;c=Number(p >> 32n)|0;z[0+(a+4|0)|0]=c;z[0+(a+5|0)|0]=c>>>8;z[0+(a+6|0)|0]=c>>>16;z[0+(a+7|0)|0]=c>>>24;break a;}if((h-2& -3|0)!==0){debugger;break a;}c=p|0|0;if(h-1>>>0<3){j=0;}else{j=h&2147483644;l=0;while(1){z[0+(l+a|0)|0]=c;f=l+1|0;z[0+(f+a|0)|0]=c>>>(f<<3);f=l+2|0;z[0+(f+a|0)|0]=c>>>(f<<3);f=l+3|0;z[0+(f+a|0)|0]=c>>>(f<<3);l=l+4|0;if((l|0)!==(j|0))continue;break;}}h&=3;if((h|0)===0)break a;f=0;while(1){z[0+(j+a|0)|0]=c>>>(j<<3);f=f+1|0;if((f|0)===(h|0))break a;j=j+1|0;continue;}}}y=((a>>>0)/(h>>>0)|0);}else y=t+a;v[y]=p;}}';
const CHEERPJ_JI_PATCHED =
  'function jI(v,t,r,p,n){var a=0,z=null,j=0,h=0,y=null,dv=null;if((T.i0&134217728|0)!==0)debugger;j=v.E|0;h=(((n|0)>=0)?n:0-(n|0)|0);a=~~ +Number(r);a:{if((j|0)!==0){if(j>>>0<128){y=v;if((h|0)!==(y.BYTES_PER_ELEMENT|0)){z=y.buffer;dv=z.__mwDv||(z.__mwDv=new DataView(z));if((h|0)===8){dv.setBigInt64(a,p,true);break a;}if((h|0)===4){dv.setInt32(a,p|0,true);break a;}if((h|0)===2){dv.setInt16(a,p|0,true);break a;}debugger;break a;}}y=h===1?a:h===2?(a>>>1):h===4?(a>>>2):h===8?(a>>>3):((a>>>0)/(h>>>0)|0);}else y=t+a;v[y]=p;}}';

const CHEERPJ_AMR_TARGET =
  'function aMR(){var a=null,c=0,f=null;a=[].splice.call(arguments,0);c=a.length;f=a[0+(c-2|0)|0];a.splice((+((a.length)-2|0)),1);c=ir(Q.a2,f)|0;c=HEAP32[20+c>>2]|0;f=Q.a2.a3;return f[0+c|0].apply(null, a);}';
const CHEERPJ_AMS_TARGET =
  'function aMS(){var a=null,c=0,f=null;a=[].splice.call(arguments,0);c=a.length;f=a[0+(c-2|0)|0];a.splice((+((a.length)-2|0)),1);c=ir(Q.a2,f)|0;c=HEAP32[20+c>>2]|0;f=Q.a2.a3;return f[0+c|0].apply(null, a);}';

function makeFastMhLinkBody(fnName: string): string {
  return `function ${fnName}(){var n=arguments.length,m=ir(Q.a2,arguments[n-2])|0,fn=Q.a2.a3[HEAP32[20+m>>2]|0];switch(n){case 2:return fn(arguments[1]);case 3:return fn(arguments[0],arguments[2]);case 4:return fn(arguments[0],arguments[1],arguments[3]);case 5:return fn(arguments[0],arguments[1],arguments[2],arguments[4]);case 6:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[5]);case 7:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[4],arguments[6]);case 8:return fn(arguments[0],arguments[1],arguments[2],arguments[3],arguments[4],arguments[5],arguments[7]);default:{var a=new Array(n-1),i=0,k=n-2;for(;i<k;i++)a[i]=arguments[i];a[k]=arguments[n-1];return fn.apply(null,a);}}}`;
}

const CHEERPJ_AMT_Y_TARGET =
  "function aMT(){return y$([].splice.call(arguments,0));}function y$(c){var h=null,a=0,f=null;a=c.length;f=c[0+(a-2|0)|0];c.splice((+((c.length)-2|0)),1);h=Q.a2;a=ir(h,f)|0;if((HEAP8[28+a>>0]&8)!==0)return c[0].vt[(((HEAP16[140+(HEAP32[16+a>>2]|0)>>1]&512)!==0?1:0)?'i':'v')+(HEAP16[36+a>>1]|0)].apply(null, c);a=HEAP32[20+a>>2]|0;f=h.a3;return f[0+a|0].apply(null, c);}function aMU(){return y$([].splice.call(arguments,0));}";
const CHEERPJ_AMT_Y_PATCHED =
  "function aMT(){return y$(arguments);}function y$(c){var n=c.length,h=Q.a2,m=ir(h,c[n-2])|0,fn=(HEAP8[28+m>>0]&8)!==0?c[0].vt[((HEAP16[140+(HEAP32[16+m>>2]|0)>>1]&512)!==0?'i':'v')+(HEAP16[36+m>>1]|0)]:h.a3[HEAP32[20+m>>2]|0];switch(n){case 2:return fn(c[1]);case 3:return fn(c[0],c[2]);case 4:return fn(c[0],c[1],c[3]);case 5:return fn(c[0],c[1],c[2],c[4]);case 6:return fn(c[0],c[1],c[2],c[3],c[5]);case 7:return fn(c[0],c[1],c[2],c[3],c[4],c[6]);case 8:return fn(c[0],c[1],c[2],c[3],c[4],c[5],c[7]);default:{var a=new Array(n-1),i=0,k=n-2;for(;i<k;i++)a[i]=c[i];a[k]=c[n-1];return fn.apply(null,a);}}}function aMU(){return y$(arguments);}";

const CHEERPJ_VARHANDLE_RE =
  /function (aM[A-Za-z0-9_$]+)\(\)\{var f=null,n=0,l=0,j=null,c=null,a=0,h=null;f=\[\]\.splice\.call\(arguments,0\);c=Q\.a2;a=c\.a29\|0;n=bi\(\(aB\(a,1058680\|0\)\|0\)\|0,1058664\|0,1058588\|0\)\|0;a=aB\(a,1058548\|0\)\|0;l=e\$\(a,(\d+)\|0\)\|0;a=HEAP32\[180\+a>>2\]\|0;c=c\.a3;c=c\[0\+a\|0\]\['f'\+l\];j=f\[0\];f\[0\]=null;h=f\.pop\(\);\+f\.push\(null\);h=\{p:h,f:29,pc:0,a:f,o:0\};return (\()?aV\(h,j\.vt\['v'\+\(HEAP16\[36\+n>>1\]\|0\)\]\(j,c,h\)\)(!==null\?1:0\)\|0)?;\}/g;

const CHEERPJ_G9_TARGET =
  'function g9(l,j,h,f){var r=null,c=0,B=null,z=0,p=null,y=null,a=0,n=0,v=0,t=0;r=ay();p=-24+r|0;P(p);y=l.a2;c=p|0;bJ(c,f|0);B=HEAP8;a=HEAP32[c>>2]|0;if((B[a]&255)===91){a=B[a+1|0]<<24>>24;if(((a-84|0)^7)+1>>>0<2){a=HEAP32[132+f>>2]& -2;}n=j.E|0;if(n>>>0<256){P(r);return ((n|0)===(a|0)?1:0)|0;}if(a>>>0<256){P(r);return 0|0;}a=fM(a|0,n|0)|0;P(r);return a|0;}if((HEAP16[140+f>>1]&512)!==0){a=16+p|0;n=8+p|0;v=h.C|0;a:if((v|0)!==0){v=v|0;while(1){t=152+v|0;fU(a|0,t);fO(n|0,t);p=HEAP32;t=HEAP32[a>>2]>>2|0;y=HEAP32;z=HEAP32[n>>2]>>2|0;if(p!==y||t!==z)while(1){if(((p[t]|0)|0)==(f|0)){v=1;break a;}iZ(a)|0;p=HEAP32;t=HEAP32[a>>2]>>2|0;if(p!==y||t!==z)continue;break;}v=HEAP32[132+v>>2]|0;if((v|0)!==0){v=v|0;continue;}break;}v=0;}else{v=0;}P(r);return v|0;}if(((HEAP32[156+(y.a29|0)>>2]|0)|0)==(f|0)){P(r);return 1|0;}if((HEAP16[142+f>>1]&65535)>2){a=HEAP32[180+f>>2]|0;if((a|0)!==0){p=y.a3;a=(h instanceof p[0+a|0])?1:0|0;P(r);return ((a&1)!==0?1:0)|0;}P(r);return 0|0;}P(r);return 0|0;}';
const CHEERPJ_G9_PATCHED =
  'var __mwG9Cache=new Map(),__mwG9K1=new Int32Array(2048),__mwG9K2=new Int32Array(2048),__mwG9Val=new Uint8Array(2048),__mwG9C=0,__mwG9F=0,__mwG9R=0;function __mwG9Put(c,f,v){var m=__mwG9Cache.get(c);if(m===undefined){m=new Map();__mwG9Cache.set(c,m);}m.set(f,v);var idx=((Math.imul(c,-1640531527)^Math.imul(f,-2048144789))>>>21)&2047;__mwG9K1[idx]=c;__mwG9K2[idx]=f;__mwG9Val[idx]=v;__mwG9C=c;__mwG9F=f;__mwG9R=v;}function g9(l,j,h,f){var r=null,c=0,B=null,z=0,p=null,y=null,a=0,n=0,v=0,t=0;var _je=j.E|0,_hc=0,_res=0;if(_je===0){_hc=h.C|0;if(_hc!==0){if((_hc|0)===(f|0))return 1|0;if(_hc===__mwG9C&&f===__mwG9F)return __mwG9R|0;var _gi=((Math.imul(_hc,-1640531527)^Math.imul(f,-2048144789))>>>21)&2047;if(__mwG9K1[_gi]===_hc&&__mwG9K2[_gi]===f){var _gv=__mwG9Val[_gi]|0;__mwG9C=_hc;__mwG9F=f;__mwG9R=_gv;return _gv;}var _gm=__mwG9Cache.get(_hc);if(_gm!==undefined){var _gh=_gm.get(f);if(_gh!==undefined){_gh=_gh|0;__mwG9K1[_gi]=_hc;__mwG9K2[_gi]=f;__mwG9Val[_gi]=_gh;__mwG9C=_hc;__mwG9F=f;__mwG9R=_gh;return _gh;}}}}r=ay();p=-24+r|0;P(p);y=l.a2;c=p|0;bJ(c,f|0);B=HEAP8;a=HEAP32[c>>2]|0;if((B[a]&255)===91){a=B[a+1|0]<<24>>24;if(((a-84|0)^7)+1>>>0<2){a=HEAP32[132+f>>2]& -2;}n=j.E|0;if(n>>>0<256){_res=((n|0)===(a|0)?1:0)|0;P(r);return _res;}if(a>>>0<256){P(r);return 0|0;}a=fM(a|0,n|0)|0;P(r);return a|0;}if((HEAP16[140+f>>1]&512)!==0){a=16+p|0;n=8+p|0;v=h.C|0;a:if((v|0)!==0){v=v|0;while(1){t=152+v|0;fU(a|0,t);fO(n|0,t);p=HEAP32;t=HEAP32[a>>2]>>2|0;y=HEAP32;z=HEAP32[n>>2]>>2|0;if(p!==y||t!==z)while(1){if(((p[t]|0)|0)==(f|0)){v=1;break a;}iZ(a)|0;p=HEAP32;t=HEAP32[a>>2]>>2|0;if(p!==y||t!==z)continue;break;}v=HEAP32[132+v>>2]|0;if((v|0)!==0){v=v|0;continue;}break;}v=0;}else{v=0;}if(_je===0&&_hc!==0)__mwG9Put(_hc,f,v|0);P(r);return v|0;}if(((HEAP32[156+(y.a29|0)>>2]|0)|0)==(f|0)){if(_je===0&&_hc!==0&&((HEAP16[142+f>>1]&65535)>2))__mwG9Put(_hc,f,1);P(r);return 1|0;}if((HEAP16[142+f>>1]&65535)>2){a=HEAP32[180+f>>2]|0;if((a|0)!==0){p=y.a3;a=(h instanceof p[0+a|0])?1:0|0;_res=((a&1)!==0?1:0)|0;}else{_res=0|0;}if(_je===0&&_hc!==0)__mwG9Put(_hc,f,_res);P(r);return _res;}P(r);return 0|0;}';

const CHEERPJ_N8_JIT_TARGET =
  'if((h&255)===68){if((r&2)===0){HEAP16[(HEAP32[44+l>>2]|0)>>1]=70;j=Be(f,a,l);HEAP8[28+l>>0]=HEAP8[28+l>>0]|2;if(j!==null){f=v.a;+f.push(v.p);return j.apply(null, f);}}}else HEAP8[31+l>>0]=h+1|0;';
const CHEERPJ_N8_JIT_PATCHED =
  'if((h&255)===68){if((r&2)===0){HEAP16[(HEAP32[44+l>>2]|0)>>1]=70;j=Be(f,a,l);HEAP8[28+l>>0]=HEAP8[28+l>>0]|2;if(j!==null){f=v.a;+f.push(v.p);return j.apply(null, f);}}else if((v.pc|0)===0&&v.__mwFresh===1){v.__mwFresh=0;var _jf=f.a3[HEAP32[20+l>>2]|0];if(_jf!==undefined&&_jf!==null&&_jf.__mwJit===1){f=v.a;+f.push(v.p);return _jf.apply(null, f);}}}else{var _nh=(h&255)+6;HEAP8[31+l>>0]=(_nh>68?68:_nh)|0;v.__mwFresh=0;}';

const CHEERPJ_APC_TARGET =
  'function apc(t,r,p,n,l){var f=null,z=null,y=null,v=null,j=0,h=null,a=0,c=0;f={p:r,f:p,pc:n,a:l,o:0};h="CheerpJContinue";z="CheerpJStub";y="CheerpJRestart";v="CheerpJCast";if(h===t){h=t;}else{a=p;if(z===t){c=HEAP8[28+a>>0]|0;if((c&32)===0){j=mq(a,n>>1)|0;if((HEAP16[j>>1]&65535)>49){Be(Q.a2,HEAP32[16+a>>2]|0,a);c=HEAP8[28+a>>0]|0;}a=HEAP32[40+a>>2]|0;a=HEAP8[2+a>>0]<<8|HEAP8[3+a>>0];if((c&64)!==0){a=(a|0)!==0?a+1|0:2|0;}f.o=a+(HEAP16[14+j>>1]<<16>>16)|0;return n8(f,null);}h="CheerpJContinue";h=h;}';
const CHEERPJ_APC_PATCHED =
  'var __mwRejit=new Set(),__mwRDT={__mwRdtSentinel:1};self.__mwRDT=__mwRDT;self.__mwRDTDepth=0;self.__mwRDTThread=null;function apc(t,r,p,n,l){if(t===__mwRDT)throw __mwRDT;var f=null,z=null,y=null,v=null,j=0,h=null,a=0,c=0;f={p:r,f:p,pc:n,a:l,o:0};h="CheerpJContinue";z="CheerpJStub";y="CheerpJRestart";v="CheerpJCast";if(h===t){h=t;}else{a=p;if(z===t){c=HEAP8[28+a>>0]|0;if((c&32)===0){j=mq(a,(n>>1)^(n>>31))|0;if(j!==0){var _hc=HEAP16[j>>1]&65535;if(_hc<70){_hc++;HEAP16[j>>1]=_hc;}if(_hc>=8&&(typeof __mwSkipJitMethods==="undefined"||!__mwSkipJitMethods.has(a|0))){var _rk=a*4294967296+j;if(!__mwRejit.has(_rk)){__mwRejit.add(_rk);var _rc=typeof __mwRejitCnt!=="undefined"?(__mwRejitCnt.get(a|0)||0):0;if(_rc<6){if(typeof __mwRejitCnt!=="undefined")__mwRejitCnt.set(a|0,_rc+1);HEAP16[j>>1]=70;Be(Q.a2,HEAP32[16+a>>2]|0,a);self.__mwRejitCount=(self.__mwRejitCount||0)+1;c=HEAP8[28+a>>0]|0;}}}}a=HEAP32[40+a>>2]|0;a=HEAP8[2+a>>0]<<8|HEAP8[3+a>>0];if((c&64)!==0){a=(a|0)!==0?a+1|0:2|0;}f.o=a+(j!==0?(HEAP16[14+j>>1]<<16>>16):0)|0;return n8(f,null);}else{if((HEAP16[32+a>>1]<<16>>16)>0){j=mq(a,(n>>1)^(n>>31))|0;if(j!==0){var _hc2=HEAP16[j>>1]&65535;if(_hc2<70){_hc2++;HEAP16[j>>1]=_hc2;}if(_hc2>=8&&(typeof __mwSkipJitMethods==="undefined"||!__mwSkipJitMethods.has(a|0))){var _rk2=a*4294967296+j;if(!__mwRejit.has(_rk2)){__mwRejit.add(_rk2);var _rc2=typeof __mwRejitCnt!=="undefined"?(__mwRejitCnt.get(a|0)||0):0;if(_rc2<6){if(typeof __mwRejitCnt!=="undefined")__mwRejitCnt.set(a|0,_rc2+1);HEAP16[j>>1]=70;Be(Q.a2,HEAP32[16+a>>2]|0,a);self.__mwRejitCount=(self.__mwRejitCount||0)+1;}}}}}}h="CheerpJContinue";h=h;}';

const CHEERPJ_APA_TARGET = 'function apa(c,a){if((T.i19&255)===0)aZ(a);throw c;}';
const CHEERPJ_APA_PATCHED =
  'function apa(c,a){if(c===__mwRDT)throw c;if((T.i19&255)===0)aZ(a);throw c;}';

const CHEERPJ_APN_TARGET =
  "function apN(f,c){var a=null;a=rt(f,c);if(a===undefined)throw 'CheerpJContinue';return a;}";
const CHEERPJ_APN_PATCHED =
  "var __mwRdtClass=0;function apN(f,c){if(self.__mwRDTDepth>0&&self.__mwRDTThread===Q&&(T.i19&255)===0&&T.a17===null&&f!==null){var _rc=f.vt?(f.vt.C|0):0;if(__mwRdtClass!==0&&_rc===__mwRdtClass){self.__mwRdtFast=(self.__mwRdtFast||0)+1;throw self.__mwRDT;}if(__mwRdtClass===0&&_rc!==0&&(HEAP32[4+_rc>>2]|0)===54){var _kp=HEAP32[8+_rc>>2]|0;if((HEAP8[_kp]&255)===110&&(HEAP8[_kp+21]&255)===82){var _cn='';for(var _i=0;_i<54;_i++)_cn+=String.fromCharCode(HEAP8[_kp+_i]|0);if(_cn==='net/minecraft/server/RunningOnDifferentThreadException'){__mwRdtClass=_rc;self.__mwRdtFast=(self.__mwRdtFast||0)+1;throw self.__mwRDT;}}}}var a=null;a=rt(f,c);if(a===undefined)throw 'CheerpJContinue';return a;}";

const CHEERPJ_AP7_HEAD_TARGET = 'function ap7(';
const CHEERPJ_AP7_HEAD_PATCHED =
  'var __mwISlots=new Map();function __mwRegISlot(m,o,k){var a=__mwISlots.get(m);if(a===undefined){a=[];__mwISlots.set(m,a);}a.push(o,k);}function ap7(';
const CHEERPJ_AP7_MULTI_I_TARGET = "HEAP16[38+n>>1]=p;l.prototype['i'+h]=B;";
const CHEERPJ_AP7_MULTI_I_PATCHED =
  "HEAP16[38+n>>1]=p;var _ik='i'+h;l.prototype[_ik]=B;__mwRegISlot(n|0,l.prototype,_ik);";
const CHEERPJ_AP7_DEF_I_TARGET =
  "if((y|0)!=(0|0)){a=HEAP32[20+y>>2]|0;j=a5.a3;j=j[0+a|0];an['i'+(ut(by|0,p)|0)]=j;}";
const CHEERPJ_AP7_DEF_I_PATCHED =
  "if((y|0)!=(0|0)){a=HEAP32[20+y>>2]|0;j=a5.a3;j=j[0+a|0];var _ik2='i'+(ut(by|0,p)|0);an[_ik2]=j;__mwRegISlot(y|0,an,_ik2);}";
const CHEERPJ_AZO_TARGET = 'a="],o:0};";';
const CHEERPJ_AZO_PATCHED = 'a="],o:0,__mwFresh:1};";';
const CHEERPJ_LH_TARGET =
  "function lH(h,f,c){var a=0,j=null;a=HEAP32[24+h>>2]|0;if((a|0)!==0){j=aw;self[j[0+(a-1|0)|0]] = c;}a=HEAP32[20+h>>2]|0;j=f.a3;j[0+a|0]=c;if((HEAP8[28+h>>0]&8)!==0){a=HEAP32[180+(HEAP32[16+h>>2]|0)>>2]|0;j=f.a3;j=j[0+a|0];j.prototype['v'+(HEAP16[36+h>>1]|0)]=c;a=HEAP16[38+h>>1]|0;if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=c;}}";
const CHEERPJ_LH_PATCHED =
  "function lH(h,f,c){var a=0,j=null;a=HEAP32[24+h>>2]|0;if((a|0)!==0){j=aw;self[j[0+(a-1|0)|0]] = c;}a=HEAP32[20+h>>2]|0;j=f.a3;j[0+a|0]=c;if((HEAP8[28+h>>0]&8)!==0){a=HEAP32[180+(HEAP32[16+h>>2]|0)>>2]|0;j=f.a3;j=j[0+a|0];j.prototype['v'+(HEAP16[36+h>>1]|0)]=c;a=HEAP16[38+h>>1]|0;if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=c;}var _sl=__mwISlots.get(h|0);if(_sl!==undefined){for(var _si=0;_si<_sl.length;_si+=2)_sl[_si][_sl[_si+1]]=c;}}";
const CHEERPJ_YI_TARGET =
  "if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=l;}HEAP8[31+c>>0]=68;";
const CHEERPJ_YI_PATCHED =
  "if((a&65535)!==0)j.prototype['i'+((a&65535)-1|0)]=l;}var _sl2=__mwISlots.get(c|0);if(_sl2!==undefined){for(var _si2=0;_si2<_sl2.length;_si2+=2)_sl2[_si2][_sl2[_si2+1]]=l;}HEAP8[31+c>>0]=68;";

const CHEERPJ_ASN_TARGET =
  "function asN(n,l,j,h){var f=0,p=-0.,c=0,a=-0.;f=n.i27|0;if((f&4096)!==0)n.i27=f&61439;else{c=f|3072;n.i27=c;a=+Number(j);if(a===0){c=f&62208|3075;}else{if(!(l)){p=+Date.now();c=n.i27|0;a=a/1.0E+6+p;}n.d18=a;c=c&65280|4;}n.i27=c;aZ({p:h,f:7,pc:86,a:null,o:0});throw 'CheerpJContinue';}}";
const CHEERPJ_ASN_PATCHED =
  "function asN(n,l,j,h){var f=0,p=-0.,c=0,a=-0.;f=n.i27|0;if((f&4096)!==0)n.i27=f&61439;else{c=f|3072;n.i27=c;a=+Number(j);if(n===T.__mwRenderThread&&(a===0||l||a>=2000000))T.__mwWantRender=0;if(a===0){c=f&62208|3075;}else{if(!(l)){if(a>0){if(n===T.__mwRenderThread&&a<1000000)a=1000000;else if(n===T.__mwServerThread&&a<2000000)a=2000000;}p=+Date.now();c=n.i27|0;a=a/1.0E+6+p;}n.d18=a;c=c&65280|4;}n.i27=c;aZ({p:h,f:7,pc:86,a:null,o:0});throw 'CheerpJContinue';}}";

const CHEERPJ_GT_TARGET =
  'if(((c instanceof RangeError|0)&1)!==0){a=Q;uu(a,n,(aB(a.a2.a29|0,1063408|0)|0)|0);break a;}}debugger;}}';
const CHEERPJ_GT_PATCHED =
  'if(((c instanceof RangeError|0)&1)!==0){a=Q;uu(a,n,(aB(a.a2.a29|0,1063408|0)|0)|0);break a;}}if((self.__mwGtErrCount=(self.__mwGtErrCount||0)+1)<=20)console.error("CheerpJ uncaught JS error:",c);debugger;}}';

const CHEERPJ_MEM_DECL_TARGET = 'var memory=new WebAssembly.Memory({initial:18,maximum:4096});';
const CHEERPJ_MEM_DECL_PATCHED = 'var memory=new WebAssembly.Memory({initial:18,maximum:16383});';

const CHEERPJ_YT_HEAD_TARGET =
  'function yT(M,R,U,X,aa,ah,ak){var an=null,B=null,n=0,v=0,E=0,K=null,H=0,ad=0,p=0,a=null,c=null,f=null,j=null,l=null,r=null,t=null,y=null,z=null,h=0;an=ay();B=-4280+an|0;P(B);n=32+B|0;yR(n);v=24+B|0;yP(v);E=16+B|0;yU(E,n,v,M|0,R|0,U|0,X|0,aa|0,ah,ak,0);';
const CHEERPJ_YT_HEAD_PATCHED =
  'var __mwSkipJitMethods=new Set(),__mwRejitCnt=new Map();function yT(M,R,U,X,aa,ah,ak){var an=null,B=null,n=0,v=0,E=0,K=null,H=0,ad=0,p=0,a=null,c=null,f=null,j=null,l=null,r=null,t=null,y=null,z=null,h=0;var _xm=X|0;if(_xm===0||__mwSkipJitMethods.has(_xm))return null;var _zc=HEAP32[40+_xm>>2]|0;if(_zc!==0){var _cl=((HEAP8[4+_zc]<<24)|(HEAP8[5+_zc]<<16)|(HEAP8[6+_zc]<<8)|HEAP8[7+_zc])>>>0;if(_cl>=3200){if((ah|0)!==0||(HEAP32[4+U>>2]===29&&aT(_xm)==="createParser")){__mwSkipJitMethods.add(_xm);self.__mwYtSkipped=(self.__mwYtSkipped||0)+1;return null;}}}an=ay();B=-4280+an|0;P(B);n=32+B|0;yR(n);v=24+B|0;yP(v);E=16+B|0;try{yU(E,n,v,M|0,R|0,U|0,X|0,aa|0,ah,ak,0);}catch(_ye){__mwSkipJitMethods.add(_xm);self.__mwYtCaught=(self.__mwYtCaught||0)+1;if(self.__mwYtCaught<=10)console.warn("MineWeb: CheerpJ JIT fallback after C++ error:",aT(_xm),_ye);try{yw(v);yF(n);}catch(_ce){}P(an);return null;}';

const CHEERPJ_BE_HEAD_TARGET =
  'function Be(H,K,M){var p=null,R=0,y=0,z=0,B=null,a=null,n=0,h=0,c=0,E=0,f=null,l=null,j=null,v=null,t=null,r=null;p=ay();a=-16+p|0;P(a);R=HEAP8[29+M>>0]|0;y=HEAP8[28+M>>0]|0;';
const CHEERPJ_BE_HEAD_PATCHED =
  'var __mwHostLE=new Uint8Array(new Uint16Array([1]).buffer)[0]===1,__mwFieldMaps=new Map(),__mwClsNames=new Map(),__mwGX=[1,-1,1,-1,1,-1,1,-1,0,0,0,0,1,0,-1,0],__mwGY=[1,1,-1,-1,0,0,0,0,1,-1,1,-1,1,-1,1,-1],__mwGZ=[0,0,0,0,1,1,-1,-1,1,1,-1,-1,0,1,0,-1],__mwPCStrats=new Map(),__mwPCDataF=null,__mwPCStores=new Map(),__mwPCPals=new Map(),__mwDBufF=null,__mwDVolF=null,__mwLcgLo=0,__mwLcgHi=0,__mwSeedBig=null,__mwSeedLo=0,__mwSeedHi=0,__mwBBCls=0,__mwBBF=null,__mwBBBufF=null,__mwTopoLenF=null,__mwQuadF=null,__mwMatF=null,__mwQInstF=null,__mwVec3Cls=0,__mwVec3F=null,__mwBpF=new Map(),__mwSecCopyF=null,__mwRngSentinel=281474976710656n,__mwBBI=0,__mwBBF32=null,__mwBBI32=null,__mwBBSlab=null,__mwBBOff=0;' +
  'function __mwClassName(C){if((C|0)===0)return "";var c=__mwClsNames.get(C);if(c!==undefined)return c;var kl=HEAP32[4+C>>2]|0,kp=HEAP32[8+C>>2]|0;c="";for(var i=0;i<kl;i++)c+=String.fromCharCode(HEAP8[kp+i]|0);__mwClsNames.set(C,c);return c;}' +
  'function __mwGetFieldMap(ak){var cached=__mwFieldMaps.get(ak);if(cached!==undefined)return cached;var X=ay(),a=-48+X|0;P(a);var M=Object.create(null),p=24+a|0;iG(p|0);if((ak|0)!==0){var n=16+a|0,z=8+a|0,t=a|0,v=ak|0;while(1){d4(n|0,32+v|0);dQ(z|0,0);var h=HEAP32[n>>2]|0,U=HEAP32[z>>2]|0;if((h|0)!==(U|0)){while(1){h=8+h|0;jZ(t,p,h|0);var l=HEAP8[4+t>>0]|0;if((l&255)!==0){l=HEAP8[HEAP32[8+h>>2]|0]&255;var pfx=(l===73||l===90||l===66||l===67||l===83)?"n":((l===70||l===68)?"d":"f");var slot=HEAP16[16+h>>1]&65535;var fname=aT(h|0);if(M[fname]===undefined)M[fname]=pfx+slot;}gT(n)|0;h=HEAP32[n>>2]|0;if((h|0)!==(U|0))continue;break;}}v=HEAP32[132+v>>2]|0;if((v|0)!==0)continue;break;}}oe(p);P(X);__mwFieldMaps.set(ak,M);return M;}' +
  'function __mwGetBpF(bp){var c=bp.vt?(bp.vt.C|0):0;if(c===0)return null;var m=__mwBpF.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/core/BlockPos"||cn==="net/minecraft/core/BlockPos$MutableBlockPos"){var fm=__mwGetFieldMap(c);m=(fm.x&&fm.y&&fm.z)?fm:null;}else{m=null;}__mwBpF.set(c,m);return m;}' +
  'function __mwTryBBAlloc(bb,vCount,reqBlk){var sl=self.__mwSlabs,bf=__mwBBF;if(sl===undefined||bf===null)return 0;if((bb[bf.b]|0)===0||(bb[bf.ef]|0)!==0)return 0;var isBlk=(bb[bf.bk]|0)!==0,isEnt=!isBlk&&(bb[bf.en]|0)!==0;if(reqBlk?!isBlk:(!isBlk&&!isEnt))return 0;var vs=bb[bf.vs]|0;if((isBlk&&vs!==28)||(isEnt&&vs!==36))return 0;var verts=bb[bf.vc]|0;if(verts<0||verts+vCount>=16000000)return 0;var topo=bb[bf.tp];if(topo===null||topo===undefined)return 0;if(__mwTopoLenF===null){var tc=topo.vt?(topo.vt.C|0):0;if(tc===0)return 0;var tf=__mwGetFieldMap(tc);if(!tf.primitiveLength)return 0;__mwTopoLenF=tf.primitiveLength;}if((topo[__mwTopoLenF]|0)===2)return 0;var buf=bb[bf.buf];if(buf===null||buf===undefined)return 0;if(__mwBBBufF===null){var bc=buf.vt?(buf.vt.C|0):0;if(bc===0)return 0;var bff=__mwGetFieldMap(bc);if(!bff.pointer||!bff.capacity||!bff.writeOffset)return 0;__mwBBBufF={p:bff.pointer,c:bff.capacity,w:bff.writeOffset};}var ptr=buf[__mwBBBufF.p];if(typeof ptr!=="bigint"||ptr===0n)return 0;var bytes=vCount*vs,wOff=buf[__mwBBBufF.w],newWOff=wOff+BigInt(bytes);if(newWOff>buf[__mwBBBufF.c])return 0;var vPtr=ptr+wOff,s=sl[Number(vPtr>>30n)-1],off=Number(vPtr&0x3fffffffn);if(s===undefined||s===null||off<0||off+bytes>s.byteLength||(off&3)!==0||(s.byteOffset&3)!==0)return 0;buf[__mwBBBufF.w]=newWOff;bb[bf.vp]=vPtr+BigInt((vCount-1)*vs);bb[bf.vc]=(verts+vCount)|0;__mwBBI=off>>>2;__mwBBF32=s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,s.byteLength>>2));__mwBBI32=s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2));__mwBBSlab=s;__mwBBOff=off;return isBlk?1:2;}' +
  'function __mwSplitLcgStep(o,bits){var lo=o.__mwLo,hi=o.__mwHi,p0=lo*15525485+11,nLo=p0&0xffffff,carry=Math.floor(p0*5.9604644775390625e-8),nHi=(carry+lo*1502+hi*15525485)&0xffffff;o.__mwLo=nLo;o.__mwHi=nHi;var sh=48-(bits|0);return sh>=24?((nHi>>>(sh-24))|0):(((nHi<<(24-sh))|(nLo>>>sh))|0);}' +
  'function __mwFastUtilMix32(lo,hi){var l0=lo&65535,l1=lo>>>16,p0=Math.imul(l0,0x7c15),p1=Math.imul(l0,0x7f4a)+Math.imul(l1,0x7c15)+(p0>>>16);var hLo=((p1<<16)|(p0&65535))>>>0,hHi=(Math.imul(l1,0x7f4a)+(p1>>>16)+Math.imul(lo,0x9e3779b9)+Math.imul(hi,0x7f4a7c15))>>>0;hLo=(hLo^hHi)>>>0;return (hLo^(hLo>>>16)^(hHi<<16))|0;}' +
  'function __mwMakeBitWriteWrapper(fn,fData,fBits,fMask,fSize,fVpl,returnOld){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var w=function(a0,a1,a2,p){var sz=a0[fSize]|0;if(a1>=0&&a1<sz){var m32=a0.__mwMask32;if(m32===undefined){m32=Number(BigInt.asUintN(32,a0[fMask]))|0;a0.__mwMask32=m32;}if(a2>=0&&(a2>>>0)<=(m32>>>0)){var b=a0[fBits]|0,vpl=a0[fVpl]|0,da=a0[fData];if(b>0&&b<=32&&vpl>0&&(da instanceof BigInt64Array)){var u32=da.__mwU32||(da.__mwU32=new Uint32Array(da.buffer,da.byteOffset,da.length<<1));var ci=(a1/vpl)|0,bi=(a1-ci*vpl)*b,wIdx=ci<<1,nv=a2&m32;if(bi+b<=32){var lo=u32[wIdx];var old=returnOld?(((lo>>>bi)&m32)|0):null;u32[wIdx]=(lo&~(m32<<bi))|(nv<<bi);return old;}else if(bi>=32){var sh=bi-32,hi=u32[wIdx+1];var old=returnOld?(((hi>>>sh)&m32)|0):null;u32[wIdx+1]=(hi&~(m32<<sh))|(nv<<sh);return old;}else{var lo=u32[wIdx],hi=u32[wIdx+1],loBits=32-bi;var old=returnOld?((((lo>>>bi)|(hi<<loBits))&m32)|0):null;u32[wIdx]=(lo&~(m32<<bi))|(nv<<bi);u32[wIdx+1]=(hi&~(m32>>>loBits))|(nv>>>loBits);return old;}}}}return fn(a0,a1,a2,p);};w.__mwJit=1;return w;}' +
  'function __mwMakeLongColGetWrapper(mode,fn,fKey,fVal,fMask,fN,fNull,fDef){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var w=function(a0,a1,a2,p){var ka=a0[fKey];if(!(ka instanceof BigInt64Array))return fn(a0,a1,a2,p);var lo=Number(BigInt.asUintN(32,a2))>>>0,hi=Number(BigInt.asUintN(32,a2>>32n))>>>0;if((lo|hi)===0){if(mode===3)return a0[fNull]?1:0;return a0[fNull]?a0[fVal][a0[fN]|0]:a0[fDef];}var u32=ka.__mwU32||(ka.__mwU32=new Uint32Array(ka.buffer,ka.byteOffset,ka.length<<1));var mask=a0[fMask]|0,start=__mwFastUtilMix32(lo,hi)&mask,pos=start;while(true){var p2=pos<<1,clo=u32[p2],chi=u32[p2+1];if((clo|chi)===0){return mode===3?0:a0[fDef];}if(clo===lo&&chi===hi){return mode===3?1:a0[fVal][pos];}pos=(pos+1)&mask;if(pos===start)return mode===3?0:a0[fDef];}};w.__mwJit=1;return w;}' +
  'function __mwGetStoreMeta(st){var c=st.vt?(st.vt.C|0):0;if(c===0)return null;var m=__mwPCStores.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/util/SimpleBitStorage"){var f=__mwGetFieldMap(c);m=(f.data&&f.bits&&f.mask&&f.size&&f.valuesPerLong)?{k:1,d:f.data,b:f.bits,m:f.mask,s:f.size,v:f.valuesPerLong}:null;}else if(cn==="net/minecraft/util/ZeroBitStorage"){var f2=__mwGetFieldMap(c);m=f2.size?{k:2,s:f2.size}:null;}else{m=null;}__mwPCStores.set(c,m);return m;}' +
  'function __mwGetPalMeta(pal){var c=pal.vt?(pal.vt.C|0):0;if(c===0)return null;var m=__mwPCPals.get(c);if(m!==undefined)return m;var cn=__mwClassName(c);if(cn==="net/minecraft/world/level/chunk/SingleValuePalette"){var f=__mwGetFieldMap(c);m=f.value?{k:1,v:f.value}:null;}else if(cn==="net/minecraft/world/level/chunk/LinearPalette"){var f2=__mwGetFieldMap(c);m=(f2.values&&f2.size)?{k:2,a:f2.values,s:f2.size}:null;}else if(cn==="net/minecraft/world/level/chunk/HashMapPalette"){var f3=__mwGetFieldMap(c);m=f3.values?{k:3,m:f3.values,b:null}:null;}else{m=null;}__mwPCPals.set(c,m);return m;}' +
  'function __mwResolvePCData(dat,idx){if(dat===null||dat===undefined)return undefined;var dfc=dat.__mwFast;if(dfc!==undefined){var idx0=idx|0;if(idx0<0||idx0>=dfc.sz)return undefined;var id0;if(dfc.k===1){var b0=dfc.b,vpl0=dfc.vpl,u320=dfc.u32,m320=dfc.m32,ci0=(idx0/vpl0)|0,bi0=(idx0-ci0*vpl0)*b0,w0=ci0<<1;if(bi0+b0<=32)id0=((u320[w0]>>>bi0)&m320)|0;else if(bi0>=32)id0=((u320[w0+1]>>>(bi0-32))&m320)|0;else id0=(((u320[w0]>>>bi0)|(u320[w0+1]<<(32-bi0)))&m320)|0;}else{id0=0;}if(dfc.pk===1){if(id0!==0)return undefined;var sv0=dfc.pal[dfc.pv];return (sv0!==null&&sv0!==undefined)?sv0:undefined;}if(dfc.pk===2){if(id0<(dfc.pal[dfc.ps]|0)){var lv0=dfc.pal[dfc.pa][id0];return (lv0!==null&&lv0!==undefined)?lv0:undefined;}return undefined;}var arr0=dfc.bm[dfc.fb];if(!arr0||id0>=arr0.length)return undefined;var hv0=arr0[id0];return (hv0!==null&&hv0!==undefined)?hv0:undefined;}if(__mwPCDataF===null){var dc=dat.vt?(dat.vt.C|0):0;if(dc===0)return undefined;var df=__mwGetFieldMap(dc);if(!df.storage||!df.palette)return undefined;__mwPCDataF={s:df.storage,p:df.palette};}var st=dat[__mwPCDataF.s],pal=dat[__mwPCDataF.p];if(!st||!pal)return undefined;var sm=__mwGetStoreMeta(st),pm=__mwGetPalMeta(pal);if(sm===null||pm===null)return undefined;if(pm.k===3&&pm.b===null){var bm0=pal[pm.m];if(!bm0)return undefined;var bc0=bm0.vt?(bm0.vt.C|0):0;if(bc0===0)return undefined;var bmf0=__mwGetFieldMap(bc0);if(!bmf0.byId)return undefined;pm.b=bmf0.byId;}var fast=null;if(sm.k===1){var sz1=st[sm.s]|0,b1=st[sm.b]|0,vpl1=st[sm.v]|0,da1=st[sm.d];if(b1>0&&b1<=32&&vpl1>0&&(da1 instanceof BigInt64Array)){var m321=st.__mwMask32;if(m321===undefined){m321=Number(BigInt.asUintN(32,st[sm.m]))|0;st.__mwMask32=m321;}var u321=da1.__mwU32||(da1.__mwU32=new Uint32Array(da1.buffer,da1.byteOffset,da1.length<<1));fast={k:1,sz:sz1,b:b1,vpl:vpl1,m32:m321,u32:u321,pk:pm.k,pal:pal,pv:pm.v,pa:pm.a,ps:pm.s,bm:pm.k===3?pal[pm.m]:null,fb:pm.b};}}else{fast={k:2,sz:st[sm.s]|0,b:0,vpl:0,m32:0,u32:null,pk:pm.k,pal:pal,pv:pm.v,pa:pm.a,ps:pm.s,bm:pm.k===3?pal[pm.m]:null,fb:pm.b};}if(fast!==null&&(fast.pk!==3||fast.bm)){dat.__mwFast=fast;return __mwResolvePCData(dat,idx);}return undefined;}' +
  'function __mwPerlinLerp(perms,ix,iy,iz,dx,dy,dz,fy0){var _fr=Math.fround;var c0=perms[ix&255]&255,c1=perms[(ix+1)&255]&255;var c00=perms[(c0+iy)&255]&255,c01=perms[(c0+iy+1)&255]&255,c10=perms[(c1+iy)&255]&255,c11=perms[(c1+iy+1)&255]&255;var p000=perms[(c00+iz)&255]&15,p100=perms[(c10+iz)&255]&15,p010=perms[(c01+iz)&255]&15,p110=perms[(c11+iz)&255]&15,p001=perms[(c00+iz+1)&255]&15,p101=perms[(c10+iz+1)&255]&15,p011=perms[(c01+iz+1)&255]&15,p111=perms[(c11+iz+1)&255]&15;var dxm1=_fr(dx-1),dym1=_fr(dy-1),dzm1=_fr(dz-1);var d000=_fr(_fr(_fr(__mwGX[p000]*dx)+_fr(__mwGY[p000]*dy))+_fr(__mwGZ[p000]*dz));var d100=_fr(_fr(_fr(__mwGX[p100]*dxm1)+_fr(__mwGY[p100]*dy))+_fr(__mwGZ[p100]*dz));var d010=_fr(_fr(_fr(__mwGX[p010]*dx)+_fr(__mwGY[p010]*dym1))+_fr(__mwGZ[p010]*dz));var d110=_fr(_fr(_fr(__mwGX[p110]*dxm1)+_fr(__mwGY[p110]*dym1))+_fr(__mwGZ[p110]*dz));var d001=_fr(_fr(_fr(__mwGX[p001]*dx)+_fr(__mwGY[p001]*dy))+_fr(__mwGZ[p001]*dzm1));var d101=_fr(_fr(_fr(__mwGX[p101]*dxm1)+_fr(__mwGY[p101]*dy))+_fr(__mwGZ[p101]*dzm1));var d011=_fr(_fr(_fr(__mwGX[p011]*dx)+_fr(__mwGY[p011]*dym1))+_fr(__mwGZ[p011]*dzm1));var d111=_fr(_fr(_fr(__mwGX[p111]*dxm1)+_fr(__mwGY[p111]*dym1))+_fr(__mwGZ[p111]*dzm1));var fx=_fr(_fr(_fr(dx*dx)*dx)*_fr(_fr(dx*_fr(_fr(dx*6)-15))+10));var fy=_fr(_fr(_fr(fy0*fy0)*fy0)*_fr(_fr(fy0*_fr(_fr(fy0*6)-15))+10));var fz=_fr(_fr(_fr(dz*dz)*dz)*_fr(_fr(dz*_fr(_fr(dz*6)-15))+10));var x00=_fr(d000+_fr(fx*_fr(d100-d000))),x10=_fr(d010+_fr(fx*_fr(d110-d010))),y0=_fr(x00+_fr(fy*_fr(x10-x00)));var x01=_fr(d001+_fr(fx*_fr(d101-d001))),x11=_fr(d011+_fr(fx*_fr(d111-d011))),y1=_fr(x01+_fr(fy*_fr(x11-x01)));return _fr(y0+_fr(fz*_fr(y1-y0)));}' +
  'function __mwLcgNext(lLo,lHi,rLo,rHi){var x0=lLo&65535,x1=lLo>>>16;var p00=Math.imul(x0,0x7f2d)>>>0,p01=Math.imul(x0,0x4c95)>>>0,p10=Math.imul(x1,0x7f2d)>>>0;var mid=(p00>>>16)+(p01&65535)+(p10&65535);var tLo=((((mid&65535)<<16)|(p00&65535))>>>0)+0xf767814f;var tHi=((mid>>>16)+(p01>>>16)+(p10>>>16)+(Math.imul(x1,0x4c95)>>>0)+Math.imul(lLo,0x5851f42d)+Math.imul(lHi,0x4c957f2d)+0x14057b7e+(tLo>0xffffffff?1:0))>>>0;tLo=tLo>>>0;var y0=tLo&65535,y1=tLo>>>16;var q00=Math.imul(x0,y0)>>>0,q01=Math.imul(x0,y1)>>>0,q10=Math.imul(x1,y0)>>>0;var mid2=(q00>>>16)+(q01&65535)+(q10&65535);var oLo=((((mid2&65535)<<16)|(q00&65535))>>>0)+(rLo>>>0);var oHi=((mid2>>>16)+(q01>>>16)+(q10>>>16)+(Math.imul(x1,y1)>>>0)+Math.imul(lLo,tHi)+Math.imul(lHi,tLo)+(rHi>>>0)+(oLo>0xffffffff?1:0))>>>0;__mwLcgLo=oLo>>>0;__mwLcgHi=oHi;}' +
  'function __mwBiomeFiddledDist(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,p){var sLo,sHi;if(a1===__mwSeedBig){sLo=__mwSeedLo;sHi=__mwSeedHi;}else{sLo=Number(BigInt.asUintN(32,a1))>>>0;sHi=Number(BigInt.asUintN(32,a1>>32n))>>>0;__mwSeedBig=a1;__mwSeedLo=sLo;__mwSeedHi=sHi;}var xLo=a2>>>0,xHi=(a2|0)<0?0xffffffff:0,yLo=a3>>>0,yHi=(a3|0)<0?0xffffffff:0,zLo=a4>>>0,zHi=(a4|0)<0?0xffffffff:0;__mwLcgNext(sLo,sHi,xLo,xHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,yLo,yHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,zLo,zHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,xLo,xHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,yLo,yHi);__mwLcgNext(__mwLcgLo,__mwLcgHi,zLo,zHi);var fx=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;__mwLcgNext(__mwLcgLo,__mwLcgHi,sLo,sHi);var fy=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;__mwLcgNext(__mwLcgLo,__mwLcgHi,sLo,sHi);var fz=(((__mwLcgLo>>>24|(__mwLcgHi&3)<<8)&1023)/1024.0-0.5)*0.9;var ox=a6+fx,oy=a8+fy,oz=a10+fz;return oz*oz+oy*oy+ox*ox;}' +
  'function __mwLookupMathIntrinsic(kp,kl,M,slots){var cn="";for(var i=0;i<kl;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);if(cn==="java/lang/StrictMath"||cn==="java/lang/Math"){var mn=aT(M|0),md=aT(8+M|0);if(slots===8&&mn==="floorOrCeil"&&md==="(DDDD)D")return function(a0,a1,a2,a3,a4,a5,a6,a7,p){return a7<0?+Math.floor(a1):+Math.ceil(a1);};if(slots===2&&md==="(D)D"){switch(mn){case "floor":return function(a0,a1,p){return +Math.floor(a1);};case "ceil":return function(a0,a1,p){return +Math.ceil(a1);};case "sqrt":return function(a0,a1,p){return +Math.sqrt(a1);};case "cbrt":return function(a0,a1,p){return +Math.cbrt(a1);};case "sin":return function(a0,a1,p){return +Math.sin(a1);};case "cos":return function(a0,a1,p){return +Math.cos(a1);};case "tan":return function(a0,a1,p){return +Math.tan(a1);};case "asin":return function(a0,a1,p){return +Math.asin(a1);};case "acos":return function(a0,a1,p){return +Math.acos(a1);};case "atan":return function(a0,a1,p){return +Math.atan(a1);};case "exp":return function(a0,a1,p){return +Math.exp(a1);};case "log":return function(a0,a1,p){return +Math.log(a1);};case "log10":return function(a0,a1,p){return +Math.log10(a1);};case "sinh":return function(a0,a1,p){return +Math.sinh(a1);};case "cosh":return function(a0,a1,p){return +Math.cosh(a1);};case "tanh":return function(a0,a1,p){return +Math.tanh(a1);};case "expm1":return function(a0,a1,p){return +Math.expm1(a1);};case "log1p":return function(a0,a1,p){return +Math.log1p(a1);};case "abs":return function(a0,a1,p){return +Math.abs(a1);};}}if(slots===4&&md==="(DD)D"){switch(mn){case "pow":return function(a0,a1,a2,a3,p){return +Math.pow(a1,a3);};case "hypot":return function(a0,a1,a2,a3,p){return +Math.hypot(a1,a3);};case "atan2":return function(a0,a1,a2,a3,p){return +Math.atan2(a1,a3);};}}}else if(cn==="net/minecraft/util/Mth"){var mn2=aT(M|0),md2=aT(8+M|0);if(slots===2&&md2==="(D)I"){if(mn2==="floor")return function(a0,a1,p){var f=Math.floor(a1);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="ceil")return function(a0,a1,p){var f=Math.ceil(a1);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};}if(slots===1){if(mn2==="floor"&&md2==="(F)I")return function(a0,p){var f=Math.floor(a0);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="ceil"&&md2==="(F)I")return function(a0,p){var f=Math.ceil(a0);return f<=-2147483648?-2147483648:(f>=2147483647?2147483647:(f|0));};if(mn2==="sqrt"&&md2==="(F)F")return function(a0,p){return Math.fround(Math.sqrt(a0));};}if(slots===3){if(mn2==="clamp"&&md2==="(III)I")return function(a0,a1,a2,p){return (a0<a1?a1:(a0>a2?a2:a0))|0;};if(mn2==="clamp"&&md2==="(FFF)F")return function(a0,a1,a2,p){return Math.fround(a0<a1?a1:(a0>a2?a2:a0));};if(mn2==="lerp"&&md2==="(FFF)F")return function(a0,a1,a2,p){return Math.fround(a1+Math.fround(a0*Math.fround(a2-a1)));};}if(slots===6){if(mn2==="clamp"&&md2==="(DDD)D")return function(a0,a1,a2,a3,a4,a5,p){return +(a1<a3?a3:(a1>a5?a5:a1));};if(mn2==="lerp"&&md2==="(DDD)D")return function(a0,a1,a2,a3,a4,a5,p){return +(a3+a1*(a5-a3));};}}else if(cn==="java/lang/FdLibm$Sqrt"&&slots===2&&aT(M|0)==="compute"&&aT(8+M|0)==="(D)D"){return function(a0,a1,p){return +Math.sqrt(a1);};}else if(cn==="java/lang/FdLibm$Cbrt"&&slots===2&&aT(M|0)==="compute"&&aT(8+M|0)==="(D)D"){return function(a0,a1,p){return +Math.cbrt(a1);};}else if(cn==="java/lang/FdLibm$Pow"&&slots===4&&aT(M|0)==="compute"&&aT(8+M|0)==="(DD)D"){return function(a0,a1,a2,a3,p){return +Math.pow(a1,a3);};}else if(cn==="java/lang/FdLibm$Hypot"&&slots===4&&aT(M|0)==="compute"&&aT(8+M|0)==="(DD)D"){return function(a0,a1,a2,a3,p){return +Math.hypot(a1,a3);};}return null;}function __mwMakeServerTagWrapper(fn){var w=function(){var q=Q;if(q!==null&&q!==T.__mwRenderThread&&T.__mwServerThread!==q){T.__mwServerTid=q.i3|0;T.__mwServerThread=q;}return fn.apply(this,arguments);};w.__mwJit=1;return w;}function __mwMakePreemptWrapper(M,fn,mask){var _c=0;var w=function(){var q=Q,rt=T.__mwRenderThread,st=T.__mwServerThread;if(q!==null&&q!==rt&&q!==st){if(q.__mwJustYielded===M){q.__mwJustYielded=0;}else if(mask===0||((++_c&mask)===0)){var n=arguments.length;if(n>0&&arguments[n-1]===null){var _now=+Date.now();var _wantS=(st!==undefined&&st!==null&&(st.i27&255)===0);var _wantR=(rt!==undefined&&rt!==null&&T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(rt.i27&255)===0&&(_now-+T.__mwRenderDueAt<200));var _lim=T.__mwWorldLoading===1?25:(T.__mwInWorld===1?6:10);if(_wantS||_wantR||(_now-+T.d7>=_lim)){q.__mwJustYielded=M;self.__mwPreemptYields=(self.__mwPreemptYields||0)+1;var args=new Array(n-1);for(var i=0;i<n-1;i++)args[i]=arguments[i];aZ({p:null,f:(M|1),pc:0,a:args,o:0,__mwFresh:1});throw "CheerpJContinue";}}}}return fn.apply(this,arguments);};w.__mwJit=1;return w;}function __mwMaybeWrapBgPreempt(K,M,fn){var kl=HEAP32[4+K>>2]|0,kp=HEAP32[8+K>>2]|0,c0=HEAP8[kp]&255;if(kl<19||kl>110||(c0!==99&&c0!==105&&c0!==106&&c0!==110&&c0!==111))return fn;var cn="";for(var i=0;i<kl;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);var mn=aT(M|0);if(cn==="net/minecraft/network/Connection"&&mn==="channelRead0"&&aT(8+M|0)==="(Lio/netty/channel/ChannelHandlerContext;Lnet/minecraft/network/protocol/Packet;)V"){var fm=__mwGetFieldMap(K),fRecv=fm.receivedPackets;var wc=function(){var _prevT=self.__mwRDTThread;self.__mwRDTThread=Q;self.__mwRDTDepth=(self.__mwRDTDepth||0)+1;try{return fn.apply(this,arguments);}catch(_e){if(_e===self.__mwRDT){if(fRecv&&arguments[0])arguments[0][fRecv]=(arguments[0][fRecv]+1)|0;return null;}throw _e;}finally{self.__mwRDTDepth--;self.__mwRDTThread=_prevT;}};wc.__mwJit=1;return wc;}if(__mwHostLE&&kl===27&&cn==="org/lwjgl/system/MemoryUtil"){var mmd=aT(8+M|0),_mc=0;if(mmd==="(J)I"&&mn==="memGetInt"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgi=function(a0,a1,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&3)===0&&(s.byteOffset&3)===0)return (s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2]|0;return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).getInt32(off,true)|0;}}return fn(a0,a1,p);};wgi.__mwJit=1;return wgi;}if(mmd==="(J)F"&&mn==="memGetFloat"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgf=function(a0,a1,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&3)===0&&(s.byteOffset&3)===0)return +(s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2];return +(s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).getFloat32(off,true);}}return fn(a0,a1,p);};wgf.__mwJit=1;return wgf;}if(mmd==="(J)S"&&mn==="memGetShort"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgs=function(a0,a1,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+2<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&1)===0&&(s.byteOffset&1)===0)return (s.__mwI16||(s.__mwI16=new Int16Array(s.buffer,s.byteOffset,s.byteLength>>1)))[off>>>1]|0;return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).getInt16(off,true)|0;}}return fn(a0,a1,p);};wgs.__mwJit=1;return wgs;}if(mmd==="(J)B"&&mn==="memGetByte"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgb=function(a0,a1,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off<s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;return s[off]|0;}}return fn(a0,a1,p);};wgb.__mwJit=1;return wgb;}if(mmd==="(J)J"&&(mn==="memGetLong"||mn==="memGetCLong"||mn==="memGetAddress")){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wgl=function(a0,a1,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+8<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&7)===0&&(s.byteOffset&7)===0)return (s.__mwI64||(s.__mwI64=new BigInt64Array(s.buffer,s.byteOffset,s.byteLength>>3)))[off>>>3];return (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).getBigInt64(off,true);}}return fn(a0,a1,p);};wgl.__mwJit=1;return wgl;}if(mmd==="(JI)V"&&mn==="memPutInt"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpi=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&3)===0&&(s.byteOffset&3)===0)(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2]=a2;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setInt32(off,a2,true);return null;}}return fn(a0,a1,a2,p);};wpi.__mwJit=1;return wpi;}if(mmd==="(JF)V"&&mn==="memPutFloat"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpf=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&3)===0&&(s.byteOffset&3)===0)(s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2]=a2;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setFloat32(off,a2,true);return null;}}return fn(a0,a1,a2,p);};wpf.__mwJit=1;return wpf;}if(mmd==="(JS)V"&&mn==="memPutShort"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wps=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+2<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&1)===0&&(s.byteOffset&1)===0)(s.__mwI16||(s.__mwI16=new Int16Array(s.buffer,s.byteOffset,s.byteLength>>1)))[off>>>1]=a2;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setInt16(off,a2,true);return null;}}return fn(a0,a1,a2,p);};wps.__mwJit=1;return wps;}if(mmd==="(JB)V"&&mn==="memPutByte"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpb=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off<s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;s[off]=a2;return null;}}return fn(a0,a1,a2,p);};wpb.__mwJit=1;return wpb;}if(mmd==="(JJ)V"&&(mn==="memPutLong"||mn==="memPutCLong"||mn==="memPutAddress")){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpl=function(a0,a1,a2,a3,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&typeof a3==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+8<=s.byteLength){if((++_mc&255)===1)self.__mwMemFast=(self.__mwMemFast||0)+1;if((off&7)===0&&(s.byteOffset&7)===0)(s.__mwI64||(s.__mwI64=new BigInt64Array(s.buffer,s.byteOffset,s.byteLength>>3)))[off>>>3]=a3;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setBigInt64(off,a3,true);return null;}}return fn(a0,a1,a2,a3,p);};wpl.__mwJit=1;return wpl;}}if(__mwHostLE&&cn==="net/minecraft/world/level/chunk/DataLayer"){var dlmd=aT(8+M|0),dlf=__mwGetFieldMap(K);if(dlf.data&&dlf.defaultValue){var fDlD=dlf.data,fDlDef=dlf.defaultValue,_dc=0;if(mn==="get"&&dlmd==="(III)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdl=function(a0,a1,a2,a3,p){if((++_dc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;var d=a0[fDlD];if(d===null||d===undefined)return a0[fDlDef]|0;var idx=((a2<<8)|(a3<<4)|a1)|0,bi=idx>>1;if(bi>=0&&bi<d.length)return (((idx&1)===0?d[bi]:(d[bi]>>4))&15)|0;return fn(a0,a1,a2,a3,p);};wdl.__mwJit=1;return wdl;}if(mn==="set"&&dlmd==="(IIII)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wdls=function(a0,a1,a2,a3,a4,p){var d=a0[fDlD];if(d!==null&&d!==undefined){var idx=((a2<<8)|(a3<<4)|a1)|0,bi=idx>>1;if(bi>=0&&bi<d.length){if((++_dc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;if((idx&1)===0)d[bi]=(d[bi]&0xf0)|(a4&15);else d[bi]=(d[bi]&0x0f)|((a4&15)<<4);return null;}}return fn(a0,a1,a2,a3,a4,p);};wdls.__mwJit=1;return wdls;}}}if(__mwHostLE&&cn==="net/minecraft/world/level/chunk/PalettedContainer"&&mn==="get"){var pcmd=aT(8+M|0),pcf=__mwGetFieldMap(K);if(pcf.data&&pcf.strategy){var fPcD=pcf.data,fPcS=pcf.strategy,_pcc=0;if(pcmd==="(III)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpc3=function(a0,a1,a2,a3,p){var strat=a0[fPcS];if(strat!==null&&strat!==undefined){var sc=strat.vt?(strat.vt.C|0):0;if(sc!==0){var fbpa=__mwPCStrats.get(sc);if(fbpa===undefined){var stf=__mwGetFieldMap(sc);fbpa=stf.bitsPerAxis||"";__mwPCStrats.set(sc,fbpa);}if(fbpa!==""){var bpa=strat[fbpa]|0,idx=(((a2<<bpa)|a3)<<bpa)|a1;var res=__mwResolvePCData(a0[fPcD],idx);if(res!==undefined){if((++_pcc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;return res;}}}}return fn(a0,a1,a2,a3,p);};wpc3.__mwJit=1;return wpc3;}if(pcmd==="(I)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpc1=function(a0,a1,p){var res=__mwResolvePCData(a0[fPcD],a1|0);if(res!==undefined){if((++_pcc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;return res;}return fn(a0,a1,p);};wpc1.__mwJit=1;return wpc1;}}}if(kl===52&&cn==="net/minecraft/world/level/levelgen/synth/PerlinNoise"){var pnmd=aT(8+M|0),pnf=__mwGetFieldMap(K);if(pnf.perms&&pnf.offsetX&&pnf.offsetY&&pnf.offsetZ){var fPm=pnf.perms,fOx=pnf.offsetX,fOy=pnf.offsetY,fOz=pnf.offsetZ,_nc=0;if(mn==="sampleAndLerp"&&pnmd==="(IIIFFFF)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpsl=function(a0,a1,a2,a3,a4,a5,a6,a7,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;return +__mwPerlinLerp(perms,a1|0,a2|0,a3|0,a4,a5,a6,a7);}return fn(a0,a1,a2,a3,a4,a5,a6,a7,p);};wpsl.__mwJit=1;return wpsl;}if(mn==="get"&&pnmd==="(DDD)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpg=function(a0,a1,a2,a3,a4,a5,a6,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var wx=(a2>=-16777216&&a2<16777216)?a2:(a2-Math.floor(a2/33554432+0.5)*33554432);var wy=(a4>=-16777216&&a4<16777216)?a4:(a4-Math.floor(a4/33554432+0.5)*33554432);var wz=(a6>=-16777216&&a6<16777216)?a6:(a6-Math.floor(a6/33554432+0.5)*33554432);var sx=wx+a0[fOx],sy=wy+a0[fOy],sz=wz+a0[fOz];var ix=Math.floor(sx)|0,iy=Math.floor(sy)|0,iz=Math.floor(sz)|0;var _fr=Math.fround,dx=_fr(sx-ix),dy=_fr(sy-iy),dz=_fr(sz-iz);return +__mwPerlinLerp(perms,ix,iy,iz,dx,dy,dz,dy);}return fn(a0,a1,a2,a3,a4,a5,a6,p);};wpg.__mwJit=1;return wpg;}if(mn==="addToVolume"&&pnmd==="(Lnet/minecraft/world/level/levelgen/densityfunction/DensityBuffer;Lnet/minecraft/world/level/levelgen/densityfunction/DensityVolume;DDF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wpatv=function(a0,a1,a2,a3,a4,a5,a6,a7,p){var perms=a0[fPm];if(perms!==null&&perms!==undefined&&a1!==null&&a1!==undefined&&a2!==null&&a2!==undefined){if(__mwDBufF===null){var dbc=a1.vt?(a1.vt.C|0):0;if(dbc!==0){var dbf=__mwGetFieldMap(dbc);if(dbf.values)__mwDBufF=dbf.values;}}if(__mwDVolF===null){var dvc=a2.vt?(a2.vt.C|0):0;if(dvc!==0){var dvf=__mwGetFieldMap(dvc);if(dvf.sizeX&&dvf.sizeY&&dvf.sizeZ&&dvf.minBlockX&&dvf.minBlockY&&dvf.minBlockZ&&dvf.stepBlockX&&dvf.stepBlockY&&dvf.stepBlockZ)__mwDVolF=dvf;}}var vals=__mwDBufF?a1[__mwDBufF]:null,vf=__mwDVolF;if(vals&&vf){var sX=a2[vf.sizeX]|0,sY=a2[vf.sizeY]|0,sZ=a2[vf.sizeZ]|0;if(sX>=0&&sY>=0&&sZ>=0&&Math.imul(Math.imul(sX,sY),sZ)<=vals.length){if((++_nc&255)===1)self.__mwNoiseFast=(self.__mwNoiseFast||0)+1;var _fr=Math.fround,mbX=a2[vf.minBlockX]|0,mbY=a2[vf.minBlockY]|0,mbZ=a2[vf.minBlockZ]|0,stX=a2[vf.stepBlockX]|0,stY=a2[vf.stepBlockY]|0,stZ=a2[vf.stepBlockZ]|0,ox=a0[fOx],oy=a0[fOy],oz=a0[fOz],xzS=a4,yS=a6,amp=_fr(a7),out=0;var dxz0=0,dxz1=0,dxz2=0,dxz3=0,dxz4=0,dxz5=0,dxz6=0,dxz7=0,gy0=0,gy1=0,gy2=0,gy3=0,gy4=0,gy5=0,gy6=0,gy7=0;for(var xi=0;xi<sX;xi++){var bx=(mbX+Math.imul(xi,stX))*xzS;var wx=(bx>=-16777216&&bx<16777216)?bx:(bx-Math.floor(bx/33554432+0.5)*33554432);var sx=wx+ox,ix=Math.floor(sx)|0,dx=_fr(sx-ix),fx=_fr(_fr(_fr(dx*dx)*dx)*_fr(_fr(dx*_fr(_fr(dx*6)-15))+10)),dxm1=_fr(dx-1);var c0=perms[ix&255]&255,c1=perms[(ix+1)&255]&255;for(var zi=0;zi<sZ;zi++){var bz=(mbZ+Math.imul(zi,stZ))*xzS;var wz=(bz>=-16777216&&bz<16777216)?bz:(bz-Math.floor(bz/33554432+0.5)*33554432);var sz=wz+oz,iz=Math.floor(sz)|0,dz=_fr(sz-iz),fz=_fr(_fr(_fr(dz*dz)*dz)*_fr(_fr(dz*_fr(_fr(dz*6)-15))+10)),dzm1=_fr(dz-1),prevIy=-2147483648;for(var yi=0;yi<sY;yi++){var by=(mbY+Math.imul(yi,stY))*yS;var wy=(by>=-16777216&&by<16777216)?by:(by-Math.floor(by/33554432+0.5)*33554432);var sy=wy+oy,iy=Math.floor(sy)|0,dy=_fr(sy-iy),fy=_fr(_fr(_fr(dy*dy)*dy)*_fr(_fr(dy*_fr(_fr(dy*6)-15))+10));if(iy!==prevIy){var c00=perms[(c0+iy)&255]&255,c01=perms[(c0+iy+1)&255]&255,c10=perms[(c1+iy)&255]&255,c11=perms[(c1+iy+1)&255]&255;var p0=perms[(c00+iz)&255]&15,p1=perms[(c10+iz)&255]&15,p2=perms[(c01+iz)&255]&15,p3=perms[(c11+iz)&255]&15,p4=perms[(c00+iz+1)&255]&15,p5=perms[(c10+iz+1)&255]&15,p6=perms[(c01+iz+1)&255]&15,p7=perms[(c11+iz+1)&255]&15;dxz0=_fr(_fr(__mwGX[p0]*dx)+_fr(__mwGZ[p0]*dz));gy0=__mwGY[p0];dxz1=_fr(_fr(__mwGX[p1]*dxm1)+_fr(__mwGZ[p1]*dz));gy1=__mwGY[p1];dxz2=_fr(_fr(__mwGX[p2]*dx)+_fr(__mwGZ[p2]*dz));gy2=__mwGY[p2];dxz3=_fr(_fr(__mwGX[p3]*dxm1)+_fr(__mwGZ[p3]*dz));gy3=__mwGY[p3];dxz4=_fr(_fr(__mwGX[p4]*dx)+_fr(__mwGZ[p4]*dzm1));gy4=__mwGY[p4];dxz5=_fr(_fr(__mwGX[p5]*dxm1)+_fr(__mwGZ[p5]*dzm1));gy5=__mwGY[p5];dxz6=_fr(_fr(__mwGX[p6]*dx)+_fr(__mwGZ[p6]*dzm1));gy6=__mwGY[p6];dxz7=_fr(_fr(__mwGX[p7]*dxm1)+_fr(__mwGZ[p7]*dzm1));gy7=__mwGY[p7];prevIy=iy;}var dym1=_fr(dy-1);var n000=_fr(dxz0+_fr(gy0*dy)),n100=_fr(dxz1+_fr(gy1*dy)),n010=_fr(dxz2+_fr(gy2*dym1)),n110=_fr(dxz3+_fr(gy3*dym1));var n001=_fr(dxz4+_fr(gy4*dy)),n101=_fr(dxz5+_fr(gy5*dy)),n011=_fr(dxz6+_fr(gy6*dym1)),n111=_fr(dxz7+_fr(gy7*dym1));var x00=_fr(n000+_fr(fx*_fr(n100-n000))),x10=_fr(n010+_fr(fx*_fr(n110-n010))),y0=_fr(x00+_fr(fy*_fr(x10-x00)));var x01=_fr(n001+_fr(fx*_fr(n101-n001))),x11=_fr(n011+_fr(fx*_fr(n111-n011))),y1=_fr(x01+_fr(fy*_fr(x11-x01)));var nv=_fr(y0+_fr(fz*_fr(y1-y0)));vals[out]=_fr(vals[out]+_fr(amp*nv));out++;}}}return null;}}}return fn(a0,a1,a2,a3,a4,a5,a6,a7,p);};return __mwMakePreemptWrapper(M|0,wpatv,0);}}}if(__mwHostLE&&cn==="net/minecraft/util/SimpleBitStorage"){var md=aT(8+M|0),sbf=__mwGetFieldMap(K);if(sbf.data&&sbf.bits&&sbf.mask&&sbf.size&&sbf.valuesPerLong){if(mn==="get"&&md==="(I)I"){var fD=sbf.data,fB=sbf.bits,fM=sbf.mask,fS=sbf.size,fV=sbf.valuesPerLong;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wg=function(a0,a1,p){var sz=a0[fS]|0;if(a1>=0&&a1<sz){var b=a0[fB]|0,vpl=a0[fV]|0,da=a0[fD];if(b>0&&b<=32&&vpl>0&&(da instanceof BigInt64Array)){var m32=a0.__mwMask32;if(m32===undefined){m32=Number(BigInt.asUintN(32,a0[fM]))|0;a0.__mwMask32=m32;}var u32=da.__mwU32||(da.__mwU32=new Uint32Array(da.buffer,da.byteOffset,da.length<<1));var ci=(a1/vpl)|0,bi=(a1-ci*vpl)*b,wIdx=ci<<1;if(bi+b<=32)return ((u32[wIdx]>>>bi)&m32)|0;if(bi>=32)return ((u32[wIdx+1]>>>(bi-32))&m32)|0;return (((u32[wIdx]>>>bi)|(u32[wIdx+1]<<(32-bi)))&m32)|0;}}return fn(a0,a1,p);};wg.__mwJit=1;return wg;}if(mn==="getAndSet"&&md==="(II)I")return __mwMakeBitWriteWrapper(fn,sbf.data,sbf.bits,sbf.mask,sbf.size,sbf.valuesPerLong,true);if(mn==="set"&&md==="(II)V")return __mwMakeBitWriteWrapper(fn,sbf.data,sbf.bits,sbf.mask,sbf.size,sbf.valuesPerLong,false);}}if(__mwHostLE&&c0===105&&mn==="get"&&(cn==="it/unimi/dsi/fastutil/longs/Long2FloatLinkedOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2FloatOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2ObjectOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2ObjectLinkedOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2IntOpenHashMap"||cn==="it/unimi/dsi/fastutil/longs/Long2IntLinkedOpenHashMap")){var md2=aT(8+M|0),mode2=md2==="(J)F"?0:(md2==="(J)Ljava/lang/Object;"?1:(md2==="(J)I"?2:-1));if(mode2>=0){var fmf=__mwGetFieldMap(K);if(fmf.key&&fmf.value&&fmf.mask&&fmf.n&&fmf.containsNullKey&&fmf.defRetValue)return __mwMakeLongColGetWrapper(mode2,fn,fmf.key,fmf.value,fmf.mask,fmf.n,fmf.containsNullKey,fmf.defRetValue);}}if(__mwHostLE&&c0===105&&mn==="contains"&&(cn==="it/unimi/dsi/fastutil/longs/LongOpenHashSet"||cn==="it/unimi/dsi/fastutil/longs/LongLinkedOpenHashSet")&&aT(8+M|0)==="(J)Z"){var fms=__mwGetFieldMap(K);if(fms.key&&fms.mask&&fms.containsNull)return __mwMakeLongColGetWrapper(3,fn,fms.key,"",fms.mask,"",fms.containsNull,"");}if(kl===49&&cn==="net/minecraft/client/multiplayer/ClientChunkCache"&&mn==="getChunk"){var mdc=aT(8+M|0);if(mdc==="(IILnet/minecraft/world/level/chunk/status/ChunkStatus;Z)Lnet/minecraft/world/level/chunk/LevelChunk;"||mdc==="(IILnet/minecraft/world/level/chunk/status/ChunkStatus;Z)Lnet/minecraft/world/level/chunk/ChunkAccess;"){var ccf=__mwGetFieldMap(K);if(ccf.storage&&ccf.emptyChunk){var fSt=ccf.storage,fEm=ccf.emptyChunk,fRad=null,fVr=null,fCx=null,fCz=null,fCh=null,fArr=null,fPos=null,fPx=null,fPz=null;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wccc=function(a0,a1,a2,a3,a4,p){var st=a0[fSt];if(st===null||st===undefined)return fn(a0,a1,a2,a3,a4,p);if(fRad===null){var _stc=st.vt?(st.vt.C|0):0;if(_stc===0)return fn(a0,a1,a2,a3,a4,p);var stf=__mwGetFieldMap(_stc);if(!stf.chunks||!stf.chunkRadius||!stf.viewRange||!stf.viewCenterX||!stf.viewCenterZ)return fn(a0,a1,a2,a3,a4,p);fCh=stf.chunks;fRad=stf.chunkRadius;fVr=stf.viewRange;fCx=stf.viewCenterX;fCz=stf.viewCenterZ;}var x=a1|0,z=a2|0,dx=(x-(st[fCx]|0))|0,dz=(z-(st[fCz]|0))|0;if(dx<0)dx=(-dx)|0;if(dz<0)dz=(-dz)|0;var rad=st[fRad]|0;if(dx<=rad&&dz<=rad){var vr=st[fVr]|0,ca=st[fCh];if(vr>0&&ca!==null&&ca!==undefined){if(fArr===null){var _cac=ca.vt?(ca.vt.C|0):0;if(_cac===0)return fn(a0,a1,a2,a3,a4,p);var caf=__mwGetFieldMap(_cac);if(!caf.array)return fn(a0,a1,a2,a3,a4,p);fArr=caf.array;}var arr=ca[fArr];var mz=(z%vr)|0;if(mz<0)mz=(mz+vr)|0;var mx=(x%vr)|0;if(mx<0)mx=(mx+vr)|0;var idx=(Math.imul(mz,vr)+mx)|0;if(arr!==null&&arr!==undefined&&idx>=0&&idx<arr.length){var ch=arr[idx];if(ch===null||ch===undefined)return (a4|0)!==0?a0[fEm]:null;if(fPos===null){var _chc=ch.vt?(ch.vt.C|0):0;if(_chc===0)return fn(a0,a1,a2,a3,a4,p);var chf=__mwGetFieldMap(_chc);if(!chf.chunkPos)return fn(a0,a1,a2,a3,a4,p);fPos=chf.chunkPos;}var pos=ch[fPos];if(pos!==null&&pos!==undefined){if(fPx===null){var _pc=pos.vt?(pos.vt.C|0):0;if(_pc===0)return fn(a0,a1,a2,a3,a4,p);var pf=__mwGetFieldMap(_pc);if(!pf.x||!pf.z)return fn(a0,a1,a2,a3,a4,p);fPx=pf.x;fPz=pf.z;}if((pos[fPx]|0)===x&&(pos[fPz]|0)===z)return ch;return (a4|0)!==0?a0[fEm]:null;}}}return fn(a0,a1,a2,a3,a4,p);}return (a4|0)!==0?a0[fEm]:null;};wccc.__mwJit=1;return wccc;}}}if(kl===42&&c0===106&&cn==="java/lang/invoke/VarHandleReferences$Array"&&(mn==="getVolatile"||mn==="get"||mn==="getOpaque"||mn==="getAcquire")&&aT(8+M|0)==="(Ljava/lang/invoke/VarHandle;Ljava/lang/Object;I)Ljava/lang/Object;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wvh=function(a0,a1,a2,p){var idx=a2|0;if(a0!==null&&a1!==null&&Array.isArray(a1)&&(a1.E|0)!==0&&a0.__mwArrE===(a1.E|0)&&idx>=0&&idx<a1.length)return a1[idx];var r=fn(a0,a1,a2,p);if(a0!==null&&a1!==null&&Array.isArray(a1)&&(a1.E|0)!==0&&a0.__mwArrE===undefined)a0.__mwArrE=a1.E|0;return r;};wvh.__mwJit=1;return wvh;}if((cn==="net/minecraft/server/MinecraftServer"&&(mn==="runServer"||mn==="loadLevel"||mn==="prepareLevels"||mn==="tickServer"||mn==="waitUntilNextTick"||mn==="pollTask"))||(cn==="net/minecraft/client/server/IntegratedServer"&&(mn==="initServer"||mn==="tickServer"))||(cn==="net/minecraft/server/level/ServerLevel"&&mn==="tick")){return __mwMakeServerTagWrapper(fn);}if((cn==="net/minecraft/server/level/ChunkGenerationTask"&&mn==="runUntilWait")||(cn==="net/minecraft/world/level/levelgen/NoiseBasedChunkGenerator"&&(mn==="doFill"||mn==="buildTerrain"))||(cn==="net/minecraft/world/level/levelgen/material/MaterialSystem"&&mn==="buildSurface")||(cn==="net/minecraft/world/level/levelgen/synth/SmearedPerlinNoise"&&mn==="addToVolume")||((cn==="net/minecraft/world/level/lighting/LayerLightEngine"||cn==="net/minecraft/world/level/lighting/LightEngine")&&mn==="runLightUpdates")||(cn==="net/minecraft/client/renderer/chunk/SectionCompiler"&&mn==="compile")||(cn==="net/minecraft/client/renderer/SectionOcclusionGraph"&&(mn==="runUpdates"||mn==="initializeQueueForFullUpdate"))||(cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher"&&mn==="runTask")||((cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher$RenderSection$CompileTask"||cn==="net/minecraft/client/renderer/chunk/SectionRenderDispatcher$RenderSection$ResortTransparencyTask")&&mn==="doTask")){return __mwMakePreemptWrapper(M|0,fn,0);}if(cn==="net/minecraft/world/level/levelgen/placement/FeaturePlacer"&&mn==="place"){return __mwMakePreemptWrapper(M|0,fn,3);}if(cn==="net/minecraft/client/renderer/block/ModelBlockRenderer"&&mn==="tesselateBlock"){return __mwMakePreemptWrapper(M|0,fn,255);}if(kl===44&&c0===110&&cn==="net/minecraft/world/level/biome/BiomeManager"){if(mn==="getFiddledDistance"&&aT(8+M|0)==="(JIIIDDD)D"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;__mwBiomeFiddledDist.__mwJit=1;return __mwBiomeFiddledDist;}if(mn==="getBiome")return __mwMakePreemptWrapper(M|0,fn,63);}if(__mwHostLE&&kl===39&&c0===99&&cn==="com/mojang/blaze3d/vertex/BufferBuilder"){if(__mwBBCls===0){__mwBBCls=K|0;var bbf=__mwGetFieldMap(K);if(bbf.building&&bbf.elementsToFill&&bbf.blockFormat&&bbf.entityFormat&&bbf.vertexSize&&bbf.vertices&&bbf.primitiveTopology&&bbf.buffer&&bbf.vertexPointer)__mwBBF={b:bbf.building,ef:bbf.elementsToFill,bk:bbf.blockFormat,en:bbf.entityFormat,vs:bbf.vertexSize,vc:bbf.vertices,tp:bbf.primitiveTopology,buf:bbf.buffer,vp:bbf.vertexPointer};}var bmd=aT(8+M|0);if(mn==="putVec3f"&&bmd==="(JFFF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wbv=function(a0,a1,a2,a3,a4,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+12<=s.byteLength){if((off&3)===0&&(s.byteOffset&3)===0){var f32=s.__mwF32||(s.__mwF32=new Float32Array(s.buffer,s.byteOffset,s.byteLength>>2)),i=off>>>2;f32[i]=a2;f32[i+1]=a3;f32[i+2]=a4;}else{var dv=s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength));dv.setFloat32(off,a2,true);dv.setFloat32(off+4,a3,true);dv.setFloat32(off+8,a4,true);}return null;}}return fn(a0,a1,a2,a3,a4,p);};wbv.__mwJit=1;return wbv;}if(mn==="putRgba"&&bmd==="(JI)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wbr=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){var abgr=(a2&-16711936)|((a2&16711680)>>>16)|((a2&255)<<16);if((off&3)===0&&(s.byteOffset&3)===0)(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2]=abgr;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setInt32(off,abgr,true);return null;}}return fn(a0,a1,a2,p);};wbr.__mwJit=1;return wbr;}if(mn==="putPackedUv"&&bmd==="(JI)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wbu=function(a0,a1,a2,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+4<=s.byteLength){if((off&3)===0&&(s.byteOffset&3)===0)(s.__mwI32||(s.__mwI32=new Int32Array(s.buffer,s.byteOffset,s.byteLength>>2)))[off>>>2]=a2|0;else (s.__mwDV||(s.__mwDV=new DataView(s.buffer,s.byteOffset,s.byteLength))).setInt32(off,a2|0,true);return null;}}return fn(a0,a1,a2,p);};wbu.__mwJit=1;return wbu;}if(mn==="putNormals"&&bmd==="(JFFF)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wbn=function(a0,a1,a2,a3,a4,p){var sl=self.__mwSlabs;if(typeof a1==="bigint"&&sl!==undefined){var s=sl[Number(a1>>30n)-1],off=Number(a1&0x3fffffffn);if(s!==undefined&&s!==null&&off>=0&&off+3<=s.byteLength){var x=a2<-1?-1:(a2>1?1:a2),y=a3<-1?-1:(a3>1?1:a3),z=a4<-1?-1:(a4>1?1:a4);s[off]=Math.trunc(Math.fround(x*127))&255;s[off+1]=Math.trunc(Math.fround(y*127))&255;s[off+2]=Math.trunc(Math.fround(z*127))&255;return null;}}return fn(a0,a1,a2,a3,a4,p);};wbn.__mwJit=1;return wbn;}if(mn==="addVertex"&&bmd==="(FFFIFFIIFFF)V"&&__mwBBF!==null){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _avc=0;var wav=function(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,p){var kind=a0!==null?__mwTryBBAlloc(a0,1,false):0;if(kind!==0){if((++_avc&255)===1)self.__mwChunkFast=(self.__mwChunkFast||0)+1;var f32=__mwBBF32,i32=__mwBBI32,i=__mwBBI;f32[i]=a1;f32[i+1]=a2;f32[i+2]=a3;i32[i+3]=(a4&-16711936)|((a4&16711680)>>>16)|((a4&255)<<16);f32[i+4]=a5;f32[i+5]=a6;if(kind===1){i32[i+6]=a8|0;}else{i32[i+6]=a7|0;i32[i+7]=a8|0;var nx=a9<-1?-1:(a9>1?1:a9),ny=a10<-1?-1:(a10>1?1:a10),nz=a11<-1?-1:(a11>1?1:a11),s=__mwBBSlab,o32=__mwBBOff+32;s[o32]=Math.trunc(Math.fround(nx*127))&255;s[o32+1]=Math.trunc(Math.fround(ny*127))&255;s[o32+2]=Math.trunc(Math.fround(nz*127))&255;}return null;}return fn(a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,p);};wav.__mwJit=1;return wav;}}if(__mwHostLE&&kl===40&&c0===99&&cn==="com/mojang/blaze3d/vertex/VertexConsumer"&&mn==="putBlockBakedQuad"&&aT(8+M|0)==="(FFFLnet/minecraft/client/resources/model/geometry/BakedQuad;Lcom/mojang/blaze3d/vertex/QuadInstance;)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var _qc=0;var wpbq=function(a0,a1,a2,a3,a4,a5,p){if(a0!==null&&a0.vt&&__mwBBCls!==0&&(a0.vt.C|0)===__mwBBCls&&a4!==null&&a5!==null){var q=a4.__mwQ;if(q===undefined){if(__mwQuadF===null){var qc=a4.vt?(a4.vt.C|0):0;if(qc!==0){var qf=__mwGetFieldMap(qc);if(qf.position0&&qf.position1&&qf.position2&&qf.position3&&qf.packedUV0&&qf.packedUV1&&qf.packedUV2&&qf.packedUV3&&qf.materialInfo)__mwQuadF=qf;}}if(__mwQInstF===null){var qic=a5.vt?(a5.vt.C|0):0;if(qic!==0){var qif=__mwGetFieldMap(qic);if(qif.color0&&qif.color1&&qif.color2&&qif.color3&&qif.lightCoords0&&qif.lightCoords1&&qif.lightCoords2&&qif.lightCoords3)__mwQInstF=qif;}}if(__mwQuadF!==null&&__mwQInstF!==null){var qf0=__mwQuadF,mi=a4[qf0.materialInfo];if(mi!==null&&mi!==undefined&&__mwMatF===null){var mc=mi.vt?(mi.vt.C|0):0;if(mc!==0){var mf=__mwGetFieldMap(mc);if(mf.lightEmission)__mwMatF=mf.lightEmission;}}var p0=a4[qf0.position0],p1=a4[qf0.position1],p2=a4[qf0.position2],p3=a4[qf0.position3];if(p0&&p1&&p2&&p3&&__mwVec3Cls===0&&p0.vt){var vc=p0.vt.C|0;if(vc!==0&&__mwClassName(vc)==="org/joml/Vector3f"){var vf=__mwGetFieldMap(vc);if(vf.x&&vf.y&&vf.z){__mwVec3Cls=vc;__mwVec3F=vf;}}}if(__mwMatF!==null&&__mwVec3Cls!==0&&p0.vt&&p1.vt&&p2.vt&&p3.vt&&(p0.vt.C|0)===__mwVec3Cls&&(p1.vt.C|0)===__mwVec3Cls&&(p2.vt.C|0)===__mwVec3Cls&&(p3.vt.C|0)===__mwVec3Cls){var vf0=__mwVec3F,uv0=a4[qf0.packedUV0],uv1=a4[qf0.packedUV1],uv2=a4[qf0.packedUV2],uv3=a4[qf0.packedUV3];q={x0:p0[vf0.x],y0:p0[vf0.y],z0:p0[vf0.z],u0:Number(BigInt.asIntN(32,uv0>>32n)),v0:Number(BigInt.asIntN(32,uv0)),x1:p1[vf0.x],y1:p1[vf0.y],z1:p1[vf0.z],u1:Number(BigInt.asIntN(32,uv1>>32n)),v1:Number(BigInt.asIntN(32,uv1)),x2:p2[vf0.x],y2:p2[vf0.y],z2:p2[vf0.z],u2:Number(BigInt.asIntN(32,uv2>>32n)),v2:Number(BigInt.asIntN(32,uv2)),x3:p3[vf0.x],y3:p3[vf0.y],z3:p3[vf0.z],u3:Number(BigInt.asIntN(32,uv3>>32n)),v3:Number(BigInt.asIntN(32,uv3)),em:mi[__mwMatF]|0};a4.__mwQ=q;}else if(mi!==null&&mi!==undefined&&p0&&p1&&p2&&p3&&p0.vt){q=false;a4.__mwQ=false;}}}if(q&&__mwTryBBAlloc(a0,4,true)===1){if((++_qc&255)===1)self.__mwQuadFast=(self.__mwQuadFast||0)+1;var f32=__mwBBF32,i32=__mwBBI32,i=__mwBBI,qif0=__mwQInstF,em=q.em;var c0q=a5[qif0.color0]|0,c1q=a5[qif0.color1]|0,c2q=a5[qif0.color2]|0,c3q=a5[qif0.color3]|0;var l0=a5[qif0.lightCoords0]|0,l1=a5[qif0.lightCoords1]|0,l2=a5[qif0.lightCoords2]|0,l3=a5[qif0.lightCoords3]|0;if(em!==0){var b0=(l0>>4)&15,sk0=(l0>>20)&15;if(em>b0)b0=em;if(em>sk0)sk0=em;l0=(b0<<4)|(sk0<<20);var b1=(l1>>4)&15,sk1=(l1>>20)&15;if(em>b1)b1=em;if(em>sk1)sk1=em;l1=(b1<<4)|(sk1<<20);var b2=(l2>>4)&15,sk2=(l2>>20)&15;if(em>b2)b2=em;if(em>sk2)sk2=em;l2=(b2<<4)|(sk2<<20);var b3=(l3>>4)&15,sk3=(l3>>20)&15;if(em>b3)b3=em;if(em>sk3)sk3=em;l3=(b3<<4)|(sk3<<20);}f32[i]=a1+q.x0;f32[i+1]=a2+q.y0;f32[i+2]=a3+q.z0;i32[i+3]=(c0q&-16711936)|((c0q&16711680)>>>16)|((c0q&255)<<16);i32[i+4]=q.u0;i32[i+5]=q.v0;i32[i+6]=l0;f32[i+7]=a1+q.x1;f32[i+8]=a2+q.y1;f32[i+9]=a3+q.z1;i32[i+10]=(c1q&-16711936)|((c1q&16711680)>>>16)|((c1q&255)<<16);i32[i+11]=q.u1;i32[i+12]=q.v1;i32[i+13]=l1;f32[i+14]=a1+q.x2;f32[i+15]=a2+q.y2;f32[i+16]=a3+q.z2;i32[i+17]=(c2q&-16711936)|((c2q&16711680)>>>16)|((c2q&255)<<16);i32[i+18]=q.u2;i32[i+19]=q.v2;i32[i+20]=l2;f32[i+21]=a1+q.x3;f32[i+22]=a2+q.y3;f32[i+23]=a3+q.z3;i32[i+24]=(c3q&-16711936)|((c3q&16711680)>>>16)|((c3q&255)<<16);i32[i+25]=q.u3;i32[i+26]=q.v3;i32[i+27]=l3;return null;}}return fn(a0,a1,a2,a3,a4,a5,p);};wpbq.__mwJit=1;return wpbq;}if(kl===59&&c0===110&&cn==="net/minecraft/client/renderer/block/BlockModelLighter$Cache"){var bmlf=__mwGetFieldMap(K),bmlmd=aT(8+M|0);if(bmlf.enabled){var fEn=bmlf.enabled;if((mn==="enable"||mn==="disable")&&bmlmd==="()V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmld=function(a0,p){if(a0!==null){var g=((a0.__mwGen|0)+1)|0;a0.__mwGen=g===0?1:g;}return fn(a0,p);};wmld.__mwJit=1;return wmld;}if(mn==="getShadeBrightness"&&bmlmd==="(Lnet/minecraft/world/level/block/state/BlockState;Lnet/minecraft/client/renderer/block/BlockAndTintGetter;Lnet/minecraft/core/BlockPos;)F"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmsb=function(a0,a1,a2,a3,p){if(a0!==null&&(a0[fEn]|0)!==0&&a3!==null){var bpf=__mwGetBpF(a3);if(bpf!==null){var x=a3[bpf.x]|0,y=a3[bpf.y]|0,z=a3[bpf.z]|0,h=((Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))>>>0)&255;var gx=a0.__mwSbX;if(gx===undefined){gx=a0.__mwSbX=new Int32Array(256);a0.__mwSbY=new Int32Array(256);a0.__mwSbZ=new Int32Array(256);a0.__mwSbG=new Int32Array(256);a0.__mwSbV=new Float32Array(256);}if(a0.__mwSbLvl!==a2){a0.__mwSbLvl=a2;a0.__mwSbG.fill(0);}var gy=a0.__mwSbY,gz=a0.__mwSbZ,gg=a0.__mwSbG,gv=a0.__mwSbV,gen=(a0.__mwGen|0)||1;if(gg[h]===gen&&gx[h]===x&&gy[h]===y&&gz[h]===z)return +gv[h];var rs=fn(a0,a1,a2,a3,p);if(typeof rs==="number"&&rs===rs&&(a0[fEn]|0)!==0){gx[h]=x;gy[h]=y;gz[h]=z;gv[h]=rs;gg[h]=gen;}return rs;}}return fn(a0,a1,a2,a3,p);};wmsb.__mwJit=1;return wmsb;}if(mn==="lambda$new$2"&&bmlmd==="(Lnet/minecraft/world/level/BlockAndLightGetter;Lnet/minecraft/core/BlockPos;)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wmlc=function(a0,a1,a2,p){if(a0!==null&&a2!==null){var bpf=__mwGetBpF(a2);if(bpf!==null){var x=a2[bpf.x]|0,y=a2[bpf.y]|0,z=a2[bpf.z]|0,h=((Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791))>>>0)&255;var lx=a0.__mwLcX;if(lx===undefined){lx=a0.__mwLcX=new Int32Array(256);a0.__mwLcY=new Int32Array(256);a0.__mwLcZ=new Int32Array(256);a0.__mwLcG=new Int32Array(256);a0.__mwLcV=new Int32Array(256);}if(a0.__mwLcLvl!==a1){a0.__mwLcLvl=a1;a0.__mwLcGen=((a0.__mwLcGen|0)+1)|0;}var gen=(Math.imul((a0.__mwGen|0)||1,131)+(a0.__mwLcGen|0))|1;var ly=a0.__mwLcY,lz=a0.__mwLcZ,lg=a0.__mwLcG,lv=a0.__mwLcV;if(lg[h]===gen&&lx[h]===x&&ly[h]===y&&lz[h]===z)return lv[h]|0;var rc=fn(a0,a1,a2,p);if(typeof rc==="number"){lx[h]=x;ly[h]=y;lz[h]=z;lv[h]=rc|0;lg[h]=gen;return rc|0;}return rc;}}return fn(a0,a1,a2,p);};wmlc.__mwJit=1;return wmlc;}}}if(kl===47&&c0===110&&cn==="net/minecraft/client/renderer/chunk/SectionCopy"&&mn==="getBlockState"&&aT(8+M|0)==="(Lnet/minecraft/core/BlockPos;)Lnet/minecraft/world/level/block/state/BlockState;"){var scf=__mwGetFieldMap(K);if(scf.section){var fScS=scf.section,fScD=scf.debug||null;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wscb=function(a0,a1,p){if(a0!==null&&a1!==null&&(fScD===null||(a0[fScD]|0)===0)){var su=a0.__mwSingle;if(su!==undefined)return su;var sec=a0[fScS];if(sec===null||sec===undefined){var r0=fn(a0,a1,p);if(r0!==null&&!(r0 instanceof Promise))a0.__mwSingle=r0;return r0;}var bpf=__mwGetBpF(a1);if(bpf!==null){var x=a1[bpf.x]|0,y=a1[bpf.y]|0,z=a1[bpf.z]|0,idx=((y&15)<<8)|((z&15)<<4)|(x&15);var flat=a0.__mwFlat;if(flat!==undefined){var fv=flat[idx];if(fv!==undefined)return fv;}if(__mwSecCopyF===null&&sec.vt){var scc=sec.vt.C|0;if(scc!==0){var scmf=__mwGetFieldMap(scc);if(scmf.data&&scmf.strategy)__mwSecCopyF={d:scmf.data,s:scmf.strategy};}}if(__mwSecCopyF!==null){var ok=a0.__mwSecOk;if(ok===undefined){var strat=sec[__mwSecCopyF.s],fbpa="";if(strat&&strat.vt){var sc2=strat.vt.C|0;if(sc2!==0){fbpa=__mwPCStrats.get(sc2);if(fbpa===undefined){fbpa=__mwGetFieldMap(sc2).bitsPerAxis||"";__mwPCStrats.set(sc2,fbpa);}}}ok=(fbpa!==""&&(strat[fbpa]|0)===4)?1:0;a0.__mwSecOk=ok;}if(ok===1){var dat=sec[__mwSecCopyF.d],res=__mwResolvePCData(dat,idx);if(res!==undefined){if(dat.__mwFast&&dat.__mwFast.pk===1){a0.__mwSingle=res;}else{(flat||(a0.__mwFlat=new Array(4096)))[idx]=res;}return res;}}}}}return fn(a0,a1,p);};wscb.__mwJit=1;return wscb;}}if(kl===53&&c0===110&&cn==="net/minecraft/world/level/levelgen/LegacyRandomSource"){var lrf=__mwGetFieldMap(K),lrmd=aT(8+M|0);if(lrf.seed&&lrf.gaussianSource){var fLrS=lrf.seed,fLrG=lrf.gaussianSource,fLrVal=null,fLrHasG=null;if(mn==="setSeed"&&lrmd==="(J)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlrs=function(a0,a1,a2,p){if(a0!==null&&typeof a2==="bigint"){var sObj=a0[fLrS];if(sObj!==null&&sObj!==undefined){if(fLrVal===null&&sObj.vt){fLrVal=__mwGetFieldMap(sObj.vt.C|0).value||null;}if(fLrVal!==null){var gObj=a0[fLrG];if(gObj!==null&&gObj!==undefined){if(fLrHasG===null&&gObj.vt){fLrHasG=__mwGetFieldMap(gObj.vt.C|0).haveNextNextGaussian||null;}if(fLrHasG===null)return fn(a0,a1,a2,p);gObj[fLrHasG]=0;}sObj[fLrVal]=(a2^25214903917n)&281474976710655n;return null;}}}return fn(a0,a1,a2,p);};wlrs.__mwJit=1;return wlrs;}if(mn==="next"&&lrmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wlrn=function(a0,a1,p){var bits=a1|0;if(a0!==null&&bits>0&&bits<=32){var sObj=a0[fLrS];if(sObj!==null&&sObj!==undefined){if(fLrVal===null&&sObj.vt){fLrVal=__mwGetFieldMap(sObj.vt.C|0).value||null;}if(fLrVal!==null){var cur=sObj[fLrVal];if(cur!==__mwRngSentinel){if(typeof cur!=="bigint")return fn(a0,a1,p);a0.__mwLo=Number(cur&0xffffffn);a0.__mwHi=Number((cur>>24n)&0xffffffn);sObj[fLrVal]=__mwRngSentinel;}return __mwSplitLcgStep(a0,bits);}}}return fn(a0,a1,p);};wlrn.__mwJit=1;return wlrn;}}}if(kl===61&&c0===110&&cn==="net/minecraft/world/level/levelgen/SingleThreadedRandomSource"){var stf=__mwGetFieldMap(K),stmd=aT(8+M|0);if(stf.seed&&stf.gaussianSource){var fStS=stf.seed,fStG=stf.gaussianSource,fStHasG=null;if(mn==="setSeed"&&stmd==="(J)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wsts=function(a0,a1,a2,p){if(a0!==null&&typeof a2==="bigint"){var gObj=a0[fStG];if(gObj!==null&&gObj!==undefined){if(fStHasG===null&&gObj.vt){fStHasG=__mwGetFieldMap(gObj.vt.C|0).haveNextNextGaussian||null;}if(fStHasG===null)return fn(a0,a1,a2,p);gObj[fStHasG]=0;}a0[fStS]=(a2^25214903917n)&281474976710655n;return null;}return fn(a0,a1,a2,p);};wsts.__mwJit=1;return wsts;}if(mn==="next"&&stmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wstn=function(a0,a1,p){var bits=a1|0;if(a0!==null&&bits>0&&bits<=32){var cur=a0[fStS];if(cur!==__mwRngSentinel){if(typeof cur!=="bigint")return fn(a0,a1,p);a0.__mwLo=Number(cur&0xffffffn);a0.__mwHi=Number((cur>>24n)&0xffffffn);a0[fStS]=__mwRngSentinel;}return __mwSplitLcgStep(a0,bits);};return fn(a0,a1,p);};wstn.__mwJit=1;return wstn;}}}if(kl===37&&c0===110&&cn==="net/minecraft/client/FramerateLimiter"&&mn==="limitDisplayFPS"&&aT(8+M|0)==="(I)V"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wfl=function(a0,p){if((a0|0)>=60)return null;return fn(a0,p);};wfl.__mwJit=1;return wfl;}if(kl===24&&c0===110&&cn==="net/minecraft/util/Crypt"&&mn==="getCipher"&&aT(8+M|0)==="(ILjava/security/Key;)Ljavax/crypto/Cipher;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcg=function(a0,a1,p){var c=fn(a0,a1,p);if(c&&!(c instanceof Promise)&&typeof self.__mwCreateAes128Cfb8==="function"&&((a0|0)===1||(a0|0)===2)&&a1&&a1.vt){var kf=__mwGetFieldMap(a1.vt.C|0).key;if(kf){var kb=a1[kf];if(kb&&kb.length===16)c.__mwAes=self.__mwCreateAes128Cfb8(kb,(a0|0)===1);}}return c;};wcg.__mwJit=1;return wcg;}if(kl===43&&c0===110&&cn==="net/minecraft/util/crypto/StreamCryptoUtils"&&mn==="getCipher"&&aT(8+M|0)==="(ILjava/security/Key;Ljavax/crypto/spec/IvParameterSpec;)Ljavax/crypto/Cipher;"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wscg=function(a0,a1,a2,p){var c=fn(a0,a1,a2,p);if(c&&!(c instanceof Promise)&&typeof self.__mwCreateAes128Cfb8==="function"&&((a0|0)===1||(a0|0)===2)&&a1&&a1.vt&&a2&&a2.vt){var kf=__mwGetFieldMap(a1.vt.C|0).key,ivf=__mwGetFieldMap(a2.vt.C|0).iv;if(kf&&ivf){var kb=a1[kf],ivb=a2[ivf];if(kb&&kb.length===16&&ivb&&ivb.length===16)c.__mwAes=self.__mwCreateAes128Cfb8(kb,(a0|0)===1,ivb);}}return c;};wscg.__mwJit=1;return wscg;}if(kl===19&&c0===106&&cn==="javax/crypto/Cipher"){var jcmd=aT(8+M|0);if(mn==="update"&&jcmd==="([BII[BI)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcu5=function(a0,a1,a2,a3,a4,a5,p){var aes=a0?a0.__mwAes:null;if(aes&&a1&&a4){var io=a2|0,ln=a3|0,oo=a5|0;if(io>=0&&ln>=0&&io+ln<=a1.length&&oo>=0&&oo+ln<=a4.length)return aes.update(a1,io,ln,a4,oo)|0;}return fn(a0,a1,a2,a3,a4,a5,p);};wcu5.__mwJit=1;return wcu5;}if(mn==="update"&&jcmd==="([BII[B)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcu4=function(a0,a1,a2,a3,a4,p){var aes=a0?a0.__mwAes:null;if(aes&&a1&&a4){var io=a2|0,ln=a3|0;if(io>=0&&ln>=0&&io+ln<=a1.length&&ln<=a4.length)return aes.update(a1,io,ln,a4,0)|0;}return fn(a0,a1,a2,a3,a4,p);};wcu4.__mwJit=1;return wcu4;}if(mn==="getOutputSize"&&jcmd==="(I)I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcos=function(a0,a1,p){if(a0&&a0.__mwAes&&(a1|0)>=0)return a1|0;return fn(a0,a1,p);};wcos.__mwJit=1;return wcos;}if(mn==="init"){var wci=function(){if(arguments[0]&&arguments[0].__mwAes)arguments[0].__mwAes=null;return fn.apply(this,arguments);};wci.__mwJit=1;return wci;}}if(kl===43&&c0===110&&cn==="net/minecraft/world/level/chunk/ChunkAccess"){var cmd=aT(8+M|0);if(mn==="getMinY"&&cmd==="()I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wcy=function(a0,p){if(a0!==null&&a0!==undefined){var v=a0.__mwMinY;if(v!==undefined)return v|0;var r=fn(a0,p);if(typeof r==="number"){v=r|0;a0.__mwMinY=v;return v;}return r;}return fn(a0,p);};wcy.__mwJit=1;return wcy;}if(mn==="getHeight"&&cmd==="()I"){self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;var wch=function(a0,p){if(a0!==null&&a0!==undefined){var v=a0.__mwHeight;if(v!==undefined)return v|0;var r=fn(a0,p);if(typeof r==="number"){v=r|0;a0.__mwHeight=v;return v;}return r;}return fn(a0,p);};wch.__mwJit=1;return wch;}}if(kl===51&&c0===110&&cn==="net/minecraft/client/gui/screens/LevelLoadingScreen"&&(mn==="tick"||mn==="extractRenderState")){var wlls=function(){var _t=+Date.now();T.__mwLevelLoadingAt=_t;self.__mwLevelLoadingAt=_t;T.__mwWorldLoading=1;self.__mwIsWorldLoading=true;return fn.apply(this,arguments);};wlls.__mwJit=1;return wlls;}if(kl===26&&c0===110&&cn==="net/minecraft/SystemReport"&&mn==="printMemoryUsage"&&aT(8+M|0)==="(Ljava/lang/management/MemoryUsage;)Ljava/lang/String;"){var wpmu=function(a0,p){if(a0===null||a0===undefined)return null;return fn(a0,p);};wpmu.__mwJit=1;return wpmu;}if(cn==="net/minecraft/world/level/levelgen/Aquifer$NoiseBasedAquifer"&&mn==="computeSubstance"){return __mwMakePreemptWrapper(M|0,fn,63);}if(cn==="net/minecraft/client/renderer/block/FluidRenderer"&&mn==="tesselate"){return __mwMakePreemptWrapper(M|0,fn,15);}return fn;}function Be(H,K,M){var p=null,R=0,y=0,z=0,B=null,a=null,n=0,h=0,c=0,E=0,f=null,l=null,j=null,v=null,t=null,r=null;p=ay();a=-16+p|0;P(a);R=HEAP8[29+M>>0]|0;y=HEAP8[28+M>>0]|0;if((y&12)===0&&(R&255)>=1){var _kl=HEAP32[4+K>>2]|0,_kp=HEAP32[8+K>>2]|0;if((_kl>=14&&_kl<=24&&(HEAP8[_kp]&255)===106)||(_kl===22&&(HEAP8[_kp]&255)===110)){var _ifn=__mwLookupMathIntrinsic(_kp,_kl,M,R&255);if(_ifn!==null){_ifn.__mwJit=1;self.__mwFastIntrinsics=(self.__mwFastIntrinsics||0)+1;lH(M|0,H,_ifn);P(p);return _ifn;}}}';
const CHEERPJ_BE_EVAL_RET_TARGET =
  'a=fa(j);if(a!==null){lH(M|0,H,a);P(p);return a;}a=ay();P(a|0);c3(1059052|0);P(a);i8(M|0);P(p);return null;';
const CHEERPJ_BE_EVAL_RET_PATCHED =
  'a=fa(j);if(a!==null){a=__mwMaybeWrapBgPreempt(K,M,a);a.__mwJit=1;lH(M|0,H,a);P(p);return a;}if(typeof __mwSkipJitMethods!=="undefined")__mwSkipJitMethods.add(M|0);a=ay();P(a|0);c3(1059052|0);P(a);i8(M|0);P(p);return null;';

const CHEERPJ_APO_HEAD_TARGET = 'function apo(){';
const CHEERPJ_APO_HEAD_PATCHED =
  'self.__mwMarkRenderThread=function(){if(typeof Q!=="undefined"&&Q!==null&&typeof T!=="undefined"&&T!==null){T.__mwRenderTid=Q.i3|0;T.__mwRenderThread=Q;}};self.__mwSetWantRender=function(v){if(typeof T!=="undefined"&&T!==null){T.__mwWantRender=v?1:0;T.__mwRenderDueAt=v?+Date.now():0;}};self.__mwSetInWorld=function(v){if(typeof T!=="undefined"&&T!==null){T.__mwInWorld=v?1:0;}};self.__mwSetWorldLoading=function(v){if(typeof T!=="undefined"&&T!==null){T.__mwWorldLoading=v?1:0;}};function apo(){';
const CHEERPJ_APO_PRIO_TARGET = 'p=+f.d17;';
const CHEERPJ_APO_PRIO_PATCHED =
  'var _mwPrioUrgR=(T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(n-+T.__mwRenderDueAt<200));p=+f.d17-(((T.__mwRenderTid|0)!==0&&(f.i3|0)===(T.__mwRenderTid|0)&&_mwPrioUrgR)?120:(((T.__mwServerTid|0)!==0&&(f.i3|0)===(T.__mwServerTid|0))?(_mwPrioUrgR?90:(T.__mwWorldLoading===1?120:150)):0));';
const CHEERPJ_APO_WAKEUP_TARGET = 'Q=null;n=+Date.now();l=a.i27|0;if((l&255)!==0){';
const CHEERPJ_APO_WAKEUP_PATCHED =
  'Q=null;n=+Date.now();l=a.i27|0;var _mwR=T.__mwRenderThread,_mwS=T.__mwServerThread,_mwWkUrgR=(T.__mwWorldLoading!==1&&T.__mwWantRender===1&&(n-+T.__mwRenderDueAt<200)&&_mwR!==undefined&&_mwR!==null&&(_mwR.i27&255)===0),_mwSRun=(_mwS!==undefined&&_mwS!==null&&(_mwS.i27&255)===0);if((l&255)!==0||(_mwWkUrgR&&a!==_mwR&&a!==_mwS)||(_mwSRun&&a!==_mwS&&a!==_mwR)){';

const CHEERPJ_APO_RAF_TARGET = 'if((l&8650752|0)===0){c=pF;+requestAnimationFrame(c);';
const CHEERPJ_APO_RAF_PATCHED =
  'if((l&8650752|0)===0){c=pF;if(T.a51!==null){+requestAnimationFrame(c);}else{setTimeout(c,0);}';

const CHEERPJ_WEAKREF_CLEAR_TARGET = 'h=c.a34.indexOf(a);c=c.a34;c[0+h|0]=null;';
const CHEERPJ_WEAKREF_CLEAR_PATCHED =
  'c=c.a34;h=a.__mwRefIdx;if(h===undefined||c[h]!==a)h=c.indexOf(a);if(h>=0){c[0+h|0]=null;(c.__mwFree||(c.__mwFree=[])).push(h);}a.__mwRefIdx=-1;';
const CHEERPJ_WEAKREF_ALE_REM_TARGET = 'c=f.a34.indexOf(j);a=f.a34;a[0+c|0]=null;';
const CHEERPJ_WEAKREF_ALE_REM_PATCHED =
  'a=f.a34;c=j.__mwRefIdx;if(c===undefined||a[c]!==j)c=a.indexOf(j);if(c>=0){a[0+c|0]=null;(a.__mwFree||(a.__mwFree=[])).push(c);}j.__mwRefIdx=-1;';
const CHEERPJ_WEAKREF_ALE_INS_TARGET = 'c=f.a34.indexOf(null);if((c|0)<0)c=f.a34.length;a=f.a34;a[0+c|0]=j;';
const CHEERPJ_WEAKREF_ALE_INS_PATCHED =
  'a=f.a34;var _fr=a.__mwFree;c=(_fr!==undefined&&_fr.length>0)?_fr.pop():a.length;a[0+c|0]=j;j.__mwRefIdx=c;';
const CHEERPJ_WEAKREF_AWW_REM_TARGET = 'f=a.a34.indexOf(h);c=a.a34;c[0+f|0]=null;';
const CHEERPJ_WEAKREF_AWW_REM_PATCHED =
  'c=a.a34;f=h.__mwRefIdx;if(f===undefined||c[f]!==h)f=c.indexOf(h);if(f>=0){c[0+f|0]=null;(c.__mwFree||(c.__mwFree=[])).push(f);}h.__mwRefIdx=-1;';

const CHEERPJ_YD_JS_TARGET =
  '}else{p=E;y=+Number(K);if(p!==null){if((~~ +p.BYTES_PER_ELEMENT|0)!==1){t=p.buffer;p=new Uint8Array(t);}}else{p=r.a12;}t=M;z=+Number(U);if(t!==null){if((~~ +t.BYTES_PER_ELEMENT|0)!==1){v=t.buffer;t=new Uint8Array(v);}}else{t=r.a12;}c=~~z;f=~~y;a=~~ +Number(aa);if(c>>>0>f>>>0){if((a|0)!==0){if((a|0)===1){j=-1;}else{j=a& -2;l=0;while(1){h=(l^ -1)+a|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=( -2-l|0)+a|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+2|0;if((h|0)!==(j|0)){l=h;continue;}break;}if((a&1|0)===0)break a;j= -3-l|0;}a=j+a|0;t[0+(a+c|0)|0]=p[0+(a+f|0)|0]|0;}}else if((a|0)!==0){if(a>>>0<4){j=0;}else{j=a& -4;l=0;while(1){t[0+(l+c|0)|0]=p[0+(l+f|0)|0]|0;h=l+1|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+2|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;h=l+3|0;t[0+(h+c|0)|0]=p[0+(h+f|0)|0]|0;l=l+4|0;if((l|0)!==(j|0))continue;break;}}a&=3;if((a|0)!==0){l=0;while(1){t[0+(j+c|0)|0]=p[0+(j+f|0)|0]|0;l=l+1|0;if((l|0)!==(a|0)){j=j+1|0;continue;}break;}}}}}';
const CHEERPJ_YD_JS_PATCHED =
  '}else{p=E;y=+Number(K);if(p===null){p=r.a12;}else if((p.BYTES_PER_ELEMENT|0)!==1){p=p.__mwBufU8B===p.buffer?p.__mwBufU8:(p.__mwBufU8B=p.buffer,p.__mwBufU8=new Uint8Array(p.buffer));}t=M;z=+Number(U);if(t===null){t=r.a12;}else if((t.BYTES_PER_ELEMENT|0)!==1){t=t.__mwBufU8B===t.buffer?t.__mwBufU8:(t.__mwBufU8B=t.buffer,t.__mwBufU8=new Uint8Array(t.buffer));}c=(~~z)>>>0;f=(~~y)>>>0;a=(~~ +Number(aa))>>>0;if(a!==0){if(a<16){if(c>f){for(var _yi=a-1;_yi>=0;_yi--)t[c+_yi]=p[f+_yi]|0;}else{for(var _yi=0;_yi<a;_yi++)t[c+_yi]=p[f+_yi]|0;}}else if(p===t){t.copyWithin(c,f,f+a);}else if(p.buffer===t.buffer){var _yu=t.__mwBufU8B===t.buffer?t.__mwBufU8:(t.__mwBufU8B=t.buffer,t.__mwBufU8=new Uint8Array(t.buffer));_yu.copyWithin(c+t.byteOffset,f+p.byteOffset,f+p.byteOffset+a);}else if(p.constructor===t.constructor){t.set(p.subarray(f,f+a),c);}else{var _yp=p instanceof Uint8Array?p:(p.__mwViewU8B===p.buffer?p.__mwViewU8:(p.__mwViewU8B=p.buffer,p.__mwViewU8=new Uint8Array(p.buffer,p.byteOffset,p.byteLength)));var _yt=t instanceof Uint8Array?t:(t.__mwViewU8B===t.buffer?t.__mwViewU8:(t.__mwViewU8B=t.buffer,t.__mwViewU8=new Uint8Array(t.buffer,t.byteOffset,t.byteLength)));_yt.set(_yp.subarray(f,f+a),c);}}}}';

const CHEERPJ_AGV_TYPED_TARGET =
  [
    'Int8Array',
    'Uint16Array',
    'Int32Array',
    'Float32Array',
    'Float64Array',
    'Uint8Array',
    'Int16Array',
    'BigInt64Array',
  ]
    .map(
      (ta) =>
        `}else if(((p instanceof ${ta}|0)&1)!==0){if((j|0)>(n|0)){if((h|0)!==0){if((h|0)===1){f=-1;}else{f=h& -2;c=0;while(1){a=(c^ -1)+h|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=( -2-c|0)+h|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+2|0;if((a|0)!==(f|0)){c=a;continue;}break;}if((h&1|0)===0)break a;f= -3-c|0;}f=f+h|0;l[0+(f+j|0)|0]=p[0+(f+n|0)|0];}}else if((h|0)!==0){if(h>>>0<4){f=0;}else{f=h& -4;c=0;while(1){l[0+(c+j|0)|0]=p[0+(c+n|0)|0];a=c+1|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+2|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];a=c+3|0;l[0+(a+j|0)|0]=p[0+(a+n|0)|0];c=c+4|0;if((c|0)!==(f|0))continue;break;}}c=h&3;if((c|0)!==0){a=0;while(1){l[0+(f+j|0)|0]=p[0+(f+n|0)|0];a=a+1|0;if((a|0)!==(c|0)){f=f+1|0;continue;}break;}}}`,
    )
    .join('') + '}else debugger;}';
const CHEERPJ_AGV_TYPED_PATCHED =
  '}else if(p!==null&&typeof p==="object"&&p.BYTES_PER_ELEMENT!==undefined){n|=0;j|=0;h|=0;if(h>0){if(p===l){p.copyWithin(j,n,n+h);}else if(h>=8&&p.buffer!==l.buffer&&p.constructor===l.constructor){l.set(p.subarray(n,n+h),j);}else if(j>n){for(var _ai=h-1;_ai>=0;_ai--)l[j+_ai]=p[n+_ai];}else{for(var _ai=0;_ai<h;_ai++)l[j+_ai]=p[n+_ai];}}}else debugger;}';

const CHEERPJ_RT_GUARD_TARGET =
  'function rt(j,h){var n=null,l=null,f=0,a=null,c=null;n=Q;if(n.a4.a1===h){f=h.f;if((HEAP8[28+f>>0]&64)!==0){';
const CHEERPJ_RT_GUARD_PATCHED =
  'function rt(j,h){var n=null,l=null,f=0,a=null,c=null;n=Q;if(n.a4.a1===h){f=h.f;if((f>>>0)>=34&&(HEAP8[28+f>>0]&64)!==0){';

const CHEERPJ_TY_CACHE_TARGET =
  'function ty(j,h,f,c){var a=null;j.a0=h;j.a1=f;j.a2=c;j.a3=null;j.a4=null;j.i5=0;a="(function(l,c,o){return function CJ3Class(){var args=[].splice.call(arguments,0);return new Promise(function(f,r){l.callMethod(f,r,c,new o(),null,args);})}})";j.a3=fa(a);a="(function(l,c,o,n){return function(){return l.lazyMethod(c,o,n,[].splice.call(arguments,0));}});";j.a4=fa(a);';
const CHEERPJ_TY_CACHE_PATCHED =
  'var __mwTyA3=null,__mwTyA4=null;' +
  'function __mwBuildDirectNative(c,j){' +
  'if(c.__mwSyncDirect!==1||(HEAP8[28+j>>0]&12)!==0)return null;' +
  'var _d=aT(8+j|0),_ci=_d.indexOf(")");' +
  'if(_d.charCodeAt(0)!==40||_ci<=0)return null;' +
  'var _ps=_d.slice(1,_ci),_rs=_d.slice(_ci+1),_sl=0,_pa=[],_ca=[];' +
  'for(var _i=0;_i<_ps.length;){' +
  'var _ch=_ps.charCodeAt(_i);' +
  'if(_ch===91){_i++;var _el=_ps.charCodeAt(_i);if(_el===66||_el===67||_el===68||_el===70||_el===73||_el===74||_el===83||_el===90){_pa.push("a"+_sl);_ca.push("a"+_sl);_sl++;_i++;}else return null;}' +
  'else if(_ch===68||_ch===74){_pa.push("a"+_sl,"a"+(_sl+1));_ca.push("a"+(_sl+1));_sl+=2;_i++;}' +
  'else if(_ch===90){_pa.push("a"+_sl);_ca.push("!!a"+_sl);_sl++;_i++;}' +
  'else if(_ch===66||_ch===67||_ch===70||_ch===73||_ch===83){_pa.push("a"+_sl);_ca.push("a"+_sl);_sl++;_i++;}' +
  'else return null;}' +
  '_pa.push("p");' +
  'var _args=_ca.length?", "+_ca.join(","):"",_call="u(null"+_args+")",_body=null;' +
  'if(_rs==="V")_body=_call+";";' +
  'else if(_rs==="I")_body="return "+_call+"|0;";' +
  'else if(_rs==="Z")_body="return "+_call+"?1:0;";' +
  'else if(_rs==="F")_body="return Math.fround("+_call+");";' +
  'else if(_rs==="D")_body="return +"+_call+";";' +
  'else if(_rs==="J")_body="var _r="+_call+";return typeof _r===\'bigint\'?_r:BigInt(Math.floor(_r));";' +
  'else if(_rs==="B")_body="return ("+_call+"<<24)>>24;";' +
  'else if(_rs==="S")_body="return ("+_call+"<<16)>>16;";' +
  'else if(_rs==="C")_body="return "+_call+"&65535;";' +
  'else return null;' +
  'var _fn=new Function("u","return function("+_pa.join(",")+"){"+_body+"}")(c);' +
  '_fn.__mwJit=1;self.__mwDirectNatives=(self.__mwDirectNatives||0)+1;return _fn;}' +
  'function ty(j,h,f,c){var a=null;j.a0=h;j.a1=f;j.a2=c;j.i5=0;if(__mwTyA3===null){__mwTyA3=fa("(function(l,c,o){return function CJ3Class(){var args=[].splice.call(arguments,0);return new Promise(function(f,r){l.callMethod(f,r,c,new o(),null,args);})}})");__mwTyA4=fa("(function(l,c,o,n){return function(){return l.lazyMethod(c,o,n,[].splice.call(arguments,0));}});");}j.a3=__mwTyA3;j.a4=__mwTyA4;';
const CHEERPJ_APR_DIRECT_TARGET =
  'c=T.a27;if(c!==null){c=c[v];if(c!==undefined){f=yp(j);a="u";f=new Function(a,"cl",f);l=HEAP32[192+l>>2]|0;if((l|0)!==0){a=t.a3;a=a[0+l|0];}else{a=null;}f=f(c,a);lH(j,t,f);P(B);return f;}}';
const CHEERPJ_APR_DIRECT_PATCHED =
  'c=T.a27;if(c!==null){c=c[v];if(c!==undefined){f=__mwBuildDirectNative(c,j);if(f===null){f=yp(j);a="u";f=new Function(a,"cl",f);l=HEAP32[192+l>>2]|0;if((l|0)!==0){a=t.a3;a=a[0+l|0];}else{a=null;}f=f(c,a);}lH(j,t,f);P(B);return f;}}';
const CHEERPJ_AP7_DIRECT_TARGET =
  'K=T.a27;if(K===null)break b;j=K[r];if(j===undefined){j=r;break b;}c=yp(a);K="u";c=new Function(K,"cl",c)(j,U);j=r;';
const CHEERPJ_AP7_DIRECT_PATCHED =
  'K=T.a27;if(K===null)break b;j=K[r];if(j===undefined){j=r;break b;}c=__mwBuildDirectNative(j,a);if(c===null){c=yp(a);K="u";c=new Function(K,"cl",c)(j,U);}j=r;';

const CHEERPJ_CHEERPOS_URL_TARGET = 'p="/cheerpOS.js";t=(ce+p);H.src=t;';
const CHEERPJ_CHEERPOS_URL_PATCHED = 'p="/cheerpOS.js";t=globalThis.__mwCheerpOSUrl||(ce+p);H.src=t;';

const CHEERPJ_CF_DECL_TARGET = 'function CF(';
const CHEERPJ_AP7_CF_TARGET =
  "c=CF(T,(HEAP8[29+a>>0]&255)+(((h&12)===0?1:0)^1?1:0)|0,(h&96)!==0?1:0)((a|0));r=M;}";
const CHEERPJ_AP7_CF_PATCHED =
  "c=CF(T,(HEAP8[29+a>>0]&255)+(((h&12)===0?1:0)^1?1:0)|0,(h&96)!==0?1:0)((a|0));c=__mwMaybePatchUnsafeSubword(bV,a,c);r=M;}";
const CHEERPJ_UNSAFE_SUBWORD_HELPER =
  'function __mwCasObjByte(orig,_u,o,_hi,off,exp,nv,p){' +
  'if((T.i0&134217728|0)!==0)return orig(_u,o,_hi,off,exp,nv,p);' +
  'var e=(exp<<24)>>24,x=(nv<<24)>>24,bi=~~(+Number(off));' +
  'if(o===null){var dv=Q.a2.a18,cur=dv.getInt8(bi>>>0)|0;if(cur===e)dv.setInt8(bi>>>0,x);return cur;}' +
  'var oe=o.E|0;' +
  'if(oe===0){var k="n"+bi,cur=((o[k]|0)<<24)>>24;if(cur===e)o[k]=x;return cur;}' +
  'if((oe>>>0)<128){' +
  'if((o.BYTES_PER_ELEMENT|0)===1){var cur=((o[bi]|0)<<24)>>24;if(cur===e)o[bi]=x;return cur;}' +
  'var ab=o.buffer,i8=ab.__mwI8||(ab.__mwI8=new Int8Array(ab)),idx=(o.byteOffset||0)+bi,cur=i8[idx]|0;' +
  'if(cur===e)i8[idx]=x;return cur;}' +
  'return orig(_u,o,_hi,off,exp,nv,p);}' +
  'function __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,unsigned,retBool){' +
  'if((T.i0&134217728|0)!==0)return orig(_u,o,_hi,off,exp,nv,p);' +
  'var e=unsigned?(exp&65535):((exp<<16)>>16),x=unsigned?(nv&65535):((nv<<16)>>16),bi=~~(+Number(off)),cur=0;' +
  'if(o===null){var dv=Q.a2.a18;cur=unsigned?(dv.getUint16(bi>>>0,!!1)&65535):(dv.getInt16(bi>>>0,!!1)|0);if(cur===e){if(unsigned)dv.setUint16(bi>>>0,x,!!1);else dv.setInt16(bi>>>0,x,!!1);}return retBool?(cur===e?1:0):cur;}' +
  'var oe=o.E|0;' +
  'if(oe===0){var k="n"+bi,raw=o[k]|0;cur=unsigned?(raw&65535):((raw<<16)>>16);if(cur===e)o[k]=x;return retBool?(cur===e?1:0):cur;}' +
  'if((oe>>>0)<128){' +
  'if((o.BYTES_PER_ELEMENT|0)===2&&(bi&1)===0){var si=bi>>>1,raw2=o[si]|0;cur=unsigned?(raw2&65535):((raw2<<16)>>16);if(cur===e)o[si]=x;return retBool?(cur===e?1:0):cur;}' +
  'var ab=o.buffer,dv2=ab.__mwDv||(ab.__mwDv=new DataView(ab)),off2=(o.byteOffset||0)+bi;' +
  'cur=unsigned?(dv2.getUint16(off2,!!1)&65535):(dv2.getInt16(off2,!!1)|0);' +
  'if(cur===e){if(unsigned)dv2.setUint16(off2,x,!!1);else dv2.setInt16(off2,x,!!1);}' +
  'return retBool?(cur===e?1:0):cur;}' +
  'return orig(_u,o,_hi,off,exp,nv,p);}' +
  'function __mwMaybePatchUnsafeSubword(bV,a,orig){' +
  'var kl=HEAP32[4+bV>>2]|0;if(kl!==24)return orig;' +
  'var kp=HEAP32[8+bV>>2]|0;if((HEAP8[kp]&255)!==106||(HEAP8[kp+23]&255)!==101)return orig;' +
  'var cn="";for(var i=0;i<24;i++)cn+=String.fromCharCode(HEAP8[kp+i]|0);' +
  'if(cn!=="jdk/internal/misc/Unsafe")return orig;' +
  'var mn=aT(a|0),md=aT(8+a|0),w=null;' +
  'if(mn==="compareAndExchangeByte"&&md==="(Ljava/lang/Object;JBB)B"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjByte(orig,_u,o,_hi,off,exp,nv,p);};' +
  '}else if(mn==="compareAndExchangeShort"&&md==="(Ljava/lang/Object;JSS)S"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,false,false);};' +
  '}else if(mn==="compareAndExchangeChar"&&md==="(Ljava/lang/Object;JCC)C"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,true,false);};' +
  '}else if(mn==="compareAndSetChar"&&md==="(Ljava/lang/Object;JCC)Z"){' +
  'w=function(_u,o,_hi,off,exp,nv,p){return __mwCasObjShort(orig,_u,o,_hi,off,exp,nv,p,true,true);};' +
  '}else{return orig;}' +
  'w.__mwJit=1;self.__mwUnsafeSubwordPatched=(self.__mwUnsafeSubwordPatched||0)+1;return w;}';

const CHEERPJ_UNSAFE_EXPORTS_TARGET =
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeLong:Java_jdk_internal_misc_Unsafe_compareAndExchangeLong,';
const CHEERPJ_UNSAFE_EXPORTS_PATCHED =
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeLong:Java_jdk_internal_misc_Unsafe_compareAndExchangeLong,' +
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeInt:function(u,o,h,f,e,x){var c=aN6(u,o,h,f)|0;if(c===(e|0)){if(o!==null)k8(T,o,f,x|0);else Q.a2.a18.setInt32(~~(+Number(f))>>>0,x|0,!!1);}return c|0;},' +
  'Java_jdk_internal_misc_Unsafe_compareAndExchangeObject:aNH,' +
  'Java_jdk_internal_misc_Unsafe_getCharVolatile:aN2,' +
  'Java_jdk_internal_misc_Unsafe_getShortVolatile:aLS,' +
  'Java_jdk_internal_misc_Unsafe_getFloatVolatile:aN3,' +
  'Java_jdk_internal_misc_Unsafe_putByteVolatile:aLO,' +
  'Java_jdk_internal_misc_Unsafe_putCharVolatile:aLr,' +
  'Java_jdk_internal_misc_Unsafe_putShortVolatile:aLq,' +
  'Java_sun_nio_ch_UnixDispatcher_init:function(){},' +
  'Java_sun_nio_ch_UnixDispatcher_close0:function(){},' +
  'Java_sun_nio_ch_UnixDispatcher_preClose0:function(){},';

const CHEERPJ_EXT_FETCH_TARGET =
  'c=aly;a=fetch(f,{method:r,body:p,headers:a}).then(c);return a;}';
const CHEERPJ_EXT_FETCH_PATCHED =
  'if(typeof globalThis.__mwFetchJavaHttp==="function"){c=aly;a=globalThis.__mwFetchJavaHttp(f,{method:r,body:p,headers:a}).then(c);return a;}' +
  'if(typeof f==="string"&&f.startsWith("http://textures.minecraft.net/"))f="https://"+f.slice(7);' +
  'var _ef=(typeof f==="string"&&(f.startsWith("https://discovery.minecraftservices.com/")||f.startsWith("https://sessionserver.mojang.com/")||f.startsWith("https://api.minecraftservices.com/")||f.startsWith("https://api.mojang.com/"))&&typeof globalThis.__mwExtensionFetch==="function")?globalThis.__mwExtensionFetch:fetch;' +
  'if(_ef!==fetch)self.__mwMojangExtFetched=(self.__mwMojangExtFetched||0)+1;' +
  'c=aly;a=_ef(f,{method:r,body:p,headers:a}).then(c);return a;}';

const CHEERPJ_SYSCALL_MISSING_TARGET =
  'j=T.a26[a];if(j===undefined){console.log("Missing import:",a);Y();;}';
const CHEERPJ_SYSCALL_MISSING_PATCHED =
  'j=T.a26[a];if(j===undefined){if(a.startsWith("__syscall_")){console.warn("MineWeb: stubbing unsupported CheerpJ syscall with -ENOSYS:",a);j=function(){return -38;};}else{console.log("Missing import:",a);Y();;}}';

const CHEERPJ_STACKFRAME_JAVA25_TARGET =
  'l=c.a28;h=l[23];if(h!==null)h=h;else h=aK(c,14);f=l[47];if(f!==null)f=f;else f=aK(c,38);n=l[14];if(n!==null)c=n;else c=aK(c,5);l=l[10];a=f.memberName(a);f=c.clazz(a);h.declaringClassObject(j,f);h.declaringClass(j,l.name(f));h.methodName(j,c.name(a));';
const CHEERPJ_STACKFRAME_JAVA25_PATCHED =
  'l=c.a28;h=l[23];if(h!==null)h=h;else h=aK(c,14);f=l[47];if(f!==null)f=f;else f=aK(c,38);if(typeof f.memberName==="function"){n=l[14];if(n!==null)c=n;else c=aK(c,5);l=l[10];a=f.memberName(a);f=c.clazz(a);h.declaringClassObject(j,f);h.declaringClass(j,l.name(f));h.methodName(j,c.name(a));}else{var _c48=l[48];if(_c48===null)_c48=aK(c,39);var _c49=l[49];if(_c49===null)_c49=aK(c,40);var _clsA=l[10];var _cm=_c48.classOrMemberName(a);var _decl=_cm&&typeof _c49.vmholder==="function"&&_cm.vmtarget!==undefined?_c49.vmholder(_cm):_cm;var _mname=typeof f.name==="function"?f.name(a):null;if(_mname===null&&_cm&&_cm.vmtarget!==undefined){var _sp=ay();var _buf=-16+_sp|0;P(_buf);cN(_buf|0);de(_buf,_cm.vmtarget|0);_mname=cn(T,c,HEAP16,HEAP32[_buf>>2]>>1|0,dd(_buf)|0);cp(_buf);P(_sp);}if(_decl){h.declaringClassObject(j,_decl);h.declaringClass(j,_clsA.name(_decl));}if(_mname!==null)h.methodName(j,_mname);}';

const CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET = 'importScripts((ce+a));';
const CHEERPJ_WORKER_IMPORTSCRIPTS_PATCHED =
  '(typeof globalThis.__mwLoadCheerpOS==="function"?globalThis.__mwLoadCheerpOS(ce+a):importScripts((ce+a)));';
const CHEERPJ_DOCUMENT_HIDDEN_TARGET = 'document.hidden';
const CHEERPJ_DOCUMENT_HIDDEN_PATCHED =
  '(typeof document!=="undefined"?document.hidden:Boolean(globalThis.__mwPageHidden))';

interface CheerpJPatchReport {
  code: string;
  ifaceDefault: boolean;
  unparkNull: boolean;
  parkClamp: boolean;
  gtLog: boolean;
  ytGuard: boolean;
  wasmMem1GB: boolean;
  zkKeys: boolean;
  irCache: boolean;
  mhFast: boolean;
  aMPFast: boolean;
  vhCount: number;
  g9Cache: boolean;
  unsafeArrFast: boolean;
  jitOpt: boolean;
  ifaceVtableJit: boolean;
  mathIntrinsics: boolean;
  bgPreempt: boolean;
  rdtFast: boolean;
  renderPrio: boolean;
  schedNoRaf: boolean;
  weakRefO1: boolean;
  rtGuard: boolean;
  fastNative: boolean;
  cheerpOSHook: boolean;
  unsafeSubwordCas: boolean;
  unsafeCompareAndExchangeInt: boolean;
  mojangExtFetch: boolean;
  syscallEnosys: boolean;
  stackFrameJava25: boolean;
  workerImportScripts: boolean;
  workerDocHidden: boolean;
  fastCopyMem: boolean;
  fastArrayCopy: boolean;
}

/**
 * Raises cj3.wasm's `i.memory` import maximum from 4096 pages (256 MB) to 16383 pages (~1 GB)
 * in-place (identical 2-byte unsigned LEB128 width, keeping section and binary offsets unchanged).
 */
function patchCheerpJWasmMemoryLimit(wasmBytes: Uint8Array): boolean {
  if (
    wasmBytes.byteLength < 8 ||
    wasmBytes[0] !== 0x00 ||
    wasmBytes[1] !== 0x61 ||
    wasmBytes[2] !== 0x73 ||
    wasmBytes[3] !== 0x6d
  ) {
    return false;
  }

  let p = 8;
  const readUleb = (): number => {
    let v = 0;
    let shift = 0;
    while (p < wasmBytes.length) {
      const b = wasmBytes[p++];
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return v >>> 0;
      shift += 7;
    }
    return -1;
  };

  while (p < wasmBytes.length) {
    const id = wasmBytes[p++];
    const size = readUleb();
    if (size < 0) return false;
    const sectionEnd = p + size;
    if (sectionEnd > wasmBytes.length) return false;

    if (id === 2) {
      const count = readUleb();
      if (count < 0) return false;
      const decoder = new TextDecoder();
      for (let i = 0; i < count && p < sectionEnd; i++) {
        const modLen = readUleb();
        if (modLen < 0 || p + modLen > sectionEnd) return false;
        const mod = decoder.decode(wasmBytes.subarray(p, p + modLen));
        p += modLen;

        const nameLen = readUleb();
        if (nameLen < 0 || p + nameLen > sectionEnd) return false;
        const name = decoder.decode(wasmBytes.subarray(p, p + nameLen));
        p += nameLen;

        const kind = wasmBytes[p++];
        if (kind === 0) {
          if (readUleb() < 0) return false;
        } else if (kind === 1) {
          p++;
          const flags = wasmBytes[p++];
          if (readUleb() < 0) return false;
          if ((flags & 1) !== 0 && readUleb() < 0) return false;
        } else if (kind === 2) {
          const flags = wasmBytes[p++];
          if (readUleb() < 0) return false;
          if ((flags & 1) !== 0) {
            const maxStart = p;
            const maxPages = readUleb();
            const maxEnd = p;
            if (
              mod === 'i' &&
              name === 'memory' &&
              maxPages === 4096 &&
              maxEnd - maxStart === 2
            ) {
              wasmBytes[maxStart] = 0xff;
              wasmBytes[maxStart + 1] = 0x7f;
              return true;
            }
          }
        } else if (kind === 3) {
          p += 2;
        } else {
          return false;
        }
      }
      return false;
    }
    p = sectionEnd;
  }
  return false;
}

/**
 * Patch CheerpJ 5.0 correctness & performance hotspots in cj3.js before loading:
 * 1) ap7 interface dispatch: skip abstract interface methods (codePtr === 0).
 * 2) Unsafe.unpark (aLo/aNm): guard against uN(thread) returning null.
 * 3) ir() MemberName lookup cache (avoids repeated WASM descriptor/symbol table scans).
 * 4) MethodHandle / VarHandle fast dispatch (eliminates array splice + WASM lookup per call).
 * 5) g9() full non-array instanceof/interface cache before WASM calls.
 * 6) JIT / OSR / one-shot stub re-JIT + catch-all fast dispatch in n8() + yT() C++ OOM guard.
 * 7) ifaceVtableJit: record & update ALL interface vtable slots (incl. default/multi-iface) on lH()/yi().
 * 8) Be() pure-JS Math/StrictMath/FdLibm intrinsics + cooperative ForkJoin/worldgen preemption.
 * 9) apo() render-thread priority scheduling + immediate wakeup + skip AWT rAF yield when T.a51 === null.
 * 10) O(1) WeakReference a34 slot management with free list + 1 GB WASM linear memory ceiling.
 */
export function patchCheerpJRuntimeSource(
  source: string,
  enableWasmMem1GB = false,
): CheerpJPatchReport {
  let code = source;
  const ifaceDefault = code.includes(CHEERPJ_IFACE_DISPATCH_TARGET);
  if (ifaceDefault) {
    code = code.replace(CHEERPJ_IFACE_DISPATCH_TARGET, CHEERPJ_IFACE_DISPATCH_PATCHED);
  }
  const unparkNull = code.includes(CHEERPJ_UNPARK_TARGET);
  if (unparkNull) {
    code = code.replaceAll(CHEERPJ_UNPARK_TARGET, CHEERPJ_UNPARK_PATCHED);
  }
  const parkClamp = code.includes(CHEERPJ_ASN_TARGET);
  if (parkClamp) {
    code = code.replace(CHEERPJ_ASN_TARGET, CHEERPJ_ASN_PATCHED);
  }
  const gtLog = code.includes(CHEERPJ_GT_TARGET);
  if (gtLog) {
    code = code.replace(CHEERPJ_GT_TARGET, CHEERPJ_GT_PATCHED);
  }

  const zkKeys = code.includes(CHEERPJ_ZK_KEY_TARGET);
  if (zkKeys) {
    code = code.replace(CHEERPJ_ZK_KEY_TARGET, CHEERPJ_ZK_KEY_PATCHED);
  }

  let irCache = false;
  if (code.includes(CHEERPJ_IR_HEAD_TARGET) && code.includes(CHEERPJ_IR_TAIL_TARGET)) {
    code = code
      .replace(CHEERPJ_IR_HEAD_TARGET, CHEERPJ_IR_HEAD_PATCHED)
      .replace(CHEERPJ_IR_TAIL_TARGET, CHEERPJ_IR_TAIL_PATCHED);
    irCache = true;
  }

  let vhCount = 0;
  let mhFast = false;
  let aMPFast = false;
  if (
    code.includes(CHEERPJ_LD_TARGET) &&
    code.includes(CHEERPJ_AMR_TARGET) &&
    code.includes(CHEERPJ_AMS_TARGET) &&
    code.includes(CHEERPJ_AMT_Y_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_LD_TARGET, CHEERPJ_LD_PATCHED)
      .replace(CHEERPJ_AMR_TARGET, makeFastMhLinkBody('aMR'))
      .replace(CHEERPJ_AMS_TARGET, makeFastMhLinkBody('aMS'))
      .replace(CHEERPJ_AMT_Y_TARGET, CHEERPJ_AMT_Y_PATCHED);
    if (code.includes(CHEERPJ_AMP_TARGET)) {
      code = code.replace(CHEERPJ_AMP_TARGET, CHEERPJ_AMP_PATCHED);
      aMPFast = true;
    }

    code = code.replace(
      CHEERPJ_VARHANDLE_RE,
      (_match, fnName: string, offsetStr: string, hasBool: string | undefined) => {
        vhCount++;
        const isBool = Boolean(hasBool);
        const retExpr = isBool ? '((_r!==null?1:0)|0)' : '_r';
        const avCall = isBool
          ? '(aV(_h,_res)!==null?1:0)|0'
          : 'aV(_h,_res)';
        return (
          `function ${fnName}(){` +
          `var _n=arguments.length,_j=arguments[0],_vc=${fnName}._vc;` +
          `if(_j!==null&&_j!==undefined){var _vt=_j.__mwVh;if(_vt!==undefined){var _mh=_vt[${offsetStr}];if(_mh!==undefined){var _a=new Array(_n),_i=1;_a[0]=_mh;for(;_i<_n;_i++)_a[_i]=arguments[_i];var _r=lD(Q.a2,_a);return ${retExpr};}}}` +
          `var _c=Q.a2,_mo;` +
          `if(_vc===undefined){var _a2=_c.a29|0,_sl=bi((aB(_a2,1058680|0)|0)|0,1058664|0,1058588|0)|0,_mc=aB(_a2,1058548|0)|0,_fl=e$(_mc,${offsetStr}|0)|0,_ci=HEAP32[180+_mc>>2]|0;_vc={vs:'v'+(HEAP16[36+_sl>>1]|0),mo:_c.a3[0+_ci|0]['f'+_fl]};${fnName}._vc=_vc;}` +
          `var _vs=_vc.vs;_mo=_vc.mo;` +
          `var _f=new Array(_n),_k=1;_f[0]=null;for(;_k<_n-1;_k++)_f[_k]=arguments[_k];var _cont=arguments[_n-1];_f[_n-1]=null;` +
          `var _h={p:_cont,f:29,pc:0,a:_f,o:0};` +
          `var _res=_j.vt[_vs](_j,_mo,_h);` +
          `if(_res!==null&&_res!==undefined&&_j!==null){(_j.__mwVh||(_j.__mwVh=Object.create(null)))[${offsetStr}]=_res;}` +
          `return ${avCall};` +
          `}`
        );
      },
    );
    mhFast = vhCount === 15;
  }

  const g9Cache = code.includes(CHEERPJ_G9_TARGET);
  if (g9Cache) {
    code = code.replace(CHEERPJ_G9_TARGET, CHEERPJ_G9_PATCHED);
  }

  let unsafeArrFast = false;
  if (code.includes(CHEERPJ_ID_TARGET) && code.includes(CHEERPJ_JI_TARGET)) {
    code = code
      .replace(CHEERPJ_ID_TARGET, CHEERPJ_ID_PATCHED)
      .replace(CHEERPJ_JI_TARGET, CHEERPJ_JI_PATCHED);
    unsafeArrFast = true;
  }

  let jitOpt = false;
  const aaaStart = code.indexOf('function aAA(');
  const aaaEnd = aaaStart !== -1 ? code.indexOf('function ', aaaStart + 10) : -1;
  if (
    code.includes(CHEERPJ_N8_JIT_TARGET) &&
    code.includes(CHEERPJ_APC_TARGET) &&
    aaaStart !== -1 &&
    aaaEnd > aaaStart
  ) {
    code = code
      .replace(CHEERPJ_N8_JIT_TARGET, CHEERPJ_N8_JIT_PATCHED)
      .replace(CHEERPJ_APC_TARGET, CHEERPJ_APC_PATCHED);

    const aaaNewStart = code.indexOf('function aAA(');
    const aaaNewEnd = code.indexOf('function ', aaaNewStart + 10);
    let aaaSlice = code.slice(aaaNewStart, aaaNewEnd);
    let osrSites = 0;
    aaaSlice = aaaSlice.replace(
      /if\(\(([a-zA-Z0-9_$]+)&65535\)<70\)HEAP16\[l>>1\]=\1\+1\|0;/g,
      (_m, v: string) => {
        osrSites++;
        return `if((${v}&65535)<70){var _ob=(${v}&65535)+3;HEAP16[l>>1]=_ob>70?70:_ob;}`;
      },
    );
    const invokeLoopTarget = 'if((p&65535)>=70)break f;}HEAP16[l>>1]=p+1|0;}';
    if (aaaSlice.includes(invokeLoopTarget)) {
      aaaSlice = aaaSlice.replace(
        invokeLoopTarget,
        'if((p&65535)>=70)break f;}{var _ob=(p&65535)+3;HEAP16[l>>1]=_ob>70?70:_ob;}}',
      );
      osrSites++;
    }
    if (osrSites >= 10) {
      code = code.slice(0, aaaNewStart) + aaaSlice + code.slice(aaaNewEnd);
      jitOpt = true;
    }
  }

  let ifaceVtableJit = false;
  if (
    code.includes(CHEERPJ_AP7_HEAD_TARGET) &&
    code.includes(CHEERPJ_AP7_MULTI_I_TARGET) &&
    code.includes(CHEERPJ_AP7_DEF_I_TARGET) &&
    code.includes(CHEERPJ_AZO_TARGET) &&
    code.includes(CHEERPJ_LH_TARGET) &&
    code.includes(CHEERPJ_YI_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_AP7_HEAD_TARGET, CHEERPJ_AP7_HEAD_PATCHED)
      .replace(CHEERPJ_AP7_MULTI_I_TARGET, CHEERPJ_AP7_MULTI_I_PATCHED)
      .replace(CHEERPJ_AP7_DEF_I_TARGET, CHEERPJ_AP7_DEF_I_PATCHED)
      .replace(CHEERPJ_AZO_TARGET, CHEERPJ_AZO_PATCHED)
      .replace(CHEERPJ_LH_TARGET, CHEERPJ_LH_PATCHED)
      .replace(CHEERPJ_YI_TARGET, CHEERPJ_YI_PATCHED);
    ifaceVtableJit = true;
  }

  const mathIntrinsics = code.includes(CHEERPJ_BE_HEAD_TARGET);
  if (mathIntrinsics) {
    code = code.replace(CHEERPJ_BE_HEAD_TARGET, CHEERPJ_BE_HEAD_PATCHED);
  }

  let apnFast = false;
  if (jitOpt && code.includes(CHEERPJ_APA_TARGET) && code.includes(CHEERPJ_APN_TARGET)) {
    code = code
      .replace(CHEERPJ_APA_TARGET, CHEERPJ_APA_PATCHED)
      .replace(CHEERPJ_APN_TARGET, CHEERPJ_APN_PATCHED);
    apnFast = true;
  }

  let bgPreempt = false;
  if (mathIntrinsics && code.includes(CHEERPJ_BE_EVAL_RET_TARGET)) {
    code = code.replace(CHEERPJ_BE_EVAL_RET_TARGET, CHEERPJ_BE_EVAL_RET_PATCHED);
    bgPreempt = true;
  }
  const rdtFast = jitOpt && apnFast && bgPreempt;

  let renderPrio = false;
  const apoStart = code.indexOf(CHEERPJ_APO_HEAD_TARGET);
  const apoEnd = apoStart !== -1 ? code.indexOf('function ', apoStart + 12) : -1;
  if (apoStart !== -1 && apoEnd > apoStart && code.includes(CHEERPJ_APO_WAKEUP_TARGET)) {
    let apoSlice = code.slice(apoStart, apoEnd);
    let prioSites = 0;
    apoSlice = apoSlice.replaceAll(CHEERPJ_APO_PRIO_TARGET, () => {
      prioSites++;
      return CHEERPJ_APO_PRIO_PATCHED;
    });
    if (prioSites === 2 && apoSlice.includes(CHEERPJ_APO_WAKEUP_TARGET)) {
      apoSlice = apoSlice
        .replace(CHEERPJ_APO_HEAD_TARGET, CHEERPJ_APO_HEAD_PATCHED)
        .replace(CHEERPJ_APO_WAKEUP_TARGET, CHEERPJ_APO_WAKEUP_PATCHED);
      code = code.slice(0, apoStart) + apoSlice + code.slice(apoEnd);
      renderPrio = true;
    }
  }

  const schedNoRaf = code.includes(CHEERPJ_APO_RAF_TARGET);
  if (schedNoRaf) {
    code = code.replace(CHEERPJ_APO_RAF_TARGET, CHEERPJ_APO_RAF_PATCHED);
  }

  let weakRefO1 = false;
  if (
    code.includes(CHEERPJ_WEAKREF_CLEAR_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_ALE_REM_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_ALE_INS_TARGET) &&
    code.includes(CHEERPJ_WEAKREF_AWW_REM_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_WEAKREF_CLEAR_TARGET, CHEERPJ_WEAKREF_CLEAR_PATCHED)
      .replace(CHEERPJ_WEAKREF_ALE_REM_TARGET, CHEERPJ_WEAKREF_ALE_REM_PATCHED)
      .replace(CHEERPJ_WEAKREF_ALE_INS_TARGET, CHEERPJ_WEAKREF_ALE_INS_PATCHED)
      .replace(CHEERPJ_WEAKREF_AWW_REM_TARGET, CHEERPJ_WEAKREF_AWW_REM_PATCHED);
    weakRefO1 = true;
  }

  const rtGuard = code.includes(CHEERPJ_RT_GUARD_TARGET);
  if (rtGuard) {
    code = code.replace(CHEERPJ_RT_GUARD_TARGET, CHEERPJ_RT_GUARD_PATCHED);
  }

  let fastNative = false;
  if (
    code.includes(CHEERPJ_TY_CACHE_TARGET) &&
    code.includes(CHEERPJ_APR_DIRECT_TARGET) &&
    code.includes(CHEERPJ_AP7_DIRECT_TARGET)
  ) {
    code = code
      .replace(CHEERPJ_TY_CACHE_TARGET, CHEERPJ_TY_CACHE_PATCHED)
      .replace(CHEERPJ_APR_DIRECT_TARGET, CHEERPJ_APR_DIRECT_PATCHED)
      .replace(CHEERPJ_AP7_DIRECT_TARGET, CHEERPJ_AP7_DIRECT_PATCHED);
    fastNative = true;
  }

  const ytGuard = code.includes(CHEERPJ_YT_HEAD_TARGET);
  if (ytGuard) {
    code = code.replace(CHEERPJ_YT_HEAD_TARGET, CHEERPJ_YT_HEAD_PATCHED);
  }

  const wasmMem1GB = enableWasmMem1GB && code.includes(CHEERPJ_MEM_DECL_TARGET);
  if (wasmMem1GB) {
    code = code.replace(CHEERPJ_MEM_DECL_TARGET, CHEERPJ_MEM_DECL_PATCHED);
  }

  const cheerpOSHook = code.includes(CHEERPJ_CHEERPOS_URL_TARGET);
  if (cheerpOSHook) {
    code = code.replace(CHEERPJ_CHEERPOS_URL_TARGET, CHEERPJ_CHEERPOS_URL_PATCHED);
  }

  const unsafeSubwordCas =
    code.includes(CHEERPJ_CF_DECL_TARGET) && code.includes(CHEERPJ_AP7_CF_TARGET);
  if (unsafeSubwordCas) {
    code = code
      .replace(CHEERPJ_CF_DECL_TARGET, `${CHEERPJ_UNSAFE_SUBWORD_HELPER}${CHEERPJ_CF_DECL_TARGET}`)
      .replace(CHEERPJ_AP7_CF_TARGET, CHEERPJ_AP7_CF_PATCHED);
  }

  const unsafeCompareAndExchangeInt = code.includes(CHEERPJ_UNSAFE_EXPORTS_TARGET);
  if (unsafeCompareAndExchangeInt) {
    code = code.replace(CHEERPJ_UNSAFE_EXPORTS_TARGET, CHEERPJ_UNSAFE_EXPORTS_PATCHED);
  }

  const mojangExtFetch = code.includes(CHEERPJ_EXT_FETCH_TARGET);
  if (mojangExtFetch) {
    code = code.replace(CHEERPJ_EXT_FETCH_TARGET, CHEERPJ_EXT_FETCH_PATCHED);
  }

  const syscallEnosys = code.includes(CHEERPJ_SYSCALL_MISSING_TARGET);
  if (syscallEnosys) {
    code = code.replace(CHEERPJ_SYSCALL_MISSING_TARGET, CHEERPJ_SYSCALL_MISSING_PATCHED);
  }

  const stackFrameJava25 = code.includes(CHEERPJ_STACKFRAME_JAVA25_TARGET);
  if (stackFrameJava25) {
    code = code.replace(CHEERPJ_STACKFRAME_JAVA25_TARGET, CHEERPJ_STACKFRAME_JAVA25_PATCHED);
  }

  const workerImportScripts = code.includes(CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET);
  if (workerImportScripts) {
    code = code.replace(CHEERPJ_WORKER_IMPORTSCRIPTS_TARGET, CHEERPJ_WORKER_IMPORTSCRIPTS_PATCHED);
  }

  const workerDocHidden = code.includes(CHEERPJ_DOCUMENT_HIDDEN_TARGET);
  if (workerDocHidden) {
    code = code.replaceAll(CHEERPJ_DOCUMENT_HIDDEN_TARGET, CHEERPJ_DOCUMENT_HIDDEN_PATCHED);
  }

  const fastCopyMem = code.includes(CHEERPJ_YD_JS_TARGET);
  if (fastCopyMem) {
    code = code.replace(CHEERPJ_YD_JS_TARGET, CHEERPJ_YD_JS_PATCHED);
  }

  const fastArrayCopy = code.includes(CHEERPJ_AGV_TYPED_TARGET);
  if (fastArrayCopy) {
    code = code.replace(CHEERPJ_AGV_TYPED_TARGET, CHEERPJ_AGV_TYPED_PATCHED);
  }

  return {
    code,
    ifaceDefault,
    unparkNull,
    parkClamp,
    gtLog,
    ytGuard,
    wasmMem1GB,
    zkKeys,
    irCache,
    mhFast,
    aMPFast,
    vhCount,
    g9Cache,
    unsafeArrFast,
    jitOpt,
    ifaceVtableJit,
    mathIntrinsics,
    bgPreempt,
    rdtFast,
    renderPrio,
    schedNoRaf,
    weakRefO1,
    rtGuard,
    fastNative,
    cheerpOSHook,
    unsafeSubwordCas,
    unsafeCompareAndExchangeInt,
    mojangExtFetch,
    syscallEnosys,
    stackFrameJava25,
    workerImportScripts,
    workerDocHidden,
    fastCopyMem,
    fastArrayCopy,
  };
}

function exposeCheerpJGlobals(m: CheerpJRuntimeModule): void {
  globalThis.cheerpjRunMain = m.cheerpjRunMain;
  globalThis.cheerpjRunJar = m.cheerpjRunJar;
  globalThis.cheerpjRunLibrary = m.cheerpjRunLibrary;
  globalThis.cheerpjCreateDisplay = m.cheerpjCreateDisplay;
  globalThis.cjFileBlob = m.cjFileBlob;
  globalThis.cjGetRuntimeResources = m.cjGetRuntimeResources;
  globalThis.cjGetProguardConfiguration = m.cjGetProguardConfiguration;
  globalThis.dumpMethod = m.dumpMethod;
  globalThis.dumpClass = m.dumpClass;
  globalThis.dumpVT = m.dumpVT;
  globalThis.dumpWasmGCObj = m.dumpWasmGCObj;
  globalThis.dumpAllThreads = m.dumpAllThreads;
}

function loadLegacyCheerpJScript(): Promise<void> {
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('CheerpJ legacy loader requires DOM document'));
  }
  return new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${CHEERPJ_LOADER_URL}"]`,
    );
    if (existing) {
      if (typeof globalThis.cheerpjInit === 'function') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          cheerpjScriptPromise = null;
          reject(
            new Error(
              L(
                `CheerpJ 5.0 ローダーの読み込みに失敗しました: ${CHEERPJ_LOADER_URL}`,
                `Failed to load CheerpJ 5.0 loader: ${CHEERPJ_LOADER_URL}`,
              ),
            ),
          );
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = CHEERPJ_LOADER_URL;
    script.async = true;
    script.crossOrigin = 'anonymous';
    script.onload = () => {
      if (typeof globalThis.cheerpjInit === 'function') {
        resolve();
      } else {
        cheerpjScriptPromise = null;
        reject(
          new Error(
            L(
              'CheerpJ loader.js が読み込まれましたが cheerpjInit が見つかりません。',
              'CheerpJ loader.js loaded, but cheerpjInit was not found.',
            ),
          ),
        );
      }
    };
    script.onerror = () => {
      cheerpjScriptPromise = null;
      reject(
        new Error(
          L(
            `CheerpJ 5.0 ローダーの取得に失敗しました: ${CHEERPJ_LOADER_URL}`,
            `Failed to fetch CheerpJ 5.0 loader: ${CHEERPJ_LOADER_URL}`,
          ),
        ),
      );
    };
    document.head.appendChild(script);
  });
}

export function ensureCheerpJLoader(onLog?: (entry: LogEntry) => void): Promise<void> {
  if (typeof globalThis.cheerpjInit === 'function') {
    return Promise.resolve();
  }
  if (cheerpjScriptPromise) {
    return cheerpjScriptPromise;
  }

  const cj3Url = `${CHEERPJ_BASE_URL}/cj3.js`;
  const wasmUrl = `${CHEERPJ_BASE_URL}/cj3.wasm`;
  const cheerpOsUrl = `${CHEERPJ_BASE_URL}/cheerpOS.js`;

  onLog?.({
    timestamp: Date.now(),
    level: 'info',
    source: 'launcher',
    message: L(
      `CheerpJ 5.0 ローダーを読み込み中: ${cj3Url}`,
      `Loading CheerpJ 5.0 loader: ${cj3Url}`,
    ),
  });

  cheerpjScriptPromise = (async () => {
    let cheerpOsBlobUrl: string | null = null;
    try {
      const [resp, wasmResp, cheerpOsResp] = await Promise.all([
        fetch(cj3Url),
        fetch(wasmUrl).catch(() => null),
        fetch(cheerpOsUrl).catch(() => null),
      ]);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} while fetching ${cj3Url}`);
      }
      const rawSource = await resp.text();

      let patchedWasmBuffer: ArrayBuffer | null = null;
      let canPatchWasmMem = false;
      if (wasmResp?.ok) {
        const wasmBytes = new Uint8Array(await wasmResp.arrayBuffer());
        if (patchCheerpJWasmMemoryLimit(wasmBytes)) {
          patchedWasmBuffer = wasmBytes.buffer;
          canPatchWasmMem = true;
        }
      }

      let cheerpOsPatchDesc = 'off';
      if (cheerpOsResp?.ok) {
        const cheerpOsSource = await cheerpOsResp.text();
        const patchedOs = patchCheerpOSSource(cheerpOsSource);
        if (typeof document === 'undefined') {
          const code = patchedOs.code;
          (globalThis as unknown as { __mwLoadCheerpOS?: () => void }).__mwLoadCheerpOS = () => {
            (0, eval)(code);
          };
        } else {
          cheerpOsBlobUrl = URL.createObjectURL(
            new Blob([patchedOs.code], { type: 'text/javascript' }),
          );
          (globalThis as unknown as { __mwCheerpOSUrl?: string }).__mwCheerpOSUrl = cheerpOsBlobUrl;
        }
        cheerpOsPatchDesc = `dns=${patchedOs.patchedDns},wake=${patchedOs.patchedInternalWake}`;
      }

      const report = patchCheerpJRuntimeSource(rawSource, canPatchWasmMem);

      const blob = new Blob([report.code], { type: 'text/javascript' });
      const blobUrl = URL.createObjectURL(blob);
      let ns: CheerpJCj3Namespace;
      try {
        ns = (await import(/* @vite-ignore */ blobUrl)) as CheerpJCj3Namespace;
      } finally {
        URL.revokeObjectURL(blobUrl);
      }

      if (typeof ns.default !== 'function') {
        throw new Error('CheerpJ cj3.js default export not found');
      }

      const patchMsg =
        L('CheerpJ 5.0 ランタイムパッチ適用', 'Applied CheerpJ 5.0 runtime patches') +
        ` (ifaceDefault=${report.ifaceDefault}, unparkNull=${report.unparkNull}, ` +
        `parkClamp=${report.parkClamp}, gtLog=${report.gtLog}, ytGuard=${report.ytGuard}, wasmMem1GB=${report.wasmMem1GB}, ` +
        `zkKeys=${report.zkKeys}, irCache=${report.irCache}, mhFast=${report.mhFast}[vh=${report.vhCount}], aMPFast=${report.aMPFast}, g9Cache=${report.g9Cache}, unsafeArrFast=${report.unsafeArrFast}, jitOpt=${report.jitOpt}, ` +
        `ifaceVtableJit=${report.ifaceVtableJit}, mathIntrinsics=${report.mathIntrinsics}, ` +
        `bgPreempt=${report.bgPreempt}, rdtFast=${report.rdtFast}, renderPrio=${report.renderPrio}, schedNoRaf=${report.schedNoRaf}, ` +
        `weakRefO1=${report.weakRefO1}, rtGuard=${report.rtGuard}, fastNative=${report.fastNative}, fastCopy=${report.fastCopyMem}/${report.fastArrayCopy}, cheerpOSHook=${report.cheerpOSHook}[${cheerpOsPatchDesc}], unsafeSubwordCas=${report.unsafeSubwordCas}, unsafeCmpExInt=${report.unsafeCompareAndExchangeInt}, mojangExtFetch=${report.mojangExtFetch}, syscallEnosys=${report.syscallEnosys}, stackFrameJava25=${report.stackFrameJava25}, worker=${report.workerImportScripts}/${report.workerDocHidden})`;
      console.info(patchMsg);
      onLog?.({
        timestamp: Date.now(),
        level: 'info',
        source: 'launcher',
        message: patchMsg,
      });

      let initializedModule: CheerpJRuntimeModule | null = null;
      globalThis.cheerpjInit = async (options: CheerpJInitOptions) => {
        if (initializedModule) {
          throw new Error('CheerpJ: Already initialized');
        }
        const m = await ns.default(
          patchedWasmBuffer && report.wasmMem1GB
            ? { buffer: patchedWasmBuffer }
            : { absPath: wasmUrl },
        );
        patchedWasmBuffer = null;
        initializedModule = m;
        exposeCheerpJGlobals(m);
        try {
          await m.cj3Init(options, CHEERPJ_BASE_URL, m);
        } finally {
          if (cheerpOsBlobUrl) {
            URL.revokeObjectURL(cheerpOsBlobUrl);
            cheerpOsBlobUrl = null;
          }
        }
      };
    } catch (err) {
      if (typeof document === 'undefined') {
        throw err instanceof Error ? err : new Error(String(err));
      }
      const warnMsg = L(
        `CheerpJ 5.0 パッチ済みローダー読み込みに失敗したため標準 loader.js にフォールバックします: ${err instanceof Error ? err.message : String(err)}`,
        `Failed to load patched CheerpJ 5.0 loader; falling back to standard loader.js: ${err instanceof Error ? err.message : String(err)}`,
      );
      console.warn(warnMsg);
      onLog?.({
        timestamp: Date.now(),
        level: 'warn',
        source: 'launcher',
        message: warnMsg,
      });
      await loadLegacyCheerpJScript();
    }
  })();

  return cheerpjScriptPromise;
}

async function fetchPublicJar(url: string, name: string): Promise<Uint8Array> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(
      L(
        `public/${name} の取得に失敗しました (HTTP ${res.status})。"pnpm run build:shim" で JAR をビルドしてください。`,
        `Failed to fetch public/${name} (HTTP ${res.status}). Run "pnpm run build:shim" to build the JAR.`,
      ),
    );
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      L(
        `${name} が有効な JAR/ZIP アーカイブではありません。"pnpm run build:shim" の出力を確認してください。`,
        `${name} is not a valid JAR/ZIP archive. Check the output of "pnpm run build:shim".`,
      ),
    );
  }
  return bytes;
}

/**
 * CheerpJ 5.0's built-in CheerpJDataFolder ("/str/") only supports flat files directly
 * under "/str/<name>". Upgrading its mountOps & inodeOps in place preserves `instanceof
 * CheerpJDataFolder` while enabling full nested paths like `/str/jars/client.jar` and
 * `/str/assets/objects/<hh>/<hash>`.
 */
const LAZY_RAM_CACHE_LIMIT_BYTES = 256 * 1024;

function upgradeStrMountForDirectories(): StrMountHandle {
  const mounts = globalThis.cheerpjFSMounts;
  const FileDataCtor = globalThis.CheerpJFileData;
  const strMount = mounts?.find((m) => m.mountPoint === '/str/');

  if (!strMount || !FileDataCtor) {
    if (typeof globalThis.cheerpOSAddStringFile !== 'function') {
      throw new Error(L('CheerpOS VFS (/str/) が初期化されていません。', 'CheerpOS VFS (/str/) is not initialized.'));
    }
    const mountFile = (fullPath: string, data: Uint8Array): void => {
      globalThis.cheerpOSAddStringFile!(fullPath, data);
    };
    return {
      mountFile,
      mountLazyFile(fullPath, lazy) {
        void getCachedFile(lazy.sha1).then(async (cached) => {
          const bytes =
            cached && (!lazy.size || cached.bytes.byteLength === lazy.size)
              ? new Uint8Array(cached.bytes)
              : await fetchAndCacheResourceObject(lazy.sha1, lazy.size || undefined);
          mountFile(fullPath, bytes);
        });
      },
      ensureDir() {},
    };
  }

  const inflightLazyReads = new Map<string, Promise<Uint8Array | null>>();
  const loadLazyFileBytes = (path: string, lazy: LazyStrFileMeta): Promise<Uint8Array | null> => {
    const existing = inflightLazyReads.get(path);
    if (existing) return existing;

    const promise = (async (): Promise<Uint8Array | null> => {
      try {
        const cached = await getCachedFile(lazy.sha1);
        if (cached && (!lazy.size || cached.bytes.byteLength === lazy.size)) {
          return new Uint8Array(cached.bytes);
        }
        return await fetchAndCacheResourceObject(lazy.sha1, lazy.size || undefined);
      } catch {
        return null;
      } finally {
        inflightLazyReads.delete(path);
      }
    })();

    inflightLazyReads.set(path, promise);
    return promise;
  };

  if (!strMount.__minewebDirTree) {
    const dirTree = new Map<string, { inodeId: number; children: Set<string> }>();
    dirTree.set('', { inodeId: 1, children: new Set<string>() });

    // Preserve any existing flat entries in /str/
    for (const key of Object.keys(strMount.files)) {
      if (key.startsWith('/') && key.indexOf('/', 1) === -1) {
        dirTree.get('')!.children.add(key.slice(1));
      }
    }

    strMount.__minewebDirTree = dirTree;

    strMount.mountOps = {
      statAsync(mp, path, fileRef, cb) {
        const dir = dirTree.get(path);
        if (dir) {
          fileRef.permType = FileDataCtor.S_IFDIR | 0o555;
          fileRef.inodeId = dir.inodeId;
          cb();
          return;
        }
        if (Object.prototype.hasOwnProperty.call(mp.files, path)) {
          const file = mp.files[path];
          fileRef.fileLength = file.data ? file.data.length : file.lazy ? file.lazy.size : 0;
          fileRef.permType = FileDataCtor.S_IFREG | 0o444;
          fileRef.inodeId = file.inodeId;
        } else {
          fileRef.permType = 0;
        }
        cb();
      },
      listAsync(mp, path, fileRef, cb) {
        const dir = dirTree.get(path);
        if (!dir) {
          cb();
          return;
        }
        for (const child of dir.children) {
          fileRef.push(child);
        }
        // Also include any flat files added externally via cheerpOSAddStringFile("/str/x")
        if (path === '') {
          for (const key of Object.keys(mp.files)) {
            if (key.startsWith('/') && key.indexOf('/', 1) === -1) {
              const name = key.slice(1);
              if (!dir.children.has(name)) {
                fileRef.push(name);
              }
            }
          }
        }
        cb();
      },
      makeFileData(mp, path, _mode, _uid, _gid, cb) {
        const dir = dirTree.get(path);
        if (dir) {
          const fd = new FileDataCtor(
            mp,
            path,
            0,
            dir.inodeId | 0,
            FileDataCtor.S_IFDIR | 0o777,
            0,
            0,
            0,
          );
          fd.mount = mp.inodeOps;
          cb(fd);
          return;
        }
        if (!Object.prototype.hasOwnProperty.call(mp.files, path)) {
          cb(null);
          return;
        }
        const entry = mp.files[path];
        if (entry.data) {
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
          return;
        }
        const lazy = entry.lazy;
        if (!lazy) {
          cb(null);
          return;
        }
        void loadLazyFileBytes(path, lazy).then(
          (bytes) => {
            if (!bytes) {
              cb(null);
              return;
            }
            if (bytes.byteLength <= LAZY_RAM_CACHE_LIMIT_BYTES) {
              entry.data = bytes;
            }
            const fd = new FileDataCtor(
              mp,
              path,
              bytes.length | 0,
              entry.inodeId | 0,
              FileDataCtor.S_IFREG | 0o444,
              0,
              0,
              0,
            );
            fd.mount = mp.inodeOps;
            fd.data = bytes;
            cb(fd);
          },
          () => {
            cb(null);
          },
        );
      },
      createDirAsync: null,
      renameAsync: null,
      linkAsync: null,
      unlinkAsync: null,
    };

    strMount.inodeOps = {
      readAsync(fileData, fileOffset, buf, off, len, _flags, cb) {
        const src = fileData.data;
        if (!src) {
          cb(0);
          return;
        }
        const remaining = src.length - fileOffset;
        const toRead = Math.min(len, Math.max(0, remaining));
        if (toRead === 0) {
          cb(0);
          return;
        }
        if (buf instanceof Uint8Array || ArrayBuffer.isView(buf)) {
          const target = buf as Uint8Array;
          target.set(src.subarray(fileOffset, fileOffset + toRead), off >>> 0);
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

  const ensureParentDirs = (relPath: string): void => {
    const parts = relPath.split('/').filter(Boolean);
    if (parts.length === 0) return;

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
    dirTree.get(currentDir)!.children.add(parts[parts.length - 1]);
  };

  const registerStrEntry = (
    fullPath: string,
    record: { data?: Uint8Array; lazy?: LazyStrFileMeta },
  ): void => {
    if (!fullPath.startsWith('/str/')) {
      throw new Error(`Unsupported VFS path (expected /str/...): ${fullPath}`);
    }
    const relPath = fullPath.slice('/str'.length); // starts with '/'
    ensureParentDirs(relPath);
    const inodeId = strMount.lastInode | 0;
    strMount.lastInode = (strMount.lastInode + 1) | 0;
    strMount.files[relPath] = { inodeId, ...record };
    strMount.clearCached(relPath);
  };

  return {
    mountFile(fullPath: string, data: Uint8Array): void {
      registerStrEntry(fullPath, { data });
    },
    mountLazyFile(fullPath: string, lazy: LazyStrFileMeta): void {
      registerStrEntry(fullPath, { lazy });
    },
    ensureDir(fullPath: string): void {
      if (!fullPath.startsWith('/str/')) {
        throw new Error(`Unsupported VFS path (expected /str/...): ${fullPath}`);
      }
      const relPath = fullPath.slice('/str'.length);
      const parts = relPath.split('/').filter(Boolean);
      let currentDir = '';
      for (const seg of parts) {
        dirTree.get(currentDir)!.children.add(seg);
        const nextDir = `${currentDir}/${seg}`;
        if (!dirTree.has(nextDir)) {
          const dirInode = strMount.lastInode | 0;
          strMount.lastInode = (strMount.lastInode + 1) | 0;
          dirTree.set(nextDir, { inodeId: dirInode, children: new Set<string>() });
        }
        currentDir = nextDir;
      }
    },
  };
}

function yieldToBrowser(): Promise<void> {
  return new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
}

/**
 * Execute CheerpJ 5.0 + Minecraft 26.4 runtime on the calling thread (either Main Thread
 * fallback or Dedicated Game Worker with OffscreenCanvas).
 */
export async function runMinecraftRuntime(
  options: RuntimeLaunchOptions,
): Promise<{ exitCode: number }> {
  if (cheerpjInitialized) {
    throw new Error(
      L(
        'CheerpJ 5.0 JVM はページセッションにつき 1 回のみ初期化できます。再起動するにはページをリロードしてください。',
        'CheerpJ 5.0 JVM can only be initialized once per page session. Reload the page to launch again.',
      ),
    );
  }

  const { bundle, auth, canvas, launchWidth, launchHeight, inputBridge, audioBridge, computePool, callbacks } = options;
  if (typeof window !== 'undefined') {
    (globalThis as unknown as { __mwExtensionFetch?: typeof extensionFetch }).__mwExtensionFetch =
      extensionFetch;
  }

  const log = (level: 'info' | 'warn' | 'error', message: string): void => {
    callbacks?.onLog?.({
      timestamp: Date.now(),
      level,
      source: 'launcher',
      message,
    });
  };

  const setStage = (stage: BootStage, detail: string): void => {
    callbacks?.onStage?.(stage, detail);
    log('info', `[${stage}] ${detail}`);
  };

  const graphicsPref = options.graphicsBackend ?? getStoredGraphicsBackend();
  let activeCanvas: HTMLCanvasElement | OffscreenCanvas = canvas;
  let webGpuSession: WebGpuSession | null = null;
  let webGpuWorker: WebGpuWorkerHandle | null = null;
  let gl: WebGL2RenderingContext | null = null;
  let resolvedGraphics: ResolvedGraphicsBackend = 'webgl2';

  const hostCallbacks: MineWebCanvasHost = {
    canvas: activeCanvas,
    getGl: () => gl,
    getWebGpu: () => webGpuSession,
    inputBridge,
    audioBridge,
    computePool,
    onStats: callbacks?.onStats,
    onLog: (level, msg) => {
      callbacks?.onLog?.({
        timestamp: Date.now(),
        level,
        source: 'native',
        message: msg,
      });
    },
    onWindowTitle: callbacks?.onWindowTitle,
    onPointerLockChange: callbacks?.onPointerLockChange,
    onFrameSwapped: callbacks?.onFrameSwapped,
    onDiagnostics: callbacks?.onDiagnostics,
    onOpenFileManager: callbacks?.onOpenFileManager,
    onVfsBridgeReady: callbacks?.onVfsBridgeReady,
    onGamepadChange: callbacks?.onGamepadChange,
  };

  if (graphicsPref === 'auto' || graphicsPref === 'webgpu') {
    if (
      typeof document === 'undefined' &&
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      activeCanvas instanceof OffscreenCanvas
    ) {
      webGpuWorker = await initWebGpuRenderWorker(activeCanvas, hostCallbacks);
      if (webGpuWorker) {
        resolvedGraphics = 'webgpu';
        // Avoid reading/mutating transferred OffscreenCanvas dimensions in sdl.ts
        let virtualW = launchWidth;
        let virtualH = launchHeight;
        activeCanvas = {
          get width() {
            return inputBridge?.getMetrics().bufferWidth || virtualW;
          },
          set width(v: number) {
            virtualW = v | 0;
            inputBridge?.setCanvasBufferSize(virtualW, virtualH);
          },
          get height() {
            return inputBridge?.getMetrics().bufferHeight || virtualH;
          },
          set height(v: number) {
            virtualH = v | 0;
            inputBridge?.setCanvasBufferSize(virtualW, virtualH);
          },
        } as unknown as OffscreenCanvas;
        hostCallbacks.canvas = activeCanvas;
        hostCallbacks.webGpuOverrideNatives = webGpuWorker.natives;
        log('info', `[WebGPU] Dedicated Render Worker active (${webGpuWorker.caps.adapterName})`);
      }
    }
    if (!webGpuWorker) {
      webGpuSession = await initWebGpuSession(activeCanvas);
      if (webGpuSession) {
        resolvedGraphics = 'webgpu';
      } else if (graphicsPref === 'webgpu') {
        throw new Error(
          L(
            'WebGPU コンテキストを初期化できませんでした。WebGPU 対応ブラウザで起動するか、描画APIを「Auto」または「WebGL2」に変更してください。',
            'Failed to initialize WebGPU context. Use a WebGPU-capable browser or switch Graphics API to "Auto" or "WebGL2".',
          ),
        );
      } else {
        log('info', L('WebGPU が利用できないため WebGL2 へフォールバックします。', 'WebGPU unavailable; falling back to WebGL2.'));
      }
    }
  }

  if (resolvedGraphics === 'webgl2') {
    const glOpts: WebGLContextAttributes = {
      alpha: false,
      depth: true,
      stencil: true,
      antialias: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    gl = activeCanvas.getContext('webgl2', glOpts) as WebGL2RenderingContext | null;
    if (
      !gl &&
      graphicsPref === 'auto' &&
      typeof HTMLCanvasElement !== 'undefined' &&
      activeCanvas instanceof HTMLCanvasElement
    ) {
      const fresh = activeCanvas.cloneNode(false) as HTMLCanvasElement;
      fresh.width = activeCanvas.width;
      fresh.height = activeCanvas.height;
      activeCanvas.replaceWith(fresh);
      activeCanvas = fresh;
      gl = activeCanvas.getContext('webgl2', glOpts) as WebGL2RenderingContext | null;
    }
    if (!gl) {
      throw new Error(
        L(
          'WebGL2 コンテキストを初期化できませんでした。ブラウザのハードウェアアクセラレーションが有効か確認してください。',
          'Failed to initialize WebGL2 context. Please ensure hardware acceleration is enabled in your browser.',
        ),
      );
    }
  }

  const isFabric = options.loader === 'fabric' && Boolean(options.fabric);
  setStage('loading-runtime', L('CheerpJ 5.0 と lwjgl-web-shim.jar を準備中...', 'Preparing CheerpJ 5.0 and lwjgl-web-shim.jar...'));
  const [, shimBytes, gameShimBytes, compatFabricBytes, compatVanillaBytes, webgpuJarBytes] = await Promise.all([
    ensureCheerpJLoader(callbacks?.onLog),
    fetchPublicJar(LWJGL_SHIM_JAR_URL, 'lwjgl-web-shim.jar'),
    isFabric ? fetchPublicJar(GAME_SHIM_JAR_URL, 'mineweb-game-shim.jar') : Promise.resolve(null),
    isFabric ? fetchPublicJar(COMPAT_FABRIC_JAR_URL, 'mineweb-compat-fabric.jar') : Promise.resolve(null),
    !isFabric ? fetchPublicJar(COMPAT_VANILLA_JAR_URL, 'mineweb-compat-vanilla.jar') : Promise.resolve(null),
    resolvedGraphics === 'webgpu'
      ? fetchPublicJar(
          isFabric ? WEBGPU_FABRIC_JAR_URL : WEBGPU_SHIM_JAR_URL,
          isFabric ? 'mineweb-webgpu-fabric.jar' : 'mineweb-webgpu-shim.jar',
        )
      : Promise.resolve(null),
    resolvedGraphics === 'webgl2' ? preloadShaderCache() : Promise.resolve(),
  ]);

  setStage(
    'fetching-shim',
    L(
      `lwjgl-web-shim.jar 取得完了 (${shimBytes.byteLength.toLocaleString()} bytes)`,
      `Fetched lwjgl-web-shim.jar (${shimBytes.byteLength.toLocaleString()} bytes)`,
    ),
  );

  hostCallbacks.canvas = activeCanvas;
  const natives = createAllWebNatives(hostCallbacks);

  setStage('init-jvm', L('CheerpJ 5.0 (Java 25) JVM を初期化中...', 'Initializing CheerpJ 5.0 (Java 25) JVM...'));
  installCheerpJJitOverflowGuard(
    (name, len) => {
      const msg = L(
        `CheerpJ JIT uint8 register overflow 検出 (${name}, ${len.toLocaleString()} bytes) -> インタプリタ実行へフォールバック`,
        `CheerpJ JIT uint8 register overflow detected (${name}, ${len.toLocaleString()} bytes) -> falling back to interpreter`,
      );
      console.info(msg);
      log('info', msg);
    },
    (count) => {
      if (count <= 3 || count % 5 === 0) {
        const msg = L(
          `CheerpJ JIT inlined try/catch SyntaxError 自動修復累計: ${count}`,
          `CheerpJ JIT inlined try/catch SyntaxError auto-repaired total: ${count}`,
        );
        console.info(msg);
        log('info', msg);
      }
    },
  );
  const fabricBundle = isFabric ? options.fabric! : null;
  const modJars = isFabric ? (options.mods ?? []) : [];
  const targetMainClass = fabricBundle?.mainClass || bundle.mainClass || 'net.minecraft.client.main.Main';

  const shimVfsPath = '/str/jars/lwjgl-web-shim.jar';
  const mojangLwjglVfsPaths = bundle.libraries
    .filter((lib) => lib.name.startsWith('org.lwjgl:'))
    .map((lib) => `/str/jars/${lib.vfsName}`);
  const fabricSystemLibraries = [shimVfsPath, ...mojangLwjglVfsPaths];

  // CRITICAL: Do NOT set org.lwjgl.system.SharedLibraryExtractPath, jna.tmpdir, or io.netty.native.workdir.
  // Leaving them unset ensures NativeLibrariesBootstrap.createAndCheckDirectory skips FileChannel.tryLock.
  const javaProperties = [
    'java.awt.headless=true',
    'io.netty.noUnsafe=true',
    'io.netty.noNative=true',
    'minecraft.launcher.brand=mineweb',
    'minecraft.launcher.version=26.4',
    'log4j.configurationFile=/str/log4j2-mineweb.xml',
    'log4j2.disableJmx=true',
    'oshi.properties.file=/str/os/oshi.properties',
    'oshi.os.linux.allowudev=false',
    'java.nio.file.spi.DefaultFileSystemProvider=org.lwjgl.system.MineWebFileSystemProvider',
    'java.nio.channels.spi.SelectorProvider=org.lwjgl.system.MineWebSelectorProvider',
    'max.bg.threads=2',
    `mineweb.mainClass=${targetMainClass}`,
    `mineweb.graphicsBackend=${resolvedGraphics}`,
  ];

  if (fabricBundle) {
    javaProperties.push(
      `fabric.systemLibraries=${fabricSystemLibraries.join(':')}`,
      'fabric.modsFolder=/str/mods',
      'fabric.noGui=true',
      'fabric.gameJarPath.client=/str/jars/client.jar',
      `fabric.gameVersion=${bundle.versionId}`,
      ...fabricBundle.jvmProperties,
    );
    if (resolvedGraphics === 'webgpu') {
      javaProperties.push('fabric.addMods=/str/jars/mineweb-webgpu-fabric.jar');
    }
  }

  const quickPlay = options.network?.serverAddress
    ? resolveQuickPlayTarget(options.network.serverAddress)
    : null;

  configureMineWebNet({
    proxyMode: options.network?.proxyMode ?? 'direct',
    proxyUrl: options.network?.proxyUrl ?? '',
    proxyToken: options.network?.proxyToken,
    quickPlayServer: options.network?.serverAddress,
    authMode: auth.mode,
    onLog: (level, msg) => log(level, msg),
  });
  (globalThis as unknown as { __mwFetchJavaHttp?: typeof fetchJavaHttp }).__mwFetchJavaHttp =
    fetchJavaHttp;
  (globalThis as unknown as { __mwCreateAes128Cfb8?: typeof createAes128Cfb8 }).__mwCreateAes128Cfb8 =
    createAes128Cfb8;

  await globalThis.cheerpjInit!({
    version: 25,
    javaProperties,
    natives,
  });
  cheerpjInitialized = true;

  if (typeof globalThis.cheerpjRunMain !== 'function') {
    throw new Error(
      L(
        'CheerpJ 初期化後に cheerpjRunMain が見つかりませんでした。',
        'cheerpjRunMain was not found after CheerpJ initialization.',
      ),
    );
  }

  setStage(
    'mounting-vfs',
    L(
      'CheerpOS 仮想ファイルシステム (/str/) に JAR とアセットをマウント中...',
      'Mounting JARs and assets to CheerpOS VFS (/str/)...',
    ),
  );
  const { mountFile, mountLazyFile, ensureDir } = upgradeStrMountForDirectories();
  hostCallbacks.mountVfsFile = mountFile;

  mountFile('/str/log4j2-mineweb.xml', new TextEncoder().encode(MINEWEB_LOG4J2_XML));

  // Virtual Linux procfs/sysfs/etc for OSHI so SystemReport & F3 display real browser hardware info cleanly.
  {
    const enc = new TextEncoder();
    const mountText = (p: string, s: string) => mountFile(p, enc.encode(s));
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const cpuCount = Math.max(1, Math.min(64, Number(nav?.hardwareConcurrency) || 4));
    const memGiB = Math.max(
      2,
      Math.min(64, Number((nav as { deviceMemory?: number } | undefined)?.deviceMemory) || 4),
    );
    const memKB = Math.round(memGiB * 1024 * 1024);
    const ua = nav?.userAgent ?? '';
    const platTag = /Mac OS X|Macintosh/i.test(ua)
      ? 'macOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /CrOS/i.test(ua)
          ? 'ChromeOS'
          : /Android/i.test(ua)
            ? 'Android'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Browser';
    const cpuModel = `WebAssembly CPU (${platTag})`;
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
          `model name\t: ${cpuModel}`,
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
    mountText('/str/os/proc/version', `Linux version 6.0.0-mineweb (${platTag}) (WebAssembly CheerpJ 5.0) #1 SMP\n`);
    mountText('/str/os/proc/uptime', '60.00 60.00\n');
    mountText('/str/os/proc/self/stat', '1 (minecraft) R 0 1 1 0 -1 4194304 0 0 0 0 10 5 0 0 20 0 1 0 1 2147483648 262144 18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0\n');
    mountText('/str/os/proc/self/status', 'Name:\tminecraft\nState:\tR (running)\nPid:\t1\nPPid:\t0\nUid:\t1000\t1000\t1000\t1000\nGid:\t1000\t1000\t1000\t1000\nVmSize:\t2097152 kB\nVmRSS:\t1048576 kB\nThreads:\t4\n');
    mountText('/str/os/proc/self/cmdline', 'minecraft\0');
    mountText('/str/os/proc/self/cgroup', '0::/\n');
    mountText('/str/os/sys/devices/system/cpu/present', `${rangeStr}\n`);
    mountText('/str/os/sys/devices/system/cpu/online', `${rangeStr}\n`);
    mountText('/str/os/sys/devices/system/cpu/possible', `${rangeStr}\n`);
    mountText(
      '/str/os/etc/os-release',
      `NAME="MonaLauncher Web"\nVERSION="26.4 (${platTag})"\nID=mineweb\nVERSION_ID="26.4"\nPRETTY_NAME="MonaLauncher Web (${platTag})"\n`,
    );
    mountText(
      '/str/os/etc/lsb-release',
      `DISTRIB_ID=MonaLauncher\nDISTRIB_RELEASE=26.4\nDISTRIB_DESCRIPTION="MonaLauncher Web (${platTag})"\n`,
    );
  }

  const classPathEntries: string[] = [];

  // 1. lwjgl-web-shim.jar MUST come FIRST on the classpath
  mountFile(shimVfsPath, shimBytes);
  classPathEntries.push(shimVfsPath);

  // 2. Fabric Loader + ASM + Mixin jars (before client.jar and Mojang libs so Fabric ASM wins)
  if (fabricBundle) {
    for (const lib of fabricBundle.libraries) {
      const libVfsPath = `/str/jars/${lib.vfsName}`;
      mountFile(libVfsPath, lib.bytes);
      classPathEntries.push(libVfsPath);
    }
  }

  // 2a. Vanilla browser compat overrides (MUST come before client.jar)
  if (!fabricBundle && compatVanillaBytes) {
    const compatVanillaVfsPath = '/str/jars/mineweb-compat-vanilla.jar';
    mountFile(compatVanillaVfsPath, compatVanillaBytes);
    classPathEntries.push(compatVanillaVfsPath);
  }

  // 2b. Vanilla WebGPU VulkanBackend override (MUST come before client.jar)
  if (!fabricBundle && resolvedGraphics === 'webgpu' && webgpuJarBytes) {
    const webgpuVfsPath = '/str/jars/mineweb-webgpu-shim.jar';
    mountFile(webgpuVfsPath, webgpuJarBytes);
    classPathEntries.push(webgpuVfsPath);
  }

  // 3. Mojang client.jar
  const clientVfsPath = '/str/jars/client.jar';
  mountFile(clientVfsPath, bundle.clientJar.bytes);
  classPathEntries.push(clientVfsPath);

  // 3b. Game-layer browser shims (e.g. oshi.util.ExecutingCommand) for Fabric KnotClassLoader
  if (fabricBundle && gameShimBytes) {
    const gameShimVfsPath = '/str/jars/mineweb-game-shim.jar';
    mountFile(gameShimVfsPath, gameShimBytes);
    classPathEntries.push(gameShimVfsPath);
  }

  // 4. Pure-Java libraries + fallback LWJGL jars
  for (const lib of bundle.libraries) {
    const libVfsPath = `/str/jars/${lib.vfsName}`;
    mountFile(libVfsPath, lib.bytes);
    classPathEntries.push(libVfsPath);
  }

  // 5. Fabric /str/mods directory, compat/WebGPU mixin mod JARs, and enabled Mod JARs
  if (fabricBundle) {
    ensureDir('/str/mods');
    if (compatFabricBytes) {
      mountFile('/str/mods/mineweb-compat-fabric.jar', compatFabricBytes);
    }
    if (resolvedGraphics === 'webgpu' && webgpuJarBytes) {
      mountFile('/str/jars/mineweb-webgpu-fabric.jar', webgpuJarBytes);
    }
    const usedNames = new Set<string>();
    for (let i = 0; i < modJars.length; i++) {
      const mod = modJars[i];
      let fileName = mod.fileName.endsWith('.jar') ? mod.fileName : `${mod.fileName}.jar`;
      if (usedNames.has(fileName)) {
        fileName = `${fileName.slice(0, -4)}-${i}.jar`;
      }
      usedNames.add(fileName);
      mountFile(`/str/mods/${fileName}`, mod.bytes);
    }
  }

  // 4. Asset index JSON (34.json)
  const indexVfsPath = `/str/assets/indexes/${bundle.assetIndexId}.json`;
  mountFile(indexVfsPath, bundle.assetIndexBytes);

  // 5. Asset objects (/str/assets/objects/<hh>/<hash>)
  let lazyAssets = 0;
  let eagerAssets = 0;
  for (let i = 0; i < bundle.assets.length; i++) {
    const asset = bundle.assets[i];
    const hh = asset.hash.slice(0, 2);
    const vfsPath = `/str/assets/objects/${hh}/${asset.hash}`;
    if (asset.bytes && !asset.lazyInCache) {
      mountFile(vfsPath, asset.bytes);
      eagerAssets++;
    } else {
      mountLazyFile(vfsPath, {
        sha1: asset.hash,
        size: asset.size,
        key: `assets/objects/${hh}/${asset.hash}`,
      });
      lazyAssets++;
    }
    if ((i + 1) % 1000 === 0) {
      setStage(
        'mounting-vfs',
        L(
          `アセットを VFS にマウント中 (${i + 1} / ${bundle.assets.length})...`,
          `Mounting assets to VFS (${i + 1} / ${bundle.assets.length})...`,
        ),
      );
      await yieldToBrowser();
    }
  }

  const classPath = classPathEntries.join(':');
  const entryClass = 'org.lwjgl.system.MineWebLauncher';

  const args: string[] = [
    '--username',
    auth.username,
    '--version',
    bundle.versionId,
    '--gameDir',
    '/files/.minecraft',
    '--assetsDir',
    '/str/assets',
    '--assetIndex',
    bundle.assetIndexId,
    '--uuid',
    auth.uuid,
    '--accessToken',
    auth.accessToken,
    '--versionType',
    bundle.versionType || 'release',
    '--width',
    String(launchWidth),
    '--height',
    String(launchHeight),
    '--graphicsBackend',
    resolvedGraphics === 'webgpu' ? 'vulkan' : 'opengl',
  ];

  if (auth.mode === 'demo') {
    args.push('--demo');
  } else if (auth.mode === 'offline') {
    args.push('--offlineDeveloperMode');
  }
  if (auth.xuid) {
    args.push('--xuid', auth.xuid);
  }
  const serverAddr = quickPlay?.mcArg || options.network?.serverAddress?.trim();
  if (serverAddr && auth.mode !== 'demo') {
    args.push('--quickPlayMultiplayer', serverAddr);
  }

  const redactedArgs = args.map((val, idx) =>
    idx > 0 && args[idx - 1] === '--accessToken' ? '***' : val,
  );
  const computeStats = computePool?.getStats();
  log(
    'info',
    `Execution: ${inputBridge ? 'worker' : 'main'}, crossOriginIsolated=${Boolean((globalThis as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated)}, Storage: ${getActiveCacheBackend()}, ComputePool: workers=${computeStats?.workerCount ?? 0}, sab=${computeStats?.sabReady ?? false}`,
  );
  log(
    'info',
    `Graphics backend: ${resolvedGraphics} (requested: ${graphicsPref}${webGpuWorker ? `, adapter: ${webGpuWorker.caps.adapterName} [renderWorker]` : webGpuSession ? `, adapter: ${webGpuSession.adapterName}` : ''})`,
  );
  log(
    'info',
    fabricBundle
      ? `Loader: fabric (${fabricBundle.loaderVersion}), Mods mounted: ${modJars.length}`
      : 'Loader: vanilla',
  );
  log(
    'info',
    `Classpath JARs: ${classPathEntries.length} (lwjgl-web-shim.jar FIRST), Assets mounted: ${bundle.assets.length} (lazy: ${lazyAssets}, eager: ${eagerAssets})`,
  );
  log('info', `Main: ${targetMainClass} ${redactedArgs.join(' ')}`);

  setStage('starting-main', L(`${targetMainClass} を起動中...`, `Starting ${targetMainClass}...`));
  try {
    const exitCode = await globalThis.cheerpjRunMain(entryClass, classPath, ...args);

    setStage(
      'exited',
      L(
        `JVM プロセスが終了しました (exit code: ${exitCode})`,
        `JVM process exited (exit code: ${exitCode})`,
      ),
    );
    return { exitCode };
  } finally {
    webGpuWorker?.terminate();
  }
}

export async function launchMinecraft263(
  options: LaunchOptions,
): Promise<{ exitCode: number }> {
  if (!isEulaAccepted()) {
    throw new Error(
      L(
        'Minecraft EULA に同意していないため起動できません。',
        'Cannot launch without accepting the Minecraft EULA.',
      ),
    );
  }

  if (cheerpjInitialized) {
    throw new Error(
      L(
        'CheerpJ 5.0 JVM はページセッションにつき 1 回のみ初期化できます。再起動するにはページをリロードしてください。',
        'CheerpJ 5.0 JVM can only be initialized once per page session. Reload the page to launch again.',
      ),
    );
  }

  const { canvas, width, height, callbacks } = options;

  // Ensure canvas is mounted in DOM and has non-zero dimensions BEFORE JVM startup / transferControlToOffscreen
  if (!canvas.isConnected) {
    throw new Error(
      L(
        '<canvas id="mc-canvas"> が DOM に接続されていません。',
        '<canvas id="mc-canvas"> is not connected to the DOM.',
      ),
    );
  }
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    throw new Error(
      L(
        '<canvas id="mc-canvas"> の表示サイズが 0 です。ゲームビューを表示してから起動してください。',
        '<canvas id="mc-canvas"> has zero visible size. Show the game view before launching.',
      ),
    );
  }
  const dpr = getEffectiveDpr();
  const launchWidth =
    rect.width > 0 ? Math.max(320, Math.round(rect.width * dpr)) : Math.max(320, width || 854);
  const launchHeight =
    rect.height > 0 ? Math.max(240, Math.round(rect.height * dpr)) : Math.max(240, height || 480);
  if (canvas.width !== launchWidth || canvas.height !== launchHeight) {
    canvas.width = launchWidth;
    canvas.height = launchHeight;
  }

  const execPref = options.executionMode ?? getStoredExecutionMode();
  const workerSupported = isGameWorkerSupported();
  if (execPref === 'worker' && !workerSupported) {
    throw new Error(
      L(
        'Dedicated Worker (OffscreenCanvas) がこのブラウザでサポートされていません。実行モードを「Auto」または「Main Thread」に変更してください。',
        'Dedicated Worker (OffscreenCanvas) is not supported in this browser. Switch Execution Mode to "Auto" or "Main Thread".',
      ),
    );
  }

  const useWorker = (execPref === 'auto' || execPref === 'worker') && workerSupported;
  const g = globalThis as unknown as {
    __mwExecutionMode?: string;
    __mwWorkerDiag?: Partial<WorkerDiagnostics>;
    __mwWebGpuErrors?: number;
    __mwWebGpuErrorLogs?: string[];
    __mwOpfsEnabled?: boolean;
    __mwComputeStats?: {
      workerCount: number;
      sabReady: boolean;
      imagesDecoded: number;
      shadersTranslated: number;
    };
  };

  if (!useWorker) {
    g.__mwExecutionMode = 'main';
    return await runMinecraftRuntime({
      bundle: options.bundle,
      loader: options.loader,
      graphicsBackend: options.graphicsBackend ?? getStoredGraphicsBackend(),
      fabric: options.fabric,
      mods: options.mods,
      auth: options.auth,
      network: options.network,
      canvas,
      launchWidth,
      launchHeight,
      callbacks,
    });
  }

  cheerpjInitialized = true;
  g.__mwExecutionMode = 'worker';
  callbacks?.onStage?.(
    'loading-runtime',
    L(
      'Dedicated Game Worker (OffscreenCanvas) を起動中...',
      'Starting Dedicated Game Worker (OffscreenCanvas)...',
    ),
  );

  const initialMetrics = getCanvasMetricsSnapshot(canvas, {
    width: launchWidth,
    height: launchHeight,
  });
  const offscreenCanvas = canvas.transferControlToOffscreen();
  options.onCanvasTransferred?.();

  const worker = new Worker(new URL('../workers/gameWorker.ts', import.meta.url), {
    type: 'module',
  });
  const inputHost = attachMainInputHost(canvas, worker, {
    onOpenFileManager: callbacks?.onOpenFileManager,
    onGamepadChange: callbacks?.onGamepadChange,
  });
  const audioHost = createMainAudioHost(worker);
  // Pre-warm AudioContext during the Launch button click gesture so Web Audio starts
  // unlocked and survives later asynchronous alcOpenDevice / resource-pack reloads.
  audioHost.warmUp();

  let nextWorkerVfsId = 1;
  const pendingWorkerVfs = new Map<
    number,
    {
      resolve: (msg: Extract<WorkerToMainMessage, { type: 'vfsRes' }>) => void;
      reject: (err: Error) => void;
    }
  >();
  const sendWorkerVfs = (
    op: VfsOp,
    path: string,
    data?: Uint8Array,
  ): Promise<Extract<WorkerToMainMessage, { type: 'vfsRes' }>> =>
    new Promise((resolve, reject) => {
      const id = nextWorkerVfsId++;
      pendingWorkerVfs.set(id, { resolve, reject });
      const copy = data ? data.slice() : undefined;
      worker.postMessage(
        { type: 'vfsReq', id, op, path, data: copy },
        copy && copy.byteLength > 0 ? [copy.buffer] : [],
      );
    });

  const workerVfsBridge: VfsBridge = {
    async list(path: string) {
      const res = await sendWorkerVfs('list', path);
      return { path: res.path ?? '/files/.minecraft', entries: (res.entries ?? []) as VfsEntry[] };
    },
    async read(path: string) {
      const res = await sendWorkerVfs('read', path);
      return { name: res.name ?? 'download', data: res.data ?? new Uint8Array(0) };
    },
    async write(path: string, data: Uint8Array) {
      await sendWorkerVfs('write', path, data);
    },
    async delete(path: string) {
      await sendWorkerVfs('delete', path);
    },
    async mkdir(path: string) {
      await sendWorkerVfs('mkdir', path);
    },
  };
  callbacks?.onVfsBridgeReady?.(workerVfsBridge);

  try {
    return await new Promise<{ exitCode: number }>((resolve, reject) => {
      let settled = false;

      worker.onmessage = (ev: MessageEvent<WorkerToMainMessage>) => {
        const msg = ev.data;
        if (!msg || typeof msg !== 'object') return;
        if (inputHost.handleControlMessage(msg)) return;

        switch (msg.type) {
          case 'vfsRes': {
            const p = pendingWorkerVfs.get(msg.id);
            if (p) {
              pendingWorkerVfs.delete(msg.id);
              if (msg.ok) {
                p.resolve(msg);
              } else {
                p.reject(new Error(msg.error || 'VFS request failed'));
              }
            }
            break;
          }
          case 'audio':
            audioHost.handleCommand(msg.command);
            break;
          case 'audioBatch':
            for (const cmd of msg.commands) {
              audioHost.handleCommand(cmd);
            }
            break;
          case 'extFetch':
            void extensionFetchRaw(msg.url, {
              method: msg.method,
              headers: msg.headers,
              rawBodyBytes: msg.body,
            }).then(
              (res) => {
                if (settled) return;
                const transferBody =
                  res.body.byteOffset === 0 &&
                  res.body.byteLength === res.body.buffer.byteLength &&
                  res.body.buffer instanceof ArrayBuffer
                    ? res.body
                    : res.body.slice();
                worker.postMessage(
                  {
                    type: 'extFetchResult',
                    id: msg.id,
                    ok: true,
                    status: res.status,
                    statusText: res.statusText,
                    headers: res.headers,
                    body: transferBody,
                  },
                  transferBody.byteLength > 0 ? [transferBody.buffer] : [],
                );
              },
              (err) => {
                if (settled) return;
                worker.postMessage({
                  type: 'extFetchResult',
                  id: msg.id,
                  ok: false,
                  error: err instanceof Error ? err.message : String(err),
                });
              },
            );
            break;
          case 'stage':
            callbacks?.onStage?.(msg.stage, msg.detail);
            break;
          case 'stats':
            callbacks?.onStats?.(msg.stats);
            break;
          case 'log':
            callbacks?.onLog?.(msg.entry);
            break;
          case 'windowTitle':
            callbacks?.onWindowTitle?.(msg.title);
            break;
          case 'pointerLockChange':
            callbacks?.onPointerLockChange?.(msg.locked);
            break;
          case 'frameSwapped':
            callbacks?.onFrameSwapped?.();
            break;
          case 'diagnostics':
            g.__mwWorkerDiag = { ...(g.__mwWorkerDiag ?? {}), ...msg.diag };
            if (msg.diag.webGpuErrors !== undefined) g.__mwWebGpuErrors = msg.diag.webGpuErrors;
            if (msg.diag.webGpuErrorLogs !== undefined) g.__mwWebGpuErrorLogs = msg.diag.webGpuErrorLogs;
            if (msg.diag.opfsEnabled !== undefined) g.__mwOpfsEnabled = msg.diag.opfsEnabled;
            if (msg.diag.computeWorkers !== undefined) {
              g.__mwComputeStats = {
                workerCount: msg.diag.computeWorkers,
                sabReady: Boolean(msg.diag.sabReady),
                imagesDecoded: msg.diag.imagesDecodedInPool ?? 0,
                shadersTranslated: msg.diag.shadersTranslatedInPool ?? 0,
              };
            }
            callbacks?.onDiagnostics?.(msg.diag);
            break;
          case 'exited':
            if (!settled) {
              settled = true;
              resolve({ exitCode: msg.exitCode });
            }
            break;
          case 'error':
            if (!settled) {
              settled = true;
              reject(new Error(msg.message));
            }
            break;
        }
      };

      worker.onerror = (err) => {
        if (!settled) {
          settled = true;
          reject(new Error(err.message || 'Dedicated Game Worker error'));
        }
      };

      worker.onmessageerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Dedicated Game Worker message deserialization error'));
        }
      };

      worker.postMessage(
        {
          type: 'launch',
          config: {
            bundle: options.bundle,
            loader: options.loader,
            graphicsBackend: options.graphicsBackend ?? getStoredGraphicsBackend(),
            fabric: options.fabric,
            mods: options.mods,
            auth: options.auth,
            network: options.network,
            width: launchWidth,
            height: launchHeight,
            offscreenCanvas,
            initialMetrics,
            audioStateSab: audioHost.audioStateSab,
            pageUrlSearch: typeof window !== 'undefined' ? window.location.search : '',
            pageOrigin: typeof window !== 'undefined' ? window.location.origin : '',
            devicePixelRatio: dpr,
            locale: getLocale(),
          },
        },
        [offscreenCanvas],
      );
    });
  } finally {
    inputHost.dispose();
    audioHost.dispose();
    worker.terminate();
  }
}
