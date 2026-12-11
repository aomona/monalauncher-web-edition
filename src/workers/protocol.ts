import type { AuthProfile, NetworkSettings } from '../mojang/auth';
import type { MinecraftDownloadBundle } from '../mojang/downloader';
import type { FabricDownloadBundle } from '../mods/fabric';
import type { ModLoaderType, MountedModJar } from '../mods/store';
import type {
  CanvasMetrics,
  MineWebRuntimeStats,
  VfsEntry,
  VfsOp,
  WorkerAudioCommand,
  WorkerDiagnostics,
  WorkerInputEvent,
} from '../natives/contracts';
import type { GraphicsBackendPreference } from '../ui/graphicsBackend';
import type { Locale } from '../i18n';
import type { BootStage, LogEntry } from '../launcher/logCapture';

export const AUDIO_SAB_SLOTS = 1024;
export const AUDIO_SAB_STRIDE = 4; // [sourceId, state, processedTotal, seq]
export const AUDIO_SAB_BYTES = AUDIO_SAB_SLOTS * AUDIO_SAB_STRIDE * 4;

export const NET_RX_RING_HDR_BYTES = 64;
export const NET_RX_RING_CAP = 2 * 1024 * 1024;
export const NET_RX_RING_MASK = NET_RX_RING_CAP - 1;
export const NET_IDX_WRITE = 0;
export const NET_IDX_READ = 1;
export const NET_IDX_OVERFLOW = 2;
export const NET_IDX_WAKE = 3;
export const NET_IDX_TX_PAUSED = 4;

export interface WsCandidate {
  url: string;
  redactedUrl: string;
}

export type NetWorkerReq =
  | {
      type: 'connect';
      chId: number;
      urls: WsCandidate[];
      rxSab: SharedArrayBuffer | null;
      hostPort: string;
      logPrefix: string;
    }
  | { type: 'tx'; chId: number; data: ArrayBuffer }
  | { type: 'rxDrained'; chId: number }
  | { type: 'shutdown'; chId: number; how: number }
  | { type: 'close'; chId: number }
  | { type: 'dispose' };

export type NetWorkerRes =
  | { type: 'open'; chId: number; url: string }
  | { type: 'rxWake'; chId: number; addedBytes: number }
  | { type: 'rxData'; chId: number; data: ArrayBuffer }
  | { type: 'txReady'; chId: number }
  | { type: 'closed'; chId: number; error: string | null; failedDuringConnect: boolean }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; msg: string };

export interface WorkerLaunchConfig {
  bundle: MinecraftDownloadBundle;
  loader?: ModLoaderType;
  graphicsBackend: GraphicsBackendPreference;
  fabric?: FabricDownloadBundle | null;
  mods?: MountedModJar[];
  auth: AuthProfile;
  network?: NetworkSettings;
  width: number;
  height: number;
  offscreenCanvas: OffscreenCanvas;
  initialMetrics: CanvasMetrics;
  audioStateSab: SharedArrayBuffer | null;
  pageUrlSearch: string;
  pageOrigin: string;
  devicePixelRatio: number;
  locale?: Locale;
  dualJvmEnabled?: boolean;
  loopbackPort?: MessagePort | null;
  loopbackServerPort?: number;
}

export interface ServerWorkerJarEntry {
  name: string;
  vfsName: string;
  bytes: Uint8Array;
}

export interface ServerWorkerLaunchConfig {
  versionId: string;
  clientJarBytes: Uint8Array;
  libraries: ServerWorkerJarEntry[];
  serverPort: number;
  worldDir: string;
  levelName: string;
  viewDistance: number;
  simulationDistance: number;
  loopbackPort: MessagePort;
  pageOrigin: string;
  locale?: Locale;
}

export type MainToServerWorkerMessage =
  | { type: 'start'; config: ServerWorkerLaunchConfig }
  | { type: 'stop' };

export type ServerWorkerStatusState =
  | 'booting'
  | 'listening'
  | 'ready'
  | 'stopping'
  | 'stopped'
  | 'error';

export type ServerWorkerToMainMessage =
  | { type: 'status'; state: ServerWorkerStatusState; detail: string }
  | { type: 'log'; entry: LogEntry }
  | { type: 'exited'; exitCode: number }
  | { type: 'error'; message: string };

export type MainToWorkerMessage =
  | { type: 'launch'; config: WorkerLaunchConfig }
  | { type: 'input'; event: WorkerInputEvent }
  | { type: 'audioSourceState'; sourceId: number; state: number; processed: number; seq: number }
  | { type: 'audioSourceDeleted'; sourceId: number }
  | { type: 'audioReset' }
  | {
      type: 'extFetchResult';
      id: number;
      ok: boolean;
      status?: number;
      statusText?: string;
      headers?: [string, string][];
      body?: Uint8Array;
      error?: string;
    }
  | {
      type: 'vfsReq';
      id: number;
      op: VfsOp;
      path: string;
      data?: Uint8Array;
    }
  | {
      type: 'freshCanvas';
      id: number;
      offscreenCanvas: OffscreenCanvas | null;
      error?: string;
    };

export type WorkerToMainMessage =
  | { type: 'stage'; stage: BootStage; detail: string }
  | { type: 'stats'; stats: Partial<MineWebRuntimeStats> }
  | { type: 'log'; entry: LogEntry }
  | { type: 'windowTitle'; title: string }
  | { type: 'pointerLockChange'; locked: boolean }
  | { type: 'frameSwapped' }
  | { type: 'diagnostics'; diag: Partial<WorkerDiagnostics> }
  | { type: 'requestPointerLock' }
  | { type: 'exitPointerLock' }
  | { type: 'setFullscreen'; enabled: boolean }
  | { type: 'setClipboardText'; text: string }
  | { type: 'setCanvasBufferSize'; width: number; height: number }
  | { type: 'narratorSay'; text: string; interrupt: boolean; volume: number }
  | { type: 'narratorClear' }
  | { type: 'setCursor'; cursor: string }
  | { type: 'openUrl'; url: string }
  | {
      type: 'vfsRes';
      id: number;
      ok: boolean;
      path?: string;
      entries?: VfsEntry[];
      name?: string;
      data?: Uint8Array;
      error?: string;
    }
  | {
      type: 'extFetch';
      id: number;
      url: string;
      method: string;
      headers: Record<string, string>;
      body: Uint8Array | null;
    }
  | { type: 'audio'; command: WorkerAudioCommand }
  | { type: 'audioBatch'; commands: WorkerAudioCommand[] }
  | { type: 'requestFreshCanvas'; id: number; width: number; height: number }
  | { type: 'exited'; exitCode: number }
  | { type: 'error'; message: string };
