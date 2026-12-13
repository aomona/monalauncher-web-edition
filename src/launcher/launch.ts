import { detectBrowserInfo, extensionFetchRaw } from '../extension/bridge';
import { getLocale, L } from '../i18n';
import type { AuthProfile, NetworkSettings } from '../mojang/auth';
import type { MinecraftDownloadBundle } from '../mojang/downloader';
import type { FabricDownloadBundle } from '../mods/fabric';
import type { ModLoaderType, MountedModJar } from '../mods/store';
import type {
  MineWebRuntimeStats,
  VfsBridge,
  VfsEntry,
  VfsOp,
  WorkerDiagnostics,
  WorkerInputEvent,
} from '../natives/contracts';
import { isEulaAccepted } from '../ui/eula';
import { getStoredGraphicsBackend, type GraphicsBackendPreference } from '../ui/graphicsBackend';
import { getEffectiveDpr } from '../ui/renderScale';
import {
  getStoredExecutionMode,
  isGameWorkerSupported,
  type ExecutionModePreference,
} from '../ui/workerMode';
import {
  attachMainInputHost,
  createMainAudioHost,
  getCanvasMetricsSnapshot,
} from '../workers/mainBridge';
import type { WorkerToMainMessage } from '../workers/protocol';
import type { BootStage, LogEntry } from './logCapture';

export interface BootCallbacks {
  onStage?: (stage: BootStage, detail: string) => void;
  onStats?: (stats: Partial<MineWebRuntimeStats>) => void;
  onLog?: (entry: LogEntry) => void;
  onWindowTitle?: (title: string) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onRelativeMouseModeChange?: (enabled: boolean) => void;
  onTextInputChange?: (active: boolean) => void;
  onInputEmitterReady?: (emit: ((event: WorkerInputEvent) => void) | null) => void;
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
  onReplaceCanvas?: (width: number, height: number) => HTMLCanvasElement;
  callbacks?: BootCallbacks;
}

let activeSessionRunning = false;
let mainThreadJvmInitialized = false;

function addTightTransfer(view: Uint8Array | null | undefined, seen: Set<ArrayBuffer>, list: Transferable[]): void {
  if (!view || view.byteLength === 0) return;
  const buf = view.buffer;
  if (!(buf instanceof ArrayBuffer)) return;
  if (view.byteOffset === 0 && view.byteLength === buf.byteLength && !seen.has(buf)) {
    seen.add(buf);
    list.push(buf);
  }
}

function collectLaunchTransferables(
  offscreenCanvas: OffscreenCanvas,
  bundle: MinecraftDownloadBundle,
  fabric?: FabricDownloadBundle | null,
  mods?: MountedModJar[],
): Transferable[] {
  const list: Transferable[] = [offscreenCanvas];
  const seen = new Set<ArrayBuffer>();
  addTightTransfer(bundle.clientJar?.bytes, seen, list);
  addTightTransfer(bundle.assetIndexBytes, seen, list);
  for (const lib of bundle.libraries) {
    addTightTransfer(lib.bytes, seen, list);
  }
  for (const asset of bundle.assets) {
    addTightTransfer(asset.bytes, seen, list);
  }
  if (fabric) {
    for (const lib of fabric.libraries) {
      addTightTransfer(lib.bytes, seen, list);
    }
  }
  if (mods) {
    for (const mod of mods) {
      addTightTransfer(mod.bytes, seen, list);
    }
  }
  return list;
}

/**
 * Lightweight Main-Thread entry point that spawns the Dedicated Game Worker (default)
 * and only dynamically imports the full CheerpJ/WebGPU/WebGL runtime on the rare
 * non-Worker Main-Thread fallback path.
 */
export async function launchMinecraft263(
  options: LaunchOptions,
): Promise<{ exitCode: number; executionMode: 'worker' | 'main' }> {
  if (!isEulaAccepted()) {
    throw new Error(
      L(
        'Minecraft EULA に同意していないため起動できません。',
        'Cannot launch without accepting the Minecraft EULA.',
      ),
    );
  }

  if (activeSessionRunning) {
    throw new Error(
      L(
        'Minecraft はすでに起動中です。',
        'Minecraft is already running.',
      ),
    );
  }

  const { canvas, width, height, callbacks } = options;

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
    if (mainThreadJvmInitialized) {
      throw new Error(
        L(
          'Main Thread モードの CheerpJ 5.0 JVM はページセッションにつき 1 回のみ初期化できます。再起動するにはページをリロードしてください。',
          'Main Thread CheerpJ 5.0 JVM can only be initialized once per page session. Reload the page to launch again.',
        ),
      );
    }
    activeSessionRunning = true;
    mainThreadJvmInitialized = true;
    g.__mwExecutionMode = 'main';
    try {
      const { runMinecraftRuntime } = await import('./boot');
      const res = await runMinecraftRuntime({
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
      return { exitCode: res.exitCode, executionMode: 'main' };
    } finally {
      activeSessionRunning = false;
    }
  }

  activeSessionRunning = true;
  g.__mwExecutionMode = 'worker';
  callbacks?.onStage?.(
    'loading-runtime',
    L(
      'Dedicated Game Worker (OffscreenCanvas) を起動中...',
      'Starting Dedicated Game Worker (OffscreenCanvas)...',
    ),
  );

  let activeDomCanvas = canvas;
  const initialMetrics = getCanvasMetricsSnapshot(activeDomCanvas, {
    width: launchWidth,
    height: launchHeight,
  });
  const offscreenCanvas = activeDomCanvas.transferControlToOffscreen();
  options.onCanvasTransferred?.();

  const worker = new Worker(new URL('../workers/gameWorker.ts', import.meta.url), {
    type: 'module',
  });
  let inputHost = attachMainInputHost(activeDomCanvas, worker, {
    onOpenFileManager: callbacks?.onOpenFileManager,
    onGamepadChange: callbacks?.onGamepadChange,
  });
  let workerTerminated = false;
  const emitWorkerInput = (event: WorkerInputEvent): void => {
    if (!workerTerminated) {
      worker.postMessage({ type: 'input', event });
    }
  };
  callbacks?.onInputEmitterReady?.(emitWorkerInput);
  const audioHost = createMainAudioHost(worker);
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
    const res = await new Promise<{ exitCode: number }>((resolve, reject) => {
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
          case 'relativeMouseMode':
            callbacks?.onRelativeMouseModeChange?.(msg.enabled);
            break;
          case 'textInputChange':
            callbacks?.onTextInputChange?.(msg.active);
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
          case 'requestFreshCanvas': {
            try {
              inputHost.dispose();
              const nextW = Math.max(1, Math.floor(msg.width || launchWidth));
              const nextH = Math.max(1, Math.floor(msg.height || launchHeight));
              if (options.onReplaceCanvas) {
                activeDomCanvas = options.onReplaceCanvas(nextW, nextH);
              } else {
                const fresh = activeDomCanvas.cloneNode(false) as HTMLCanvasElement;
                fresh.width = nextW;
                fresh.height = nextH;
                activeDomCanvas.replaceWith(fresh);
                activeDomCanvas = fresh;
              }
              const freshOffscreen = activeDomCanvas.transferControlToOffscreen();
              options.onCanvasTransferred?.();
              inputHost = attachMainInputHost(activeDomCanvas, worker, {
                onOpenFileManager: callbacks?.onOpenFileManager,
                onGamepadChange: callbacks?.onGamepadChange,
              });
              worker.postMessage(
                { type: 'freshCanvas', id: msg.id, offscreenCanvas: freshOffscreen },
                [freshOffscreen],
              );
            } catch (err) {
              worker.postMessage({
                type: 'freshCanvas',
                id: msg.id,
                offscreenCanvas: null,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            break;
          }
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

      // Zero-copy transfer of ~100MB of JAR/asset ArrayBuffers (eliminates main-thread clone stall & duplicate RAM)
      const transferables = collectLaunchTransferables(
        offscreenCanvas,
        options.bundle,
        options.fabric,
        options.mods,
      );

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
            isMobile: detectBrowserInfo().isMobile,
            locale: getLocale(),
          },
        },
        transferables,
      );
    });
    return { exitCode: res.exitCode, executionMode: 'worker' };
  } finally {
    workerTerminated = true;
    callbacks?.onInputEmitterReady?.(null);
    callbacks?.onRelativeMouseModeChange?.(false);
    callbacks?.onTextInputChange?.(false);
    for (const [, p] of pendingWorkerVfs) {
      p.reject(new Error('Game session ended'));
    }
    pendingWorkerVfs.clear();
    inputHost.dispose();
    audioHost.dispose();
    worker.terminate();
    activeSessionRunning = false;
  }
}
