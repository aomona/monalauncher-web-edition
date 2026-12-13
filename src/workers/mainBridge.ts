import type { CanvasMetrics, WorkerAudioCommand, WorkerInputEvent } from '../natives/contracts';
import { createOpenALController, enumerateAudioOutputDevices } from '../natives/openal';
import { isEditableTarget, shouldPreventGameKeyDefault } from '../natives/sdl';
import { attachGamepadController } from '../ui/gamepad';
import { getEffectiveDpr, subscribeRenderScale } from '../ui/renderScale';
import {
  AUDIO_SAB_BYTES,
  AUDIO_SAB_SLOTS,
  AUDIO_SAB_STRIDE,
  type MainToWorkerMessage,
  type WorkerToMainMessage,
} from './protocol';

export function getCanvasMetricsSnapshot(
  canvas: HTMLCanvasElement,
  overrideBufferSize?: { width: number; height: number },
): CanvasMetrics {
  const rect = canvas.getBoundingClientRect();
  const dpr = getEffectiveDpr();
  const bufW =
    overrideBufferSize?.width ??
    (rect.width > 0 ? Math.max(320, Math.round(rect.width * dpr)) : Math.max(320, canvas.width || 854));
  const bufH =
    overrideBufferSize?.height ??
    (rect.height > 0 ? Math.max(240, Math.round(rect.height * dpr)) : Math.max(240, canvas.height || 480));
  return {
    rectWidth: rect.width,
    rectHeight: rect.height,
    rectLeft: rect.left,
    rectTop: rect.top,
    bufferWidth: bufW,
    bufferHeight: bufH,
    dpr,
    screenWidth: typeof window !== 'undefined' && window.screen ? window.screen.width : bufW || 1280,
    screenHeight: typeof window !== 'undefined' && window.screen ? window.screen.height : bufH || 720,
    pointerLocked: typeof document !== 'undefined' && document.pointerLockElement === canvas,
    fullscreen: typeof document !== 'undefined' && Boolean(document.fullscreenElement),
    visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    speechAvailable:
      typeof window !== 'undefined' &&
      typeof window.speechSynthesis !== 'undefined' &&
      typeof SpeechSynthesisUtterance !== 'undefined',
  };
}

export interface MainInputHostOptions {
  onOpenFileManager?: (path: string) => void;
  onGamepadChange?: (connected: boolean, name?: string) => void;
}

export interface MainInputHostHandle {
  handleControlMessage: (msg: WorkerToMainMessage) => boolean;
  dispose: () => void;
}

function parseFileUrlPath(url: string): string | null {
  if (!/^file:/i.test(url)) return null;
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname || '/files/.minecraft');
  } catch {
    return url.replace(/^file:\/+/i, '/');
  }
}

/**
 * Forward Main-Thread DOM input, focus, clipboard, pointer-lock, fullscreen, visibility,
 * drag-and-drop, and resize metrics to the Dedicated Game Worker without touching canvas
 * pixel dimensions after transferControlToOffscreen().
 */
export function attachMainInputHost(
  canvas: HTMLCanvasElement,
  worker: Worker,
  options?: MainInputHostOptions,
): MainInputHostHandle {
  let disposed = false;
  let relativeMouseMode = false;
  let lastBufferSize: { width: number; height: number } = {
    width: canvas.width || 854,
    height: canvas.height || 480,
  };
  let cachedRect = {
    rectLeft: 0,
    rectTop: 0,
    rectWidth: canvas.clientWidth || 854,
    rectHeight: canvas.clientHeight || 480,
  };
  let pendingLockedDx = 0;
  let pendingLockedDy = 0;
  let pendingLockedClientX = 0;
  let pendingLockedClientY = 0;
  let pendingLockedMove = false;
  let lockedMoveRafId: number | null = null;

  const postInput = (event: WorkerInputEvent): void => {
    if (!disposed) {
      worker.postMessage({ type: 'input', event });
    }
  };

  const flushPendingLockedMove = (): void => {
    if (lockedMoveRafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(lockedMoveRafId);
      lockedMoveRafId = null;
    }
    if (!pendingLockedMove) return;
    const dx = pendingLockedDx;
    const dy = pendingLockedDy;
    const cx = pendingLockedClientX;
    const cy = pendingLockedClientY;
    pendingLockedDx = 0;
    pendingLockedDy = 0;
    pendingLockedMove = false;
    postInput({
      kind: 'mousemove',
      clientX: cx,
      clientY: cy,
      movementX: dx,
      movementY: dy,
    });
  };

  const pushMetrics = (): void => {
    const metrics = getCanvasMetricsSnapshot(canvas, lastBufferSize);
    cachedRect = {
      rectLeft: metrics.rectLeft,
      rectTop: metrics.rectTop,
      rectWidth: metrics.rectWidth,
      rectHeight: metrics.rectHeight,
    };
    postInput({
      kind: 'metrics',
      metrics,
    });
  };

  const isLocked = (): boolean =>
    typeof document !== 'undefined' && document.pointerLockElement === canvas;

  const onKeyDown = (e: KeyboardEvent): void => {
    const locked = isLocked();
    if (!locked && isEditableTarget(e.target)) return;
    if (shouldPreventGameKeyDefault(e, locked)) {
      e.preventDefault();
    }
    flushPendingLockedMove();
    postInput({
      kind: 'key',
      down: true,
      code: e.code,
      key: e.key,
      repeat: e.repeat,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      isComposing: e.isComposing,
    });
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    const locked = isLocked();
    if (!locked && isEditableTarget(e.target)) return;
    if (shouldPreventGameKeyDefault(e, locked)) {
      e.preventDefault();
    }
    postInput({
      kind: 'key',
      down: false,
      code: e.code,
      key: e.key,
      repeat: false,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      isComposing: e.isComposing,
    });
  };

  const onCompositionEnd = (e: CompositionEvent): void => {
    if (e.data) {
      postInput({ kind: 'composition', text: e.data });
    }
  };

  const onPaste = (e: ClipboardEvent): void => {
    const text = e.clipboardData?.getData('text/plain');
    if (typeof text === 'string') {
      postInput({ kind: 'paste', text });
    }
  };

  const readCachedRect = () => cachedRect;

  const onMouseMove = (e: MouseEvent): void => {
    const locked = isLocked();
    if (!locked && e.target !== canvas && e.buttons === 0) return;
    if (locked) {
      pendingLockedDx += e.movementX || 0;
      pendingLockedDy += e.movementY || 0;
      pendingLockedClientX = e.clientX;
      pendingLockedClientY = e.clientY;
      pendingLockedMove = true;
      if (lockedMoveRafId === null && typeof requestAnimationFrame === 'function') {
        lockedMoveRafId = requestAnimationFrame(() => {
          lockedMoveRafId = null;
          flushPendingLockedMove();
        });
      }
      return;
    }
    postInput({
      kind: 'mousemove',
      clientX: e.clientX,
      clientY: e.clientY,
      movementX: e.movementX || 0,
      movementY: e.movementY || 0,
      ...readCachedRect(),
    });
  };

  const onCanvasMouseDown = (e: MouseEvent): void => {
    if (e.button === 2) {
      e.preventDefault();
    }
    if (typeof canvas.focus === 'function') {
      canvas.focus({ preventScroll: true });
    }
    flushPendingLockedMove();
    postInput({
      kind: 'mousebutton',
      down: true,
      button: e.button,
      clientX: e.clientX,
      clientY: e.clientY,
      isTargetCanvas: true,
      ...readCachedRect(),
    });
  };

  const onWindowMouseUp = (e: MouseEvent): void => {
    flushPendingLockedMove();
    postInput({
      kind: 'mousebutton',
      down: false,
      button: e.button,
      clientX: e.clientX,
      clientY: e.clientY,
      isTargetCanvas: e.target === canvas,
      ...readCachedRect(),
    });
  };

  const onCanvasWheel = (e: WheelEvent): void => {
    e.preventDefault();
    let scale = 1 / 100;
    if (e.deltaMode === 1) scale = 1 / 3;
    else if (e.deltaMode === 2) scale = 3;
    flushPendingLockedMove();
    postInput({
      kind: 'wheel',
      deltaX: e.deltaX * scale,
      deltaY: -e.deltaY * scale,
      ...readCachedRect(),
    });
  };

  const onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  let dragDepth = 0;
  const stageEl = canvas.parentElement;
  const setDragActive = (active: boolean): void => {
    stageEl?.classList.toggle('is-drag-over', active);
  };

  const onDragEnter = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    setDragActive(true);
  };

  const onDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
    setDragActive(true);
  };

  const onDragLeave = (): void => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) setDragActive(false);
  };

  const onDrop = (e: DragEvent): void => {
    const fileList = e.dataTransfer?.files;
    if (!fileList || fileList.length === 0) return;
    e.preventDefault();
    dragDepth = 0;
    setDragActive(false);
    const filesArr = Array.from(fileList);
    void Promise.all(
      filesArr.map(async (f) => ({
        name: f.name || 'dropped-file',
        data: await f.arrayBuffer(),
      })),
    ).then((payload) => {
      if (disposed || payload.length === 0) return;
      const transfers = payload.map((p) => p.data);
      worker.postMessage(
        { type: 'input', event: { kind: 'dropFiles', files: payload } },
        transfers,
      );
    });
  };

  const onFocus = (): void => {
    postInput({ kind: 'focus', focused: true });
  };

  const onBlur = (): void => {
    postInput({ kind: 'focus', focused: false });
  };

  const onPointerLockChange = (): void => {
    postInput({ kind: 'pointerlock', locked: isLocked() });
  };

  const onFullscreenChange = (): void => {
    postInput({
      kind: 'fullscreen',
      active: typeof document !== 'undefined' && Boolean(document.fullscreenElement),
    });
    pushMetrics();
  };

  const onVisibilityChange = (): void => {
    postInput({
      kind: 'visibility',
      visible: typeof document === 'undefined' || document.visibilityState === 'visible',
    });
  };

  if (canvas.tabIndex < 0) {
    canvas.tabIndex = 0;
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('compositionend', onCompositionEnd);
  window.addEventListener('paste', onPaste);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onWindowMouseUp);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  window.addEventListener('resize', pushMetrics);
  window.addEventListener('scroll', pushMetrics, { passive: true });

  canvas.addEventListener('mousedown', onCanvasMouseDown);
  canvas.addEventListener('wheel', onCanvasWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('focus', onFocus);
  canvas.addEventListener('dragenter', onDragEnter);
  canvas.addEventListener('dragover', onDragOver);
  canvas.addEventListener('dragleave', onDragLeave);
  canvas.addEventListener('drop', onDrop);

  document.addEventListener('pointerlockchange', onPointerLockChange);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('visibilitychange', onVisibilityChange);

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => pushMetrics());
    resizeObserver.observe(canvas);
    if (canvas.parentElement) {
      resizeObserver.observe(canvas.parentElement);
    }
  }
  const unsubscribeRenderScale = subscribeRenderScale(() => pushMetrics());
  const gamepadHandle = attachGamepadController(
    canvas,
    postInput,
    options?.onGamepadChange,
    () => relativeMouseMode,
  );

  const pushAudioDevices = (): void => {
    void enumerateAudioOutputDevices().then((devices) => {
      if (!disposed) {
        postInput({ kind: 'audioDevices', devices });
      }
    });
  };
  pushAudioDevices();
  if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', pushAudioDevices);
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!disposed) pushMetrics();
    });
  }

  return {
    handleControlMessage(msg: WorkerToMainMessage): boolean {
      switch (msg.type) {
        case 'relativeMouseMode':
          relativeMouseMode = msg.enabled;
          return false;
        case 'requestPointerLock':
          if (
            typeof document !== 'undefined' &&
            document.pointerLockElement !== canvas &&
            typeof canvas.requestPointerLock === 'function'
          ) {
            try {
              const res = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
              res?.catch?.(() => {});
            } catch {
              // Retry on next canvas mousedown.
            }
          }
          return true;
        case 'exitPointerLock':
          if (typeof document !== 'undefined' && document.pointerLockElement === canvas) {
            try {
              document.exitPointerLock();
            } catch {
              // Ignore teardown pointer lock errors.
            }
          }
          return true;
        case 'setFullscreen':
          if (typeof document !== 'undefined') {
            if (msg.enabled && !document.fullscreenElement && canvas.requestFullscreen) {
              canvas.requestFullscreen().catch(() => {});
            } else if (!msg.enabled && document.fullscreenElement && document.exitFullscreen) {
              document.exitFullscreen().catch(() => {});
            }
          }
          return true;
        case 'setClipboardText':
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(msg.text).catch(() => {});
          }
          return true;
        case 'setCanvasBufferSize':
          lastBufferSize = { width: msg.width, height: msg.height };
          return true;
        case 'narratorSay':
          if (
            typeof window !== 'undefined' &&
            typeof window.speechSynthesis !== 'undefined' &&
            typeof SpeechSynthesisUtterance !== 'undefined' &&
            msg.text
          ) {
            try {
              if (msg.interrupt) {
                window.speechSynthesis.cancel();
              }
              const utter = new SpeechSynthesisUtterance(msg.text);
              utter.volume = Math.max(0, Math.min(1, Number.isFinite(msg.volume) ? msg.volume : 1));
              window.speechSynthesis.speak(utter);
            } catch {
              // Ignore browser autoplay/speech errors.
            }
          }
          return true;
        case 'narratorClear':
          if (typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined') {
            try {
              window.speechSynthesis.cancel();
            } catch {
              // Ignore speech teardown errors.
            }
          }
          return true;
        case 'setCursor':
          canvas.style.cursor = msg.cursor || 'default';
          return true;
        case 'openUrl': {
          const filePath = parseFileUrlPath(msg.url);
          if (filePath !== null) {
            options?.onOpenFileManager?.(filePath);
          } else if (
            typeof window !== 'undefined' &&
            typeof window.open === 'function' &&
            /^https?:\/\//i.test(msg.url)
          ) {
            window.open(msg.url, '_blank', 'noopener,noreferrer');
          }
          return true;
        }
        default:
          return false;
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (lockedMoveRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(lockedMoveRafId);
        lockedMoveRafId = null;
      }
      pendingLockedMove = false;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('compositionend', onCompositionEnd);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', pushMetrics);
      window.removeEventListener('scroll', pushMetrics);

      canvas.removeEventListener('mousedown', onCanvasMouseDown);
      canvas.removeEventListener('wheel', onCanvasWheel);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('focus', onFocus);
      canvas.removeEventListener('dragenter', onDragEnter);
      canvas.removeEventListener('dragover', onDragOver);
      canvas.removeEventListener('dragleave', onDragLeave);
      canvas.removeEventListener('drop', onDrop);
      setDragActive(false);

      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      if (typeof document !== 'undefined' && document.pointerLockElement === canvas) {
        try {
          document.exitPointerLock();
        } catch {
          // Ignore teardown pointer lock errors.
        }
      }
      canvas.style.cursor = 'default';
      if (typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined') {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore speech teardown errors.
        }
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      unsubscribeRenderScale();
      gamepadHandle.dispose();
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.removeEventListener) {
        navigator.mediaDevices.removeEventListener('devicechange', pushAudioDevices);
      }
    },
  };
}

export interface MainAudioHost {
  audioStateSab: SharedArrayBuffer | null;
  warmUp: () => void;
  handleCommand: (command: WorkerAudioCommand) => void;
  dispose: () => void;
}

/**
 * Host Web Audio API (`OpenALController`) on the Main Thread and publish source playback
 * state into a SharedArrayBuffer lock-free table (or postMessage fallback when
 * crossOriginIsolated=false) read by the Game Worker.
 */
export function createMainAudioHost(worker?: Worker): MainAudioHost {
  const audioStateSab =
    typeof SharedArrayBuffer !== 'undefined' ? new SharedArrayBuffer(AUDIO_SAB_BYTES) : null;
  const sabView = audioStateSab ? new Int32Array(audioStateSab) : null;
  let disposed = false;

  const slotBase = (sourceId: number): number => (sourceId & (AUDIO_SAB_SLOTS - 1)) * AUDIO_SAB_STRIDE;

  const postFallback = (msg: MainToWorkerMessage): void => {
    if (disposed || !worker) return;
    try {
      worker.postMessage(msg);
    } catch {
      // Ignore worker already terminated.
    }
  };

  const controller = createOpenALController({
    onSourceState(sourceId, state, processedTotal, seq) {
      if (sabView) {
        const base = slotBase(sourceId);
        Atomics.store(sabView, base + 1, state);
        Atomics.store(sabView, base + 2, processedTotal);
        Atomics.store(sabView, base + 3, seq);
        Atomics.store(sabView, base, sourceId);
        return;
      }
      postFallback({ type: 'audioSourceState', sourceId, state, processed: processedTotal, seq });
    },
    onSourceDeleted(sourceId) {
      if (sabView) {
        const base = slotBase(sourceId);
        if (Atomics.load(sabView, base) === sourceId) {
          Atomics.store(sabView, base, 0);
        }
        return;
      }
      postFallback({ type: 'audioSourceDeleted', sourceId });
    },
    onReset() {
      if (sabView) {
        sabView.fill(0);
        return;
      }
      postFallback({ type: 'audioReset' });
    },
  });

  return {
    audioStateSab,
    warmUp(): void {
      controller.ensureAudioContext();
    },
    handleCommand(command: WorkerAudioCommand): void {
      controller.applyCommand(command);
    },
    dispose(): void {
      disposed = true;
      controller.closeAll();
    },
  };
}
