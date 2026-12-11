/// <reference types="vite/client" />
import {
  buildExtensionFetchResponse,
  normalizeBodyBytes,
  normalizeHeadersRecord,
} from '../extension/bridge';
import { L, setLocale } from '../i18n';
import { runMinecraftRuntime } from '../launcher/boot';
import { installConsoleLogCapture } from '../launcher/logCapture';
import { ensureStorageReady } from '../mojang/cache';
import type {
  AudioOutputDeviceInfo,
  CanvasMetrics,
  VfsBridge,
  WorkerAudioBridge,
  WorkerAudioCommand,
  WorkerDiagnostics,
  WorkerInputBridge,
  WorkerInputEvent,
} from '../natives/contracts';
import { isOpfsKnownReady } from '../storage/opfs';
import {
  attachLoopbackClientPort,
  detachLoopbackClientPort,
  terminateNetWorker,
} from '../natives/net';
import { createComputePool, type ComputePool } from './computePool';
import {
  AUDIO_SAB_SLOTS,
  AUDIO_SAB_STRIDE,
  type MainToWorkerMessage,
  type WorkerLaunchConfig,
  type WorkerToMainMessage,
} from './protocol';

interface OptionalKernelsModule {
  installGlobalComputeKernels?: (pool?: ComputePool) => unknown;
}

interface OptionalOpfsVfsModule {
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

let launched = false;
let activeVfsBridge: VfsBridge | null = null;
let workerAudioDevices: AudioOutputDeviceInfo[] = [];
let currentMetrics: CanvasMetrics = {
  rectWidth: 854,
  rectHeight: 480,
  rectLeft: 0,
  rectTop: 0,
  bufferWidth: 854,
  bufferHeight: 480,
  dpr: 1,
  screenWidth: 1280,
  screenHeight: 720,
  pointerLocked: false,
  fullscreen: false,
  visible: true,
};

const inputListeners = new Set<(ev: WorkerInputEvent) => void>();
const fallbackAudioStates = new Map<number, { state: number; processed: number; seq: number }>();

const pendingExtFetches = new Map<
  number,
  { method: string; resolve: (res: Response) => void; reject: (err: Error) => void; cleanupAbort?: () => void }
>();
let nextExtFetchId = 1;

const pendingFreshCanvases = new Map<number, (canvas: OffscreenCanvas | null) => void>();
let nextFreshCanvasId = 1;

function requestFreshOffscreenCanvas(width: number, height: number): Promise<OffscreenCanvas | null> {
  const id = nextFreshCanvasId++;
  return new Promise<OffscreenCanvas | null>((resolve) => {
    const timer = globalThis.setTimeout(() => {
      if (pendingFreshCanvases.delete(id)) resolve(null);
    }, 5000);
    pendingFreshCanvases.set(id, (canvas) => {
      globalThis.clearTimeout(timer);
      resolve(canvas);
    });
    postToMain({ type: 'requestFreshCanvas', id, width, height });
  });
}

function workerExtensionFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const signal = init?.signal ?? undefined;
  if (signal?.aborted) {
    return Promise.reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
  }

  const targetUrl = typeof url === 'string' ? url : url.toString();
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = normalizeHeadersRecord(init?.headers);
  const rawBody = normalizeBodyBytes(init?.body);
  // Copy into standalone buffer before Transferable postMessage so caller views aren't detached
  const body = rawBody ? rawBody.slice() : null;
  const id = nextExtFetchId++;

  return new Promise<Response>((resolve, reject) => {
    let cleanupAbort: (() => void) | undefined;
    if (signal) {
      const onAbort = (): void => {
        if (pendingExtFetches.delete(id)) {
          reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener('abort', onAbort);
    }

    pendingExtFetches.set(id, { method, resolve, reject, cleanupAbort });
    postToMain(
      {
        type: 'extFetch',
        id,
        url: targetUrl,
        method,
        headers,
        body,
      },
      body && body.byteLength > 0 ? [body.buffer] : undefined,
    );
  });
}

function postToMain(msg: WorkerToMainMessage, transfer?: Transferable[]): void {
  const g = globalThis as unknown as {
    postMessage: (data: unknown, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) {
    g.postMessage(msg, transfer);
  } else {
    g.postMessage(msg);
  }
}

function handleInputMessage(event: WorkerInputEvent): void {
  switch (event.kind) {
    case 'metrics':
      currentMetrics = event.metrics;
      break;
    case 'mousemove':
    case 'mousebutton':
    case 'wheel':
      if (
        typeof event.rectWidth === 'number' &&
        typeof event.rectHeight === 'number' &&
        event.rectWidth > 0 &&
        event.rectHeight > 0
      ) {
        currentMetrics.rectLeft = event.rectLeft ?? currentMetrics.rectLeft;
        currentMetrics.rectTop = event.rectTop ?? currentMetrics.rectTop;
        currentMetrics.rectWidth = event.rectWidth;
        currentMetrics.rectHeight = event.rectHeight;
      }
      break;
    case 'pointerlock':
      currentMetrics.pointerLocked = event.locked;
      break;
    case 'fullscreen':
      currentMetrics.fullscreen = event.active;
      break;
    case 'visibility':
      currentMetrics.visible = event.visible;
      (globalThis as unknown as { __mwPageHidden?: boolean }).__mwPageHidden = !event.visible;
      break;
    case 'audioDevices':
      workerAudioDevices = event.devices;
      return;
  }
  for (const listener of inputListeners) {
    listener(event);
  }
}

async function startRuntimeInWorker(config: WorkerLaunchConfig): Promise<void> {
  if (config.locale) {
    setLocale(config.locale, { persist: false });
  }
  currentMetrics = config.initialMetrics;
  const g = globalThis as unknown as {
    __mwPageSearch?: string;
    __mwPageOrigin?: string;
    __mwDevicePixelRatio?: number;
    __mwPageHidden?: boolean;
    __mwExtensionFetch?: (url: string | URL, init?: RequestInit) => Promise<Response>;
    __mwWebGpuErrors?: number;
    __mwWebGpuErrorLogs?: string[];
  };
  g.__mwPageSearch = config.pageUrlSearch;
  g.__mwPageOrigin = config.pageOrigin;
  g.__mwDevicePixelRatio = config.devicePixelRatio;
  g.__mwPageHidden = !config.initialMetrics.visible;
  g.__mwExtensionFetch = workerExtensionFetch;

  let computePool: ComputePool | undefined;
  let diagTimer: ReturnType<typeof setInterval> | null = null;
  let opfsFlushed = false;

  const flushOpfsFiles = async (): Promise<void> => {
    if (opfsFlushed) return;
    opfsFlushed = true;
    const opfsLoader = optionalOpfsVfsModules['../storage/opfsVfs.ts'];
    if (!opfsLoader) return;
    try {
      const mod = await opfsLoader();
      await mod.flushOpfsFilesMount?.();
    } catch {
      // Ignore OPFS flush failure on shutdown
    }
  };

  const detachConsole = installConsoleLogCapture((entry) => {
    postToMain({ type: 'log', entry });
  });

  let lastDiagKey = '';
  const emitDiagnostics = (partial?: Partial<WorkerDiagnostics>, force = false): void => {
    const poolStats = computePool?.getStats();
    const gDiag = g as unknown as {
      __mwRenderWorkerActive?: boolean;
      __mwNetWorkerActive?: boolean;
      __mwLoopbackActive?: boolean;
    };
    const diag: Partial<WorkerDiagnostics> = {
      webGpuErrors: g.__mwWebGpuErrors ?? 0,
      webGpuErrorLogs: g.__mwWebGpuErrorLogs ? [...g.__mwWebGpuErrorLogs] : [],
      opfsEnabled: isOpfsKnownReady(),
      computeWorkers: poolStats?.workerCount ?? 0,
      sabReady: poolStats?.sabReady ?? false,
      imagesDecodedInPool: poolStats?.imagesDecoded ?? 0,
      shadersTranslatedInPool: poolStats?.shadersTranslated ?? 0,
      renderWorkerActive: Boolean(gDiag.__mwRenderWorkerActive),
      netWorkerActive: Boolean(gDiag.__mwNetWorkerActive),
      dualJvmActive: Boolean(config.dualJvmEnabled),
      loopbackActive: Boolean(gDiag.__mwLoopbackActive),
      ...partial,
    };
    const key = `${diag.webGpuErrors}|${diag.webGpuErrorLogs?.length ?? 0}|${diag.opfsEnabled}|${diag.computeWorkers}|${diag.sabReady}|${diag.imagesDecodedInPool}|${diag.shadersTranslatedInPool}|${diag.renderWorkerActive}|${diag.netWorkerActive}|${diag.dualJvmActive}|${diag.loopbackActive}|${diag.glBatchFlushes ?? ''}|${diag.memFast ?? ''}|${diag.chunkFast ?? ''}|${diag.noiseFast ?? ''}|${diag.fastIntrinsics ?? ''}`;
    if (!force && !partial && key === lastDiagKey) return;
    lastDiagKey = key;
    postToMain({ type: 'diagnostics', diag });
  };

  try {
    await ensureStorageReady().catch(() => 'IndexedDB' as const);

    if (config.dualJvmEnabled && config.loopbackPort) {
      attachLoopbackClientPort(config.loopbackPort, config.loopbackServerPort);
    }

    try {
      const enableSab = Boolean(
        (globalThis as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated &&
          typeof SharedArrayBuffer !== 'undefined',
      );
      const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
      const workerCount = Math.max(2, Math.min(4, hw >= 8 ? 3 : 2));
      computePool = createComputePool({ workerCount, enableSab });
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

    const inputBridge: WorkerInputBridge = {
      getMetrics: () => currentMetrics,
      subscribe(listener) {
        inputListeners.add(listener);
        return () => {
          inputListeners.delete(listener);
        };
      },
      requestPointerLock: () => postToMain({ type: 'requestPointerLock' }),
      exitPointerLock: () => postToMain({ type: 'exitPointerLock' }),
      setFullscreen: (enabled) => postToMain({ type: 'setFullscreen', enabled }),
      setClipboardText: (text) => postToMain({ type: 'setClipboardText', text }),
      setCanvasBufferSize(width, height) {
        currentMetrics.bufferWidth = width;
        currentMetrics.bufferHeight = height;
        postToMain({ type: 'setCanvasBufferSize', width, height });
      },
      narratorSay: (text, interrupt, volume) => postToMain({ type: 'narratorSay', text, interrupt, volume }),
      narratorClear: () => postToMain({ type: 'narratorClear' }),
      setCursor: (cursor) => postToMain({ type: 'setCursor', cursor }),
      openUrl: (url) => postToMain({ type: 'openUrl', url }),
    };

    const sabView = config.audioStateSab ? new Int32Array(config.audioStateSab) : null;
    let pendingAudioCmds: WorkerAudioCommand[] = [];
    let pendingAudioTransfers: Transferable[] = [];
    let audioFlushScheduled = false;
    const flushAudioBatch = (): void => {
      audioFlushScheduled = false;
      if (pendingAudioCmds.length === 0) return;
      const commands = pendingAudioCmds;
      const transfers = pendingAudioTransfers;
      pendingAudioCmds = [];
      pendingAudioTransfers = [];
      if (commands.length === 1) {
        postToMain({ type: 'audio', command: commands[0] }, transfers.length > 0 ? transfers : undefined);
      } else {
        postToMain({ type: 'audioBatch', commands }, transfers.length > 0 ? transfers : undefined);
      }
    };
    const audioBridge: WorkerAudioBridge = {
      send(command, transfer) {
        pendingAudioCmds.push(command);
        if (transfer && transfer.length > 0) {
          for (const t of transfer) pendingAudioTransfers.push(t);
        }
        if (!audioFlushScheduled) {
          audioFlushScheduled = true;
          queueMicrotask(flushAudioBatch);
        }
      },
      readSourceState(sourceId) {
        if (sabView) {
          const base = (sourceId & (AUDIO_SAB_SLOTS - 1)) * AUDIO_SAB_STRIDE;
          if (Atomics.load(sabView, base) !== sourceId) return null;
          const seq = Atomics.load(sabView, base + 3);
          const state = Atomics.load(sabView, base + 1);
          const processed = Atomics.load(sabView, base + 2);
          return { state, processed, seq };
        }
        return fallbackAudioStates.get(sourceId) ?? null;
      },
      getAudioDevices: () => workerAudioDevices,
    };

    emitDiagnostics();
    diagTimer = globalThis.setInterval(() => emitDiagnostics(), 500);
    let firstFrameDispatched = false;

    const { exitCode } = await runMinecraftRuntime({
      bundle: config.bundle,
      loader: config.loader,
      graphicsBackend: config.graphicsBackend,
      fabric: config.fabric,
      mods: config.mods,
      auth: config.auth,
      network: config.network,
      canvas: config.offscreenCanvas,
      launchWidth: config.width,
      launchHeight: config.height,
      requestFreshCanvas: requestFreshOffscreenCanvas,
      inputBridge,
      audioBridge,
      computePool,
      callbacks: {
        onStage: (stage, detail) => postToMain({ type: 'stage', stage, detail }),
        onStats: (stats) => postToMain({ type: 'stats', stats }),
        onLog: (entry) => postToMain({ type: 'log', entry }),
        onWindowTitle: (title) => postToMain({ type: 'windowTitle', title }),
        onPointerLockChange: (locked) => postToMain({ type: 'pointerLockChange', locked }),
        onFrameSwapped: () => {
          flushAudioBatch();
          if (!firstFrameDispatched) {
            firstFrameDispatched = true;
            postToMain({ type: 'frameSwapped' });
            emitDiagnostics(undefined, true);
          }
        },
        onDiagnostics: (diag) => emitDiagnostics(diag),
        onVfsBridgeReady: (bridge) => {
          activeVfsBridge = bridge;
        },
      },
    });

    flushAudioBatch();
    emitDiagnostics();
    // Flush OPFS /files/ writeback cache and allow any CheerpOS IndexedDB flush to settle before termination
    await flushOpfsFiles();
    await new Promise<void>((r) => globalThis.setTimeout(r, 60));
    postToMain({ type: 'exited', exitCode });
  } catch (err) {
    emitDiagnostics();
    await flushOpfsFiles();
    const message = err instanceof Error ? err.stack || err.message : String(err);
    postToMain({ type: 'error', message });
  } finally {
    if (diagTimer !== null) {
      globalThis.clearInterval(diagTimer);
      diagTimer = null;
    }
    await flushOpfsFiles();
    detachConsole();
    detachLoopbackClientPort();
    terminateNetWorker();
    computePool?.terminate();
  }
}

globalThis.addEventListener('message', (ev: Event) => {
  const msg = (ev as MessageEvent<MainToWorkerMessage>).data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'input') {
    handleInputMessage(msg.event);
  } else if (msg.type === 'audioSourceState') {
    fallbackAudioStates.set(msg.sourceId, {
      state: msg.state,
      processed: msg.processed,
      seq: msg.seq,
    });
  } else if (msg.type === 'audioSourceDeleted') {
    fallbackAudioStates.delete(msg.sourceId);
  } else if (msg.type === 'audioReset') {
    fallbackAudioStates.clear();
  } else if (msg.type === 'extFetchResult') {
    const pending = pendingExtFetches.get(msg.id);
    if (!pending) return;
    pendingExtFetches.delete(msg.id);
    pending.cleanupAbort?.();
    if (!msg.ok || typeof msg.status !== 'number') {
      pending.reject(new Error(msg.error || 'Extension fetch failed'));
      return;
    }
    pending.resolve(
      buildExtensionFetchResponse(pending.method, {
        status: msg.status,
        statusText: msg.statusText ?? '',
        headers: msg.headers ?? [],
        body: msg.body ?? new Uint8Array(0),
      }),
    );
  } else if (msg.type === 'vfsReq') {
    const bridge = activeVfsBridge;
    if (!bridge) {
      postToMain({ type: 'vfsRes', id: msg.id, ok: false, error: 'JVM VFS is not ready yet' });
      return;
    }
    void (async () => {
      try {
        if (msg.op === 'list') {
          const res = await bridge.list(msg.path);
          postToMain({ type: 'vfsRes', id: msg.id, ok: true, path: res.path, entries: res.entries });
        } else if (msg.op === 'read') {
          const res = await bridge.read(msg.path);
          const copy = res.data.slice();
          postToMain(
            { type: 'vfsRes', id: msg.id, ok: true, name: res.name, data: copy },
            copy.byteLength > 0 ? [copy.buffer] : undefined,
          );
        } else if (msg.op === 'write') {
          await bridge.write(msg.path, msg.data ?? new Uint8Array(0));
          postToMain({ type: 'vfsRes', id: msg.id, ok: true });
        } else if (msg.op === 'delete') {
          await bridge.delete(msg.path);
          postToMain({ type: 'vfsRes', id: msg.id, ok: true });
        } else if (msg.op === 'mkdir') {
          await bridge.mkdir(msg.path);
          postToMain({ type: 'vfsRes', id: msg.id, ok: true });
        }
      } catch (err) {
        postToMain({
          type: 'vfsRes',
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  } else if (msg.type === 'freshCanvas') {
    const resolver = pendingFreshCanvases.get(msg.id);
    if (resolver) {
      pendingFreshCanvases.delete(msg.id);
      resolver(msg.offscreenCanvas);
    }
  } else if (msg.type === 'launch' && !launched) {
    launched = true;
    void startRuntimeInWorker(msg.config);
  }
});
