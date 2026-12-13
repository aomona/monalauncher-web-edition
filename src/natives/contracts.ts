import type { ComputePool } from '../workers/computePool';

/**
 * Shared contracts between CheerpJ 5.0 JS native bridges and the Java LWJGL Web Shim.
 */

export type CheerpJNativeFn = (lib: unknown, ...args: any[]) => any;

export type NativeRegistry = Record<string, CheerpJNativeFn>;

export interface MineWebRuntimeStats {
  fps: number;
  drawCalls: number;
  triangles: number;
  shaderCount: number;
  textureCount: number;
  bufferCount: number;
  pointerLocked: boolean;
  lastGlError: number;
}

export interface WebGpuSession {
  adapter: GPUAdapter;
  device: GPUDevice;
  context: GPUCanvasContext;
  format: GPUTextureFormat;
  adapterName: string;
  vendorName: string;
  driverInfo: string;
}

export interface CanvasMetrics {
  rectWidth: number;
  rectHeight: number;
  rectLeft: number;
  rectTop: number;
  bufferWidth: number;
  bufferHeight: number;
  dpr: number;
  screenWidth: number;
  screenHeight: number;
  pointerLocked: boolean;
  fullscreen: boolean;
  visible: boolean;
  speechAvailable?: boolean;
}

export interface AudioOutputDeviceInfo {
  sinkId: string;
  label: string;
}

export type WorkerInputEvent =
  | {
      kind: 'key';
      down: boolean;
      code: string;
      key: string;
      repeat: boolean;
      shiftKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
      isComposing: boolean;
    }
  | { kind: 'composition'; text: string }
  | { kind: 'textinput'; text: string }
  | { kind: 'paste'; text: string }
  | {
      kind: 'mousemove';
      clientX: number;
      clientY: number;
      movementX: number;
      movementY: number;
      relative?: boolean;
      rectLeft?: number;
      rectTop?: number;
      rectWidth?: number;
      rectHeight?: number;
    }
  | {
      kind: 'mousebutton';
      down: boolean;
      button: number;
      clientX: number;
      clientY: number;
      isTargetCanvas: boolean;
      relative?: boolean;
      rectLeft?: number;
      rectTop?: number;
      rectWidth?: number;
      rectHeight?: number;
    }
  | {
      kind: 'wheel';
      deltaX: number;
      deltaY: number;
      rectLeft?: number;
      rectTop?: number;
      rectWidth?: number;
      rectHeight?: number;
    }
  | { kind: 'focus'; focused: boolean }
  | { kind: 'pointerlock'; locked: boolean }
  | { kind: 'fullscreen'; active: boolean }
  | { kind: 'visibility'; visible: boolean }
  | { kind: 'metrics'; metrics: CanvasMetrics }
  | { kind: 'clipboard'; text: string }
  | { kind: 'dropFiles'; files: { name: string; data: ArrayBuffer }[] }
  | { kind: 'audioDevices'; devices: AudioOutputDeviceInfo[] };

export type VfsOp = 'list' | 'read' | 'write' | 'delete' | 'mkdir';

export interface VfsEntry {
  name: string;
  isDir: boolean;
  size: number;
  mtime: number;
}

export interface VfsListResult {
  path: string;
  entries: VfsEntry[];
}

export interface VfsBridge {
  list(path: string): Promise<VfsListResult>;
  read(path: string): Promise<{ name: string; data: Uint8Array }>;
  write(path: string, data: Uint8Array): Promise<void>;
  delete(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface WorkerInputBridge {
  getMetrics(): CanvasMetrics;
  subscribe(listener: (ev: WorkerInputEvent) => void): () => void;
  requestPointerLock(): void;
  exitPointerLock(): void;
  setFullscreen(enabled: boolean): void;
  setClipboardText(text: string): void;
  setCanvasBufferSize(width: number, height: number): void;
  narratorSay(text: string, interrupt: boolean, volume: number): void;
  narratorClear(): void;
  setCursor?(cursor: string): void;
  openUrl?(url: string): void;
}

export type WorkerAudioCommand =
  | { cmd: 'alcOpen'; sampleRate: number; sinkId?: string }
  | { cmd: 'alcClose' }
  | { cmd: 'alBufferData'; bufferId: number; format: number; freq: number; pcm: ArrayBuffer }
  | { cmd: 'alDeleteBuffers'; bufferIds: number[] }
  | { cmd: 'alGenSources'; sourceIds: number[] }
  | { cmd: 'alDeleteSources'; sourceIds: number[] }
  | { cmd: 'alSourcei'; sourceId: number; param: number; value: number; seq?: number }
  | { cmd: 'alSourcef'; sourceId: number; param: number; value: number }
  | { cmd: 'alSourcefv'; sourceId: number; param: number; values: number[] }
  | { cmd: 'alSourcePlay'; sourceId: number; seq?: number }
  | { cmd: 'alSourcePause'; sourceId: number; seq?: number }
  | { cmd: 'alSourceStop'; sourceId: number; seq?: number }
  | { cmd: 'alSourceQueueBuffers'; sourceId: number; bufferIds: number[] }
  | { cmd: 'alSourceUnqueueBuffers'; sourceId: number; bufferIds: number[] }
  | { cmd: 'alListener3f'; param: number; x: number; y: number; z: number }
  | { cmd: 'alListenerfv'; param: number; values: number[] };

export interface WorkerAudioBridge {
  send(command: WorkerAudioCommand, transfer?: Transferable[]): void;
  readSourceState(sourceId: number): { state: number; processed: number; seq: number } | null;
  getAudioDevices?(): AudioOutputDeviceInfo[];
}

export interface WorkerDiagnostics {
  webGpuErrors: number;
  webGpuErrorLogs: string[];
  glBatchFlushes: number;
  memFast: number;
  chunkFast: number;
  noiseFast: number;
  fastIntrinsics: number;
  opfsEnabled: boolean;
  computeWorkers: number;
  sabReady: boolean;
  imagesDecodedInPool: number;
  shadersTranslatedInPool: number;
  renderWorkerActive?: boolean;
  netWorkerActive?: boolean;
}

export interface MineWebCanvasHost {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  getGl(): WebGL2RenderingContext | null;
  getWebGpu?: () => WebGpuSession | null;
  webGpuOverrideNatives?: NativeRegistry;
  inputBridge?: WorkerInputBridge;
  audioBridge?: WorkerAudioBridge;
  computePool?: ComputePool;
  onStats?: (stats: Partial<MineWebRuntimeStats>) => void;
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  onWindowTitle?: (title: string) => void;
  onPointerLockChange?: (locked: boolean) => void;
  onRelativeMouseModeChange?: (enabled: boolean) => void;
  onTextInputChange?: (active: boolean) => void;
  onInputEmitterReady?: (emit: ((event: WorkerInputEvent) => void) | null) => void;
  onFrameSwapped?: () => void;
  onDiagnostics?: (diag: Partial<WorkerDiagnostics>) => void;
  mountVfsFile?: (fullPath: string, data: Uint8Array) => void;
  onOpenFileManager?: (path: string) => void;
  onVfsBridgeReady?: (bridge: VfsBridge) => void;
  onGamepadChange?: (connected: boolean, name?: string) => void;
}

/**
 * Helper to convert an incoming CheerpJ `long` (which arrives as bigint or number)
 * safely into a JS number.
 */
export function asLongNumber(v: bigint | number): number {
  return typeof v === 'bigint' ? Number(v) : v;
}

/**
 * Helper to decode UTF-8 from an Int8Array slice (CheerpJ byte[] view).
 */
const utf8Decoder = new TextDecoder('utf-8');
export function decodeUtf8Slice(bytes: Int8Array | null, offset = 0, length?: number): string {
  if (!bytes) return '';
  const end = length === undefined ? bytes.length : offset + length;
  return utf8Decoder.decode(new Uint8Array(bytes.buffer, bytes.byteOffset + offset, Math.max(0, end - offset)));
}

/**
 * Encode JS string into a signed Int8Array for returning to CheerpJ as byte[].
 */
const utf8Encoder = new TextEncoder();
export function encodeUtf8Int8(text: string): Int8Array {
  const u8 = utf8Encoder.encode(text);
  return new Int8Array(u8.buffer, u8.byteOffset, u8.byteLength);
}

/**
 * Keep CheerpJ's world-loading throttle active past `logged in with entity` until either
 * real 3D geometry renders (>= 12,000 tris/frame), pointer lock triggers, or 30s passes.
 */
export function maybeFinishWorldLoading(frameTris: number, relativeMouseActive = false): void {
  const g = globalThis as unknown as {
    __mwIsWorldLoading?: boolean;
    __mwWorldLoadLoggedInAt?: number;
    __mwLevelLoadingAt?: number;
    __mwSetWorldLoading?: (v: boolean) => void;
  };
  if (!g.__mwIsWorldLoading) return;
  const now = Date.now();
  const levelLoadingAt = g.__mwLevelLoadingAt ?? 0;
  if (levelLoadingAt > 0) {
    if (now - levelLoadingAt < 600) return;
    g.__mwIsWorldLoading = false;
    g.__mwWorldLoadLoggedInAt = 0;
    g.__mwLevelLoadingAt = 0;
    g.__mwSetWorldLoading?.(false);
    return;
  }
  const loggedInAt = g.__mwWorldLoadLoggedInAt ?? 0;
  if (loggedInAt <= 0) return;
  const sinceLogin = now - loggedInAt;
  if ((sinceLogin > 2000 && frameTris >= 12000) || relativeMouseActive || sinceLogin > 30000) {
    g.__mwIsWorldLoading = false;
    g.__mwWorldLoadLoggedInAt = 0;
    g.__mwSetWorldLoading?.(false);
  }
}
