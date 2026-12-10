import {
  asLongNumber,
  type AudioOutputDeviceInfo,
  type NativeRegistry,
  type WorkerAudioBridge,
  type WorkerAudioCommand,
} from './contracts';

export const DEFAULT_AUDIO_DEVICE_LABEL = 'Web Audio OpenAL (Default)';

export async function enumerateAudioOutputDevices(): Promise<AudioOutputDeviceInfo[]> {
  const result: AudioOutputDeviceInfo[] = [{ sinkId: '', label: DEFAULT_AUDIO_DEVICE_LABEL }];
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return result;
  }
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const seenIds = new Set<string>(['', 'default']);
    let unnamedIdx = 1;
    for (const d of devs) {
      if (d.kind !== 'audiooutput') continue;
      if (!d.deviceId || seenIds.has(d.deviceId)) continue;
      seenIds.add(d.deviceId);
      const label = (d.label && d.label.trim()) || `Audio Output ${unnamedIdx++}`;
      result.push({ sinkId: d.deviceId, label });
    }
  } catch {
    // Permission or unsupported context -> keep default entry only.
  }
  return result;
}

type Long = bigint | number;

// ALC Constants (from org.lwjgl.openal.ALC10 / ALC11 / EXTDisconnect / EnumerateAllExt / SOFTHRTF)
const ALC_FALSE = 0;
const ALC_TRUE = 1;
const ALC_NO_ERROR = 0;
const ALC_INVALID_DEVICE = 0xa001;
const ALC_INVALID_CONTEXT = 0xa002;
const ALC_MAJOR_VERSION = 0x1000;
const ALC_MINOR_VERSION = 0x1001;
const ALC_ATTRIBUTES_SIZE = 0x1002;
const ALC_ALL_ATTRIBUTES = 0x1003;
const ALC_DEFAULT_DEVICE_SPECIFIER = 0x1004;
const ALC_DEVICE_SPECIFIER = 0x1005;
const ALC_EXTENSIONS = 0x1006;
const ALC_FREQUENCY = 0x1007;
const ALC_REFRESH = 0x1008;
const ALC_SYNC = 0x1009;
const ALC_MONO_SOURCES = 0x1010;
const ALC_STEREO_SOURCES = 0x1011;
const ALC_DEFAULT_ALL_DEVICES_SPECIFIER = 0x1012;
const ALC_ALL_DEVICES_SPECIFIER = 0x1013;
const ALC_CONNECTED = 0x0313;
const ALC_HRTF_STATUS_SOFT = 0x1993;
const ALC_NUM_HRTF_SPECIFIERS_SOFT = 0x1994;

// AL Constants (from org.lwjgl.openal.AL10 / AL11 / EXTSourceDistanceModel)
const AL_NONE = 0;
const AL_NO_ERROR = 0;
const AL_INVALID_NAME = 0xa001;
const AL_INVALID_ENUM = 0xa002;
const AL_INVALID_VALUE = 0xa003;

const AL_SOURCE_RELATIVE = 0x0202;
const AL_CONE_INNER_ANGLE = 0x1001;
const AL_CONE_OUTER_ANGLE = 0x1002;
const AL_PITCH = 0x1003;
const AL_POSITION = 0x1004;
const AL_DIRECTION = 0x1005;
const AL_VELOCITY = 0x1006;
const AL_LOOPING = 0x1007;
const AL_BUFFER = 0x1009;
const AL_GAIN = 0x100a;
const AL_MIN_GAIN = 0x100d;
const AL_MAX_GAIN = 0x100e;
const AL_ORIENTATION = 0x100f;
const AL_SOURCE_STATE = 0x1010;
const AL_INITIAL = 0x1011;
const AL_PLAYING = 0x1012;
const AL_PAUSED = 0x1013;
const AL_STOPPED = 0x1014;
const AL_BUFFERS_QUEUED = 0x1015;
const AL_BUFFERS_PROCESSED = 0x1016;
const AL_REFERENCE_DISTANCE = 0x1020;
const AL_ROLLOFF_FACTOR = 0x1021;
const AL_CONE_OUTER_GAIN = 0x1022;
const AL_MAX_DISTANCE = 0x1023;
const AL_SOURCE_TYPE = 0x1027;
const AL_STATIC = 0x1028;
const AL_STREAMING = 0x1029;
const AL_UNDETERMINED = 0x1030;

const AL_FORMAT_MONO8 = 0x1100;
const AL_FORMAT_MONO16 = 0x1101;
const AL_FORMAT_STEREO8 = 0x1102;
const AL_FORMAT_STEREO16 = 0x1103;

const AL_DISTANCE_MODEL = 0xd000;
const AL_INVERSE_DISTANCE = 0xd001;
const AL_INVERSE_DISTANCE_CLAMPED = 0xd002;
const AL_LINEAR_DISTANCE = 0xd003;
const AL_LINEAR_DISTANCE_CLAMPED = 0xd004;
const AL_EXPONENT_DISTANCE = 0xd005;
const AL_EXPONENT_DISTANCE_CLAMPED = 0xd006;

const SUPPORTED_ALC_EXTENSIONS = new Set<string>([
  'ALC_EXT_thread_local_context',
  'ALC_EXT_disconnect',
  'ALC_ENUMERATION_EXT',
  'ALC_ENUMERATE_ALL_EXT',
  'ALC_EXT_EFX',
]);

interface BufferRecord {
  id: number;
  audioBuffer: AudioBuffer | null;
}

interface QueuedChunk {
  bufferId: number;
  audioBuffer: AudioBuffer | null;
  offset: number;
  startTime: number;
  endTime: number;
  duration: number;
  node: AudioBufferSourceNode | null;
  finished: boolean;
}

interface SourceRecord {
  id: number;
  state: number;
  sourceType: number;
  bufferId: number;
  looping: boolean;
  relative: boolean;
  pitch: number;
  gain: number;
  refDistance: number;
  rolloffFactor: number;
  maxDistance: number;
  distanceModel: number;
  posX: number;
  posY: number;
  posZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
  coneInnerAngle: number;
  coneOuterAngle: number;
  coneOuterGain: number;
  gainNode: GainNode | null;
  pannerNode: PannerNode | null;
  staticNode: AudioBufferSourceNode | null;
  staticStartTime: number;
  staticOffset: number;
  queue: QueuedChunk[];
  nextScheduleTime: number;
  totalFinished: number;
  lastSeq: number;
}

export interface OpenALController {
  ensureAudioContext(): AudioContext | null;
  setSinkId(sinkId: string): void;
  getSampleRate(): number;
  reset(): void;
  closeAll(): void;
  genBuffers(count: number): number[];
  deleteBuffers(ids: number[]): void;
  bufferData(bufId: number, format: number, pcm: Uint8Array, freq: number, allowCreate?: boolean): number;
  genSources(explicitIds?: number[]): number[];
  deleteSources(ids: number[]): void;
  sourcei(srcId: number, param: number, val: number): number;
  sourcef(srcId: number, param: number, val: number): number;
  sourcefv(srcId: number, param: number, vals: ArrayLike<number>): number;
  sourcePlay(srcId: number): number;
  sourcePause(srcId: number): number;
  sourceStop(srcId: number): number;
  getSourcei(srcId: number, param: number): { error: number; value: number };
  sourceQueueBuffers(srcId: number, bufferIds: number[]): number;
  sourceUnqueueBuffers(srcId: number, count: number, outIds?: Int32Array): number;
  listener3f(param: number, x: number, y: number, z: number): number;
  listenerfv(param: number, vals: ArrayLike<number>): number;
  applyCommand(command: WorkerAudioCommand): void;
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof globalThis === 'undefined') return null;
  const g = globalThis as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

function mapDistanceModel(alModel: number): DistanceModelType {
  switch (alModel) {
    case AL_LINEAR_DISTANCE:
    case AL_LINEAR_DISTANCE_CLAMPED:
      return 'linear';
    case AL_EXPONENT_DISTANCE:
    case AL_EXPONENT_DISTANCE_CLAMPED:
      return 'exponential';
    case AL_INVERSE_DISTANCE:
    case AL_INVERSE_DISTANCE_CLAMPED:
    default:
      return 'inverse';
  }
}

function allFinite(a: number, b: number, c: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c);
}

/**
 * Create a standalone Web Audio controller for OpenAL calls (used directly on Main Thread
 * or hosted on Main Thread when the game runs inside a Dedicated Worker).
 */
export function createOpenALController(options?: {
  onSourceState?: (sourceId: number, state: number, processedTotal: number, seq: number) => void;
  onSourceDeleted?: (sourceId: number) => void;
  onReset?: () => void;
}): OpenALController {
  let audioCtx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let gestureInstalled = false;
  let desiredSinkId = '';

  function applySinkId(ctx: AudioContext | null, sinkId: string): void {
    if (!ctx) return;
    const sinkCtx = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof sinkCtx.setSinkId !== 'function') return;
    try {
      const p = sinkCtx.setSinkId(sinkId);
      if (p && typeof p.catch === 'function') {
        p.catch(() => {});
      }
    } catch {
      // Ignore unsupported/permission errors on setSinkId.
    }
  }

  let nextBufferId = 1;
  let nextSourceId = 1;

  const buffers = new Map<number, BufferRecord>();
  const sources = new Map<number, SourceRecord>();

  function emitSourceState(src: SourceRecord): void {
    options?.onSourceState?.(src.id, src.state, src.totalFinished, src.lastSeq);
  }

  const resumeAudio = (): void => {
    if (!audioCtx) return;
    const state = audioCtx.state as string;
    if (state !== 'running' && state !== 'closed') {
      audioCtx.resume().catch(() => {
        // Ignore until next user interaction.
      });
    }
  };

  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      resumeAudio();
    }
  };

  function installGestureResume(): void {
    if (gestureInstalled || typeof window === 'undefined') return;
    gestureInstalled = true;
    window.addEventListener('pointerdown', resumeAudio, { capture: true, passive: true });
    window.addEventListener('keydown', resumeAudio, { capture: true, passive: true });
    window.addEventListener('mousedown', resumeAudio, { capture: true, passive: true });
    window.addEventListener('mouseup', resumeAudio, { capture: true, passive: true });
    window.addEventListener('touchstart', resumeAudio, { capture: true, passive: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('pointerlockchange', resumeAudio);
    }
  }

  function removeGestureResume(): void {
    if (!gestureInstalled || typeof window === 'undefined') return;
    gestureInstalled = false;
    window.removeEventListener('pointerdown', resumeAudio, { capture: true });
    window.removeEventListener('keydown', resumeAudio, { capture: true });
    window.removeEventListener('mousedown', resumeAudio, { capture: true });
    window.removeEventListener('mouseup', resumeAudio, { capture: true });
    window.removeEventListener('touchstart', resumeAudio, { capture: true });
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('pointerlockchange', resumeAudio);
    }
  }

  function ensureAudioContext(): AudioContext | null {
    if (audioCtx && audioCtx.state !== 'closed') {
      resumeAudio();
      return audioCtx;
    }
    audioCtx = null;
    masterGain = null;
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      audioCtx = ctx;
      masterGain = ctx.createGain();
      masterGain.gain.value = 1;
      masterGain.connect(ctx.destination);
      ctx.addEventListener('statechange', () => {
        if (audioCtx !== ctx) return;
        const st = ctx.state as string;
        if (st === 'interrupted' || st === 'suspended') {
          ctx.resume().catch(() => {});
        }
      });
      if (desiredSinkId) {
        applySinkId(ctx, desiredSinkId);
      }
      installGestureResume();
      resumeAudio();
      return ctx;
    } catch {
      return null;
    }
  }

  function applyPannerSettings(src: SourceRecord): void {
    const panner = src.pannerNode;
    if (!panner) return;

    if (src.distanceModel === AL_NONE) {
      panner.distanceModel = 'linear';
      panner.rolloffFactor = 0;
    } else {
      const model = mapDistanceModel(src.distanceModel);
      panner.distanceModel = model;
      panner.rolloffFactor = Math.max(0, src.rolloffFactor);
      const minRef = model === 'linear' ? 0 : 0.0001;
      panner.refDistance = Math.max(minRef, src.refDistance);
      panner.maxDistance = Math.max(panner.refDistance + 0.0001, src.maxDistance);
    }

    panner.coneInnerAngle = src.coneInnerAngle;
    panner.coneOuterAngle = src.coneOuterAngle;
    panner.coneOuterGain = Math.max(0, Math.min(1, src.coneOuterGain));

    if (allFinite(src.posX, src.posY, src.posZ)) {
      if (panner.positionX) {
        panner.positionX.value = src.posX;
        panner.positionY.value = src.posY;
        panner.positionZ.value = src.posZ;
      } else {
        panner.setPosition(src.posX, src.posY, src.posZ);
      }
    }

    if (allFinite(src.dirX, src.dirY, src.dirZ)) {
      if (panner.orientationX) {
        panner.orientationX.value = src.dirX;
        panner.orientationY.value = src.dirY;
        panner.orientationZ.value = src.dirZ;
      } else {
        panner.setOrientation(src.dirX, src.dirY, src.dirZ);
      }
    }
  }

  function ensureSourceGraph(src: SourceRecord): AudioNode | null {
    const ctx = ensureAudioContext();
    if (!ctx || !masterGain) return null;

    if (src.gainNode && src.gainNode.context !== ctx) {
      src.gainNode = null;
      src.pannerNode = null;
    }
    if (!src.gainNode) {
      src.gainNode = ctx.createGain();
      src.gainNode.gain.value = Math.max(0, src.gain);
      src.gainNode.connect(masterGain);
    }

    if (src.relative) {
      return src.gainNode;
    }

    if (src.pannerNode && src.pannerNode.context !== ctx) {
      src.pannerNode = null;
    }
    if (!src.pannerNode) {
      src.pannerNode = ctx.createPanner();
      // 'equalpower' is 10-20x cheaper than binaural 'HRTF' convolution on Web Audio threads.
      src.pannerNode.panningModel = 'equalpower';
      src.pannerNode.connect(src.gainNode);
    }
    applyPannerSettings(src);
    return src.pannerNode;
  }

  function stopNodeQuietly(node: AudioBufferSourceNode | null): void {
    if (!node) return;
    node.onended = null;
    try {
      node.stop();
    } catch {
      // Ignore already-stopped nodes.
    }
    try {
      node.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
  }

  function markChunkFinished(src: SourceRecord, chunk: QueuedChunk): void {
    if (!chunk.finished) {
      chunk.finished = true;
      src.totalFinished++;
    }
  }

  function syncStreamingState(src: SourceRecord): void {
    if (src.sourceType !== AL_STREAMING || src.state !== AL_PLAYING || !audioCtx) return;
    const now = audioCtx.currentTime;
    let allFinished = true;
    let changed = false;
    for (const chunk of src.queue) {
      if (!chunk.finished) {
        if (chunk.endTime > 0 && now >= chunk.endTime) {
          markChunkFinished(src, chunk);
          chunk.node = null;
          changed = true;
        } else {
          allFinished = false;
        }
      }
    }
    if (allFinished && src.queue.length > 0) {
      src.state = AL_STOPPED;
      src.nextScheduleTime = 0;
      changed = true;
    }
    if (changed) {
      emitSourceState(src);
    }
  }

  function scheduleStreamingChunks(src: SourceRecord): void {
    const ctx = ensureAudioContext();
    const target = ensureSourceGraph(src);
    if (!ctx || !target) return;

    const pitch = Math.max(0.01, src.pitch);
    const now = ctx.currentTime;
    let cursor = src.nextScheduleTime > now ? src.nextScheduleTime : now;

    for (const chunk of src.queue) {
      if (chunk.finished || chunk.node) continue;

      const buf = chunk.audioBuffer;
      if (!buf || buf.duration <= 0) {
        markChunkFinished(src, chunk);
        chunk.startTime = cursor;
        chunk.endTime = cursor;
        continue;
      }

      const startOff = Math.max(0, Math.min(buf.duration, chunk.offset));
      const remaining = Math.max(0, (buf.duration - startOff) / pitch);
      if (remaining <= 0) {
        markChunkFinished(src, chunk);
        chunk.startTime = cursor;
        chunk.endTime = cursor;
        continue;
      }

      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.playbackRate.value = pitch;
      node.connect(target);

      chunk.node = node;
      chunk.startTime = cursor;
      chunk.endTime = cursor + remaining;
      cursor = chunk.endTime;

      node.onended = () => {
        try {
          node.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        if (chunk.node === node) {
          chunk.node = null;
          markChunkFinished(src, chunk);
          syncStreamingState(src);
          emitSourceState(src);
        }
      };

      try {
        node.start(chunk.startTime, startOff);
      } catch {
        stopNodeQuietly(node);
        chunk.node = null;
        markChunkFinished(src, chunk);
      }
    }

    src.nextScheduleTime = cursor;
    syncStreamingState(src);
    emitSourceState(src);
  }

  function startStaticPlayback(src: SourceRecord, offsetSeconds: number): void {
    const ctx = ensureAudioContext();
    const target = ensureSourceGraph(src);
    const bufRecord = buffers.get(src.bufferId);
    if (!ctx || !target || !bufRecord?.audioBuffer) {
      src.state = AL_STOPPED;
      emitSourceState(src);
      return;
    }

    stopNodeQuietly(src.staticNode);
    src.staticNode = null;

    const abuf = bufRecord.audioBuffer;
    const pitch = Math.max(0.01, src.pitch);
    const clampedOffset = abuf.duration > 0 ? Math.max(0, offsetSeconds % abuf.duration) : 0;

    const node = ctx.createBufferSource();
    node.buffer = abuf;
    node.loop = src.looping;
    node.playbackRate.value = pitch;
    node.connect(target);

    src.staticNode = node;
    src.staticStartTime = ctx.currentTime;
    src.staticOffset = clampedOffset;
    src.state = AL_PLAYING;
    emitSourceState(src);

    node.onended = () => {
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      if (src.staticNode === node && !src.looping && src.state === AL_PLAYING) {
        src.staticNode = null;
        src.staticOffset = 0;
        src.state = AL_STOPPED;
        emitSourceState(src);
      }
    };

    try {
      node.start(0, clampedOffset);
    } catch {
      stopNodeQuietly(node);
      src.staticNode = null;
      src.staticOffset = 0;
      src.state = AL_STOPPED;
      emitSourceState(src);
    }
  }

  function createSourceRecord(id: number): SourceRecord {
    const record: SourceRecord = {
      id,
      state: AL_INITIAL,
      sourceType: AL_UNDETERMINED,
      bufferId: 0,
      looping: false,
      relative: false,
      pitch: 1,
      gain: 1,
      refDistance: 1,
      rolloffFactor: 1,
      maxDistance: 1e6,
      distanceModel: AL_INVERSE_DISTANCE_CLAMPED,
      posX: 0,
      posY: 0,
      posZ: 0,
      dirX: 0,
      dirY: 0,
      dirZ: 0,
      coneInnerAngle: 360,
      coneOuterAngle: 360,
      coneOuterGain: 0,
      gainNode: null,
      pannerNode: null,
      staticNode: null,
      staticStartTime: 0,
      staticOffset: 0,
      queue: [],
      nextScheduleTime: 0,
      totalFinished: 0,
      lastSeq: 0,
    };
    sources.set(id, record);
    emitSourceState(record);
    return record;
  }

  function resetStateKeepContext(): void {
    for (const src of sources.values()) {
      stopNodeQuietly(src.staticNode);
      src.staticNode = null;
      for (const chunk of src.queue) {
        stopNodeQuietly(chunk.node);
        chunk.node = null;
      }
      src.queue.length = 0;
      try {
        src.pannerNode?.disconnect();
        src.gainNode?.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      options?.onSourceDeleted?.(src.id);
    }
    sources.clear();
    buffers.clear();
    if (masterGain) {
      masterGain.gain.value = 1;
    }
    options?.onReset?.();
  }

  const controller: OpenALController = {
    ensureAudioContext,

    setSinkId(sinkId: string): void {
      desiredSinkId = sinkId || '';
      applySinkId(audioCtx, desiredSinkId);
    },

    getSampleRate(): number {
      return audioCtx?.sampleRate ?? 48000;
    },

    reset(): void {
      resetStateKeepContext();
      resumeAudio();
    },

    closeAll(): void {
      resetStateKeepContext();
      removeGestureResume();
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
        masterGain = null;
      }
    },

    genBuffers(count: number): number[] {
      const ids: number[] = [];
      for (let i = 0; i < count; i++) {
        const id = nextBufferId++;
        buffers.set(id, { id, audioBuffer: null });
        ids.push(id);
      }
      return ids;
    },

    deleteBuffers(ids: number[]): void {
      for (const id of ids) {
        buffers.delete(id);
      }
    },

    bufferData(bufId: number, format: number, pcm: Uint8Array, freq: number, allowCreate = false): number {
      let record = buffers.get(bufId);
      if (!record) {
        if (!allowCreate) {
          return AL_INVALID_NAME;
        }
        record = { id: bufId, audioBuffer: null };
        buffers.set(bufId, record);
      }
      if (pcm.byteLength <= 0) {
        record.audioBuffer = null;
        return AL_NO_ERROR;
      }

      let channels: number;
      let bytesPerSample: number;
      switch (format) {
        case AL_FORMAT_MONO8:
          channels = 1;
          bytesPerSample = 1;
          break;
        case AL_FORMAT_MONO16:
          channels = 1;
          bytesPerSample = 2;
          break;
        case AL_FORMAT_STEREO8:
          channels = 2;
          bytesPerSample = 1;
          break;
        case AL_FORMAT_STEREO16:
          channels = 2;
          bytesPerSample = 2;
          break;
        default:
          return AL_INVALID_ENUM;
      }

      const ctx = ensureAudioContext();
      if (!ctx) {
        record.audioBuffer = null;
        return AL_NO_ERROR;
      }

      const frameBytes = channels * bytesPerSample;
      const numFrames = Math.floor(pcm.byteLength / frameBytes);
      if (numFrames <= 0) {
        record.audioBuffer = null;
        return AL_NO_ERROR;
      }

      const sampleRate = Math.max(3000, Math.min(768000, freq | 0));
      const audioBuffer = ctx.createBuffer(channels, numFrames, sampleRate);

      if (bytesPerSample === 1) {
        for (let ch = 0; ch < channels; ch++) {
          const chData = audioBuffer.getChannelData(ch);
          for (let i = 0; i < numFrames; i++) {
            chData[i] = (pcm[i * channels + ch] - 128) * (1 / 128);
          }
        }
      } else if ((pcm.byteOffset & 1) === 0) {
        const samples = new Int16Array(pcm.buffer, pcm.byteOffset, numFrames * channels);
        const inv = 1 / 32768;
        if (channels === 1) {
          const chData = audioBuffer.getChannelData(0);
          for (let i = 0; i < numFrames; i++) {
            chData[i] = samples[i] * inv;
          }
        } else {
          const ch0 = audioBuffer.getChannelData(0);
          const ch1 = audioBuffer.getChannelData(1);
          for (let i = 0; i < numFrames; i++) {
            const j = i * 2;
            ch0[i] = samples[j] * inv;
            ch1[i] = samples[j + 1] * inv;
          }
        }
      } else {
        const view = new DataView(pcm.buffer, pcm.byteOffset, numFrames * frameBytes);
        const inv = 1 / 32768;
        for (let ch = 0; ch < channels; ch++) {
          const chData = audioBuffer.getChannelData(ch);
          for (let i = 0; i < numFrames; i++) {
            chData[i] = view.getInt16((i * channels + ch) * 2, true) * inv;
          }
        }
      }

      record.audioBuffer = audioBuffer;
      return AL_NO_ERROR;
    },

    genSources(explicitIds?: number[]): number[] {
      if (explicitIds) {
        for (const id of explicitIds) {
          createSourceRecord(id);
        }
        return explicitIds;
      }
      const id = nextSourceId++;
      createSourceRecord(id);
      return [id];
    },

    deleteSources(ids: number[]): void {
      for (const id of ids) {
        const src = sources.get(id);
        if (!src) continue;
        stopNodeQuietly(src.staticNode);
        src.staticNode = null;
        for (const chunk of src.queue) {
          stopNodeQuietly(chunk.node);
          chunk.node = null;
        }
        src.queue.length = 0;
        try {
          src.pannerNode?.disconnect();
          src.gainNode?.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
        sources.delete(src.id);
        options?.onSourceDeleted?.(src.id);
      }
    },

    sourcei(srcId: number, param: number, val: number): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      switch (param) {
        case AL_BUFFER:
          stopNodeQuietly(src.staticNode);
          src.staticNode = null;
          for (const chunk of src.queue) {
            markChunkFinished(src, chunk);
            stopNodeQuietly(chunk.node);
          }
          src.queue.length = 0;
          src.nextScheduleTime = 0;
          src.staticOffset = 0;
          src.bufferId = val;
          src.sourceType = val === 0 ? AL_UNDETERMINED : AL_STATIC;
          if (val === 0 && src.state !== AL_STOPPED) {
            src.state = AL_INITIAL;
          }
          emitSourceState(src);
          break;
        case AL_LOOPING:
          src.looping = val !== 0;
          if (src.staticNode) {
            src.staticNode.loop = src.looping;
          }
          break;
        case AL_SOURCE_RELATIVE:
          src.relative = val !== 0;
          break;
        case AL_DISTANCE_MODEL:
          src.distanceModel = val;
          applyPannerSettings(src);
          break;
        default:
          break;
      }
      return AL_NO_ERROR;
    },

    sourcef(srcId: number, param: number, val: number): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (!Number.isFinite(val)) return AL_INVALID_VALUE;
      switch (param) {
        case AL_GAIN:
          src.gain = Math.max(0, val);
          if (src.gainNode) {
            src.gainNode.gain.value = src.gain;
          }
          break;
        case AL_PITCH:
          src.pitch = Math.max(0.01, val);
          if (src.staticNode) {
            src.staticNode.playbackRate.value = src.pitch;
          }
          for (const chunk of src.queue) {
            if (chunk.node && !chunk.finished) {
              chunk.node.playbackRate.value = src.pitch;
            }
          }
          break;
        case AL_REFERENCE_DISTANCE:
          src.refDistance = Math.max(0, val);
          if (src.pannerNode && src.distanceModel !== AL_NONE) {
            const minRef = src.pannerNode.distanceModel === 'linear' ? 0 : 0.0001;
            const ref = Math.max(minRef, src.refDistance);
            src.pannerNode.refDistance = ref;
            if (src.pannerNode.maxDistance <= ref) {
              src.pannerNode.maxDistance = ref + 0.0001;
            }
          }
          break;
        case AL_ROLLOFF_FACTOR:
          src.rolloffFactor = Math.max(0, val);
          if (src.pannerNode && src.distanceModel !== AL_NONE) {
            src.pannerNode.rolloffFactor = src.rolloffFactor;
          }
          break;
        case AL_MAX_DISTANCE:
          src.maxDistance = Math.max(0, val);
          if (src.pannerNode && src.distanceModel !== AL_NONE) {
            src.pannerNode.maxDistance = Math.max(src.pannerNode.refDistance + 0.0001, src.maxDistance);
          }
          break;
        case AL_CONE_INNER_ANGLE:
          src.coneInnerAngle = val;
          if (src.pannerNode) src.pannerNode.coneInnerAngle = val;
          break;
        case AL_CONE_OUTER_ANGLE:
          src.coneOuterAngle = val;
          if (src.pannerNode) src.pannerNode.coneOuterAngle = val;
          break;
        case AL_CONE_OUTER_GAIN:
          src.coneOuterGain = val;
          if (src.pannerNode) src.pannerNode.coneOuterGain = Math.max(0, Math.min(1, val));
          break;
        case AL_MIN_GAIN:
        case AL_MAX_GAIN:
          break;
        default:
          break;
      }
      return AL_NO_ERROR;
    },

    sourcefv(srcId: number, param: number, vals: ArrayLike<number>): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (vals.length < 3) return AL_NO_ERROR;
      if (param === AL_POSITION) {
        if (!allFinite(vals[0], vals[1], vals[2])) return AL_INVALID_VALUE;
        src.posX = vals[0];
        src.posY = vals[1];
        src.posZ = vals[2];
        const panner = src.pannerNode;
        if (panner) {
          if (panner.positionX) {
            panner.positionX.value = vals[0];
            panner.positionY.value = vals[1];
            panner.positionZ.value = vals[2];
          } else {
            panner.setPosition(vals[0], vals[1], vals[2]);
          }
        }
      } else if (param === AL_DIRECTION) {
        if (!allFinite(vals[0], vals[1], vals[2])) return AL_INVALID_VALUE;
        src.dirX = vals[0];
        src.dirY = vals[1];
        src.dirZ = vals[2];
        const panner = src.pannerNode;
        if (panner) {
          if (panner.orientationX) {
            panner.orientationX.value = vals[0];
            panner.orientationY.value = vals[1];
            panner.orientationZ.value = vals[2];
          } else {
            panner.setOrientation(vals[0], vals[1], vals[2]);
          }
        }
      } else if (param === AL_VELOCITY) {
        // Web Audio PannerNode does not support Doppler velocity.
      }
      return AL_NO_ERROR;
    },

    sourcePlay(srcId: number): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (src.sourceType === AL_STREAMING) {
        src.state = AL_PLAYING;
        src.nextScheduleTime = audioCtx ? audioCtx.currentTime : 0;
        scheduleStreamingChunks(src);
        return AL_NO_ERROR;
      }
      if (src.bufferId !== 0) {
        const startOffset = src.state === AL_PAUSED ? src.staticOffset : 0;
        startStaticPlayback(src, startOffset);
      } else {
        emitSourceState(src);
      }
      return AL_NO_ERROR;
    },

    sourcePause(srcId: number): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (src.state !== AL_PLAYING) return AL_NO_ERROR;

      const now = audioCtx ? audioCtx.currentTime : 0;
      if (src.sourceType === AL_STREAMING) {
        for (const chunk of src.queue) {
          if (chunk.finished || !chunk.node) continue;
          if (now >= chunk.startTime) {
            const elapsed = (now - chunk.startTime) * Math.max(0.01, src.pitch);
            chunk.offset = Math.min(chunk.duration, chunk.offset + elapsed);
          }
          stopNodeQuietly(chunk.node);
          chunk.node = null;
        }
        src.nextScheduleTime = 0;
        src.state = AL_PAUSED;
        emitSourceState(src);
        return AL_NO_ERROR;
      }

      if (src.staticNode) {
        const buf = buffers.get(src.bufferId)?.audioBuffer;
        const elapsed = Math.max(0, now - src.staticStartTime) * Math.max(0.01, src.pitch);
        if (buf && buf.duration > 0) {
          src.staticOffset = src.looping
            ? (src.staticOffset + elapsed) % buf.duration
            : Math.min(buf.duration, src.staticOffset + elapsed);
        }
        stopNodeQuietly(src.staticNode);
        src.staticNode = null;
      }
      src.state = AL_PAUSED;
      emitSourceState(src);
      return AL_NO_ERROR;
    },

    sourceStop(srcId: number): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      stopNodeQuietly(src.staticNode);
      src.staticNode = null;
      src.staticOffset = 0;

      for (const chunk of src.queue) {
        stopNodeQuietly(chunk.node);
        chunk.node = null;
        markChunkFinished(src, chunk);
      }
      src.nextScheduleTime = 0;
      src.state = AL_STOPPED;
      emitSourceState(src);
      return AL_NO_ERROR;
    },

    getSourcei(srcId: number, param: number): { error: number; value: number } {
      const src = sources.get(srcId);
      if (!src) return { error: AL_INVALID_NAME, value: 0 };
      syncStreamingState(src);

      switch (param) {
        case AL_SOURCE_STATE:
          return { error: AL_NO_ERROR, value: src.state };
        case AL_BUFFERS_QUEUED:
          return { error: AL_NO_ERROR, value: src.queue.length };
        case AL_BUFFERS_PROCESSED: {
          let processed = 0;
          for (const chunk of src.queue) {
            if (chunk.finished) processed++;
            else break;
          }
          return { error: AL_NO_ERROR, value: processed };
        }
        case AL_BUFFER:
          return { error: AL_NO_ERROR, value: src.bufferId };
        case AL_LOOPING:
          return { error: AL_NO_ERROR, value: src.looping ? 1 : 0 };
        case AL_SOURCE_RELATIVE:
          return { error: AL_NO_ERROR, value: src.relative ? 1 : 0 };
        case AL_SOURCE_TYPE:
          return { error: AL_NO_ERROR, value: src.sourceType };
        case AL_DISTANCE_MODEL:
          return { error: AL_NO_ERROR, value: src.distanceModel };
        default:
          return { error: AL_NO_ERROR, value: 0 };
      }
    },

    sourceQueueBuffers(srcId: number, bufferIds: number[]): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (bufferIds.length === 0) return AL_NO_ERROR;

      src.sourceType = AL_STREAMING;
      for (const bufferId of bufferIds) {
        const abuf = buffers.get(bufferId)?.audioBuffer ?? null;
        src.queue.push({
          bufferId,
          audioBuffer: abuf,
          offset: 0,
          startTime: 0,
          endTime: 0,
          duration: abuf?.duration ?? 0,
          node: null,
          finished: false,
        });
      }

      if (src.state === AL_PLAYING) {
        scheduleStreamingChunks(src);
      }
      return AL_NO_ERROR;
    },

    sourceUnqueueBuffers(srcId: number, count: number, outIds?: Int32Array): number {
      const src = sources.get(srcId);
      if (!src) return AL_INVALID_NAME;
      if (count <= 0) return AL_NO_ERROR;
      syncStreamingState(src);

      for (let i = 0; i < count; i++) {
        const head = src.queue[0];
        if (!head || (!head.finished && outIds)) {
          return AL_INVALID_VALUE;
        }
        src.queue.shift();
        if (outIds) {
          outIds[i] = head.bufferId;
        }
      }
      return AL_NO_ERROR;
    },

    listener3f(param: number, x: number, y: number, z: number): number {
      if (!allFinite(x, y, z)) return AL_INVALID_VALUE;
      const ctx = ensureAudioContext();
      if (!ctx) return AL_NO_ERROR;
      const listener = ctx.listener;
      if (param === AL_POSITION) {
        if (listener.positionX) {
          listener.positionX.value = x;
          listener.positionY.value = y;
          listener.positionZ.value = z;
        } else {
          listener.setPosition(x, y, z);
        }
      }
      return AL_NO_ERROR;
    },

    listenerfv(param: number, vals: ArrayLike<number>): number {
      const ctx = ensureAudioContext();
      if (!ctx) return AL_NO_ERROR;
      const listener = ctx.listener;

      if (param === AL_POSITION && vals.length >= 3) {
        if (!allFinite(vals[0], vals[1], vals[2])) return AL_INVALID_VALUE;
        if (listener.positionX) {
          listener.positionX.value = vals[0];
          listener.positionY.value = vals[1];
          listener.positionZ.value = vals[2];
        } else {
          listener.setPosition(vals[0], vals[1], vals[2]);
        }
      } else if (param === AL_ORIENTATION && vals.length >= 6) {
        if (!allFinite(vals[0], vals[1], vals[2]) || !allFinite(vals[3], vals[4], vals[5])) {
          return AL_INVALID_VALUE;
        }
        if (listener.forwardX) {
          listener.forwardX.value = vals[0];
          listener.forwardY.value = vals[1];
          listener.forwardZ.value = vals[2];
          listener.upX.value = vals[3];
          listener.upY.value = vals[4];
          listener.upZ.value = vals[5];
        } else {
          listener.setOrientation(vals[0], vals[1], vals[2], vals[3], vals[4], vals[5]);
        }
      } else if (param === AL_GAIN && vals.length >= 1 && masterGain) {
        if (!Number.isFinite(vals[0])) return AL_INVALID_VALUE;
        masterGain.gain.value = Math.max(0, vals[0]);
      } else if (param === AL_VELOCITY) {
        // Web Audio AudioListener does not support Doppler velocity.
      }
      return AL_NO_ERROR;
    },

    applyCommand(command: WorkerAudioCommand): void {
      switch (command.cmd) {
        case 'alcOpen': {
          const ctx = ensureAudioContext();
          if (command.sinkId !== undefined) {
            desiredSinkId = command.sinkId || '';
          }
          if (desiredSinkId) {
            applySinkId(ctx, desiredSinkId);
          }
          break;
        }
        case 'alcClose':
          // Keep the unlocked AudioContext alive across Minecraft resource pack / SoundEngine
          // reloads so Web Audio never gets stuck suspended after alcCloseDevice -> alcOpenDevice.
          controller.reset();
          break;
        case 'alBufferData':
          controller.bufferData(command.bufferId, command.format, new Uint8Array(command.pcm), command.freq, true);
          break;
        case 'alDeleteBuffers':
          controller.deleteBuffers(command.bufferIds);
          break;
        case 'alGenSources':
          controller.genSources(command.sourceIds);
          break;
        case 'alDeleteSources':
          controller.deleteSources(command.sourceIds);
          break;
        case 'alSourcei': {
          if (command.seq !== undefined) {
            const s = sources.get(command.sourceId);
            if (s && command.seq > s.lastSeq) s.lastSeq = command.seq;
          }
          controller.sourcei(command.sourceId, command.param, command.value);
          break;
        }
        case 'alSourcef':
          controller.sourcef(command.sourceId, command.param, command.value);
          break;
        case 'alSourcefv':
          controller.sourcefv(command.sourceId, command.param, command.values);
          break;
        case 'alSourcePlay': {
          if (command.seq !== undefined) {
            const s = sources.get(command.sourceId);
            if (s && command.seq > s.lastSeq) s.lastSeq = command.seq;
          }
          controller.sourcePlay(command.sourceId);
          break;
        }
        case 'alSourcePause': {
          if (command.seq !== undefined) {
            const s = sources.get(command.sourceId);
            if (s && command.seq > s.lastSeq) s.lastSeq = command.seq;
          }
          controller.sourcePause(command.sourceId);
          break;
        }
        case 'alSourceStop': {
          if (command.seq !== undefined) {
            const s = sources.get(command.sourceId);
            if (s && command.seq > s.lastSeq) s.lastSeq = command.seq;
          }
          controller.sourceStop(command.sourceId);
          break;
        }
        case 'alSourceQueueBuffers':
          controller.sourceQueueBuffers(command.sourceId, command.bufferIds);
          break;
        case 'alSourceUnqueueBuffers':
          controller.sourceUnqueueBuffers(command.sourceId, command.bufferIds.length);
          break;
        case 'alListener3f':
          controller.listener3f(command.param, command.x, command.y, command.z);
          break;
        case 'alListenerfv':
          controller.listenerfv(command.param, command.values);
          break;
      }
    },
  };

  return controller;
}

interface WorkerSourceMirror {
  id: number;
  state: number;
  sourceType: number;
  bufferId: number;
  looping: boolean;
  relative: boolean;
  distanceModel: number;
  queue: number[];
  totalUnqueued: number;
  commandSeq: number;
}

/**
 * Create the OpenAL bridge (`org.lwjgl.openal.OpenALBridge`), either directly backed by
 * Main-Thread Web Audio API or bridged via `WorkerAudioBridge` inside a Dedicated Worker.
 */
export function createOpenALNatives(audioBridge?: WorkerAudioBridge): NativeRegistry {
  let nextDeviceId = 1;
  let nextContextId = 1;
  let currentContextId = 0;
  let nextRemoteBufferId = 1;
  let nextRemoteSourceId = 1;

  const devices = new Set<number>();
  const contexts = new Map<number, number>();
  const remoteBuffers = new Set<number>();
  const remoteSources = new Map<number, WorkerSourceMirror>();
  const controller = audioBridge ? null : createOpenALController();

  let mainThreadDevices: AudioOutputDeviceInfo[] = [
    { sinkId: '', label: DEFAULT_AUDIO_DEVICE_LABEL },
  ];
  let activeDeviceLabel = DEFAULT_AUDIO_DEVICE_LABEL;
  if (!audioBridge) {
    const refreshMainDevices = () => {
      void enumerateAudioOutputDevices().then((list) => {
        if (list.length > 0) mainThreadDevices = list;
      });
    };
    refreshMainDevices();
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', refreshMainDevices);
    }
  }

  function getKnownDevices(): AudioOutputDeviceInfo[] {
    const list = audioBridge?.getAudioDevices?.();
    if (list && list.length > 0) return list;
    return mainThreadDevices;
  }

  let lastAlcError = ALC_NO_ERROR;
  let lastAlError = AL_NO_ERROR;

  function syncRemoteStateFromSab(src: WorkerSourceMirror): number {
    if (!audioBridge) return src.totalUnqueued;
    const remote = audioBridge.readSourceState(src.id);
    if (!remote) return 0;

    if (remote.seq >= src.commandSeq) {
      src.state = remote.state;
    }

    return Math.max(0, Math.min(src.queue.length, remote.processed - src.totalUnqueued));
  }

  return {
    Java_org_lwjgl_openal_OpenALBridge_alcOpenDevice(
      _lib: unknown,
      devName: string | null,
    ): number {
      lastAlcError = ALC_NO_ERROR;
      const list = getKnownDevices();
      const matched = devName
        ? list.find((d) => d.label === devName || d.sinkId === devName)
        : list[0];
      const sinkId = matched?.sinkId ?? '';
      activeDeviceLabel = matched?.label ?? list[0]?.label ?? DEFAULT_AUDIO_DEVICE_LABEL;
      if (audioBridge) {
        audioBridge.send({ cmd: 'alcOpen', sampleRate: 48000, sinkId });
      } else {
        controller!.ensureAudioContext();
        controller!.setSinkId(sinkId);
      }
      const id = nextDeviceId++;
      devices.add(id);
      return id;
    },

    Java_org_lwjgl_openal_OpenALBridge_alcCloseDevice(_lib: unknown, dev: Long): boolean {
      const devId = asLongNumber(dev);
      if (!devices.has(devId)) {
        lastAlcError = ALC_INVALID_DEVICE;
        return false;
      }
      devices.delete(devId);
      for (const [ctxId, dId] of contexts.entries()) {
        if (dId === devId) {
          contexts.delete(ctxId);
          if (currentContextId === ctxId) {
            currentContextId = 0;
          }
        }
      }
      if (devices.size === 0) {
        if (audioBridge) {
          remoteBuffers.clear();
          remoteSources.clear();
          audioBridge.send({ cmd: 'alcClose' });
        } else {
          controller!.reset();
        }
      }
      return true;
    },

    Java_org_lwjgl_openal_OpenALBridge_alcCreateContext(
      _lib: unknown,
      dev: Long,
      _attrs: Int32Array | null,
    ): number {
      const devId = asLongNumber(dev);
      if (!devices.has(devId)) {
        lastAlcError = ALC_INVALID_DEVICE;
        return 0;
      }
      if (!audioBridge) {
        controller!.ensureAudioContext();
      }
      const ctxId = nextContextId++;
      contexts.set(ctxId, devId);
      lastAlcError = ALC_NO_ERROR;
      return ctxId;
    },

    Java_org_lwjgl_openal_OpenALBridge_alcMakeContextCurrent(_lib: unknown, ctx: Long): boolean {
      const ctxId = asLongNumber(ctx);
      if (ctxId !== 0 && !contexts.has(ctxId)) {
        lastAlcError = ALC_INVALID_CONTEXT;
        return false;
      }
      currentContextId = ctxId;
      if (ctxId !== 0 && !audioBridge) {
        controller!.ensureAudioContext();
      }
      lastAlcError = ALC_NO_ERROR;
      return true;
    },

    Java_org_lwjgl_openal_OpenALBridge_alcDestroyContext(_lib: unknown, ctx: Long): void {
      const ctxId = asLongNumber(ctx);
      contexts.delete(ctxId);
      if (currentContextId === ctxId) {
        currentContextId = 0;
      }
    },

    Java_org_lwjgl_openal_OpenALBridge_alcGetError(_lib: unknown, _dev: Long): number {
      const err = lastAlcError;
      lastAlcError = ALC_NO_ERROR;
      return err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alcGetString(
      _lib: unknown,
      dev: Long,
      param: number,
    ): string {
      const list = getKnownDevices();
      const devId = asLongNumber(dev);
      switch (param) {
        case ALC_DEVICE_SPECIFIER:
          if (devId !== 0) {
            return activeDeviceLabel;
          }
          return `${list.map((d) => d.label).join('\0')}\0`;
        case ALC_ALL_DEVICES_SPECIFIER:
          return `${list.map((d) => d.label).join('\0')}\0`;
        case ALC_DEFAULT_DEVICE_SPECIFIER:
        case ALC_DEFAULT_ALL_DEVICES_SPECIFIER:
          return list[0]?.label ?? DEFAULT_AUDIO_DEVICE_LABEL;
        case ALC_EXTENSIONS:
          return Array.from(SUPPORTED_ALC_EXTENSIONS).join(' ');
        default:
          return '';
      }
    },

    Java_org_lwjgl_openal_OpenALBridge_alcGetInteger(
      _lib: unknown,
      _dev: Long,
      param: number,
    ): number {
      switch (param) {
        case ALC_MAJOR_VERSION:
          return 1;
        case ALC_MINOR_VERSION:
          return 1;
        case ALC_ATTRIBUTES_SIZE:
          return 1;
        case ALC_ALL_ATTRIBUTES:
          return 0;
        case ALC_FREQUENCY:
          return audioBridge ? 48000 : controller!.getSampleRate();
        case ALC_REFRESH:
          return 60;
        case ALC_SYNC:
          return ALC_FALSE;
        case ALC_MONO_SOURCES:
          return 255;
        case ALC_STEREO_SOURCES:
          return 64;
        case ALC_CONNECTED:
          return ALC_TRUE;
        case ALC_HRTF_STATUS_SOFT:
        case ALC_NUM_HRTF_SPECIFIERS_SOFT:
          return 0;
        default:
          return 0;
      }
    },

    Java_org_lwjgl_openal_OpenALBridge_alcIsExtensionPresent(
      _lib: unknown,
      _dev: Long,
      ext: string | null,
    ): boolean {
      if (!ext) return false;
      if (ext === 'ALC_SOFT_system_events') return false;
      return SUPPORTED_ALC_EXTENSIONS.has(ext);
    },

    Java_org_lwjgl_openal_OpenALBridge_alGenBuffers(_lib: unknown, out: Int32Array | null): void {
      if (!out) return;
      if (audioBridge) {
        for (let i = 0; i < out.length; i++) {
          const id = nextRemoteBufferId++;
          remoteBuffers.add(id);
          out[i] = id;
        }
        return;
      }
      const ids = controller!.genBuffers(out.length);
      for (let i = 0; i < ids.length; i++) {
        out[i] = ids[i];
      }
    },

    Java_org_lwjgl_openal_OpenALBridge_alDeleteBuffers(
      _lib: unknown,
      bufs: Int32Array | null,
    ): void {
      if (!bufs) return;
      const ids = Array.from(bufs);
      if (audioBridge) {
        for (const id of ids) remoteBuffers.delete(id);
        audioBridge.send({ cmd: 'alDeleteBuffers', bufferIds: ids });
        return;
      }
      controller!.deleteBuffers(ids);
    },

    Java_org_lwjgl_openal_OpenALBridge_alBufferData(
      _lib: unknown,
      buf: number,
      format: number,
      slab: Int8Array | null,
      offset: number,
      size: number,
      freq: number,
    ): void {
      if (audioBridge) {
        if (!remoteBuffers.has(buf)) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        if (
          format !== AL_FORMAT_MONO8 &&
          format !== AL_FORMAT_MONO16 &&
          format !== AL_FORMAT_STEREO8 &&
          format !== AL_FORMAT_STEREO16
        ) {
          lastAlError = AL_INVALID_ENUM;
          return;
        }
        const copy =
          slab && size > 0
            ? new Uint8Array(slab.buffer, slab.byteOffset + offset, size).slice()
            : new Uint8Array(0);
        audioBridge.send(
          {
            cmd: 'alBufferData',
            bufferId: buf,
            format,
            freq,
            pcm: copy.buffer,
          },
          [copy.buffer],
        );
        return;
      }

      const pcm =
        slab && size > 0
          ? new Uint8Array(slab.buffer, slab.byteOffset + offset, size)
          : new Uint8Array(0);
      const err = controller!.bufferData(buf, format, pcm, freq, false);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alGenSources(_lib: unknown, out: Int32Array | null): void {
      if (!out) return;
      if (audioBridge) {
        const ids: number[] = [];
        for (let i = 0; i < out.length; i++) {
          const id = nextRemoteSourceId++;
          ids.push(id);
          out[i] = id;
          remoteSources.set(id, {
            id,
            state: AL_INITIAL,
            sourceType: AL_UNDETERMINED,
            bufferId: 0,
            looping: false,
            relative: false,
            distanceModel: AL_INVERSE_DISTANCE_CLAMPED,
            queue: [],
            totalUnqueued: 0,
            commandSeq: 0,
          });
        }
        audioBridge.send({ cmd: 'alGenSources', sourceIds: ids });
        return;
      }
      for (let i = 0; i < out.length; i++) {
        out[i] = controller!.genSources()[0];
      }
    },

    Java_org_lwjgl_openal_OpenALBridge_alDeleteSources(
      _lib: unknown,
      srcs: Int32Array | null,
    ): void {
      if (!srcs) return;
      const ids = Array.from(srcs);
      if (audioBridge) {
        for (const id of ids) remoteSources.delete(id);
        audioBridge.send({ cmd: 'alDeleteSources', sourceIds: ids });
        return;
      }
      controller!.deleteSources(ids);
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourcei(
      _lib: unknown,
      srcId: number,
      param: number,
      val: number,
    ): void {
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        let seq: number | undefined;
        switch (param) {
          case AL_BUFFER:
            src.totalUnqueued += src.queue.length;
            src.queue.length = 0;
            src.bufferId = val;
            src.sourceType = val === 0 ? AL_UNDETERMINED : AL_STATIC;
            if (val === 0 && src.state !== AL_STOPPED) {
              src.state = AL_INITIAL;
            }
            seq = ++src.commandSeq;
            break;
          case AL_LOOPING:
            src.looping = val !== 0;
            break;
          case AL_SOURCE_RELATIVE:
            src.relative = val !== 0;
            break;
          case AL_DISTANCE_MODEL:
            src.distanceModel = val;
            break;
          default:
            break;
        }
        audioBridge.send({ cmd: 'alSourcei', sourceId: srcId, param, value: val, seq });
        return;
      }
      const err = controller!.sourcei(srcId, param, val);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourcef(
      _lib: unknown,
      srcId: number,
      param: number,
      val: number,
    ): void {
      if (audioBridge) {
        if (!remoteSources.has(srcId)) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        if (!Number.isFinite(val)) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        audioBridge.send({ cmd: 'alSourcef', sourceId: srcId, param, value: val });
        return;
      }
      const err = controller!.sourcef(srcId, param, val);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourcefv(
      _lib: unknown,
      srcId: number,
      param: number,
      vals: Float32Array | null,
    ): void {
      if (audioBridge) {
        if (!remoteSources.has(srcId)) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        if (!vals || vals.length < 3) return;
        if ((param === AL_POSITION || param === AL_DIRECTION) && !allFinite(vals[0], vals[1], vals[2])) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        audioBridge.send({ cmd: 'alSourcefv', sourceId: srcId, param, values: Array.from(vals) });
        return;
      }
      if (!vals) {
        if (!controller!.getSourcei(srcId, AL_SOURCE_STATE)) return;
        return;
      }
      const err = controller!.sourcefv(srcId, param, vals);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourcePlay(_lib: unknown, srcId: number): void {
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        if (src.sourceType === AL_STREAMING || src.bufferId !== 0) {
          src.state = AL_PLAYING;
        }
        const seq = ++src.commandSeq;
        audioBridge.send({ cmd: 'alSourcePlay', sourceId: srcId, seq });
        return;
      }
      const err = controller!.sourcePlay(srcId);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourcePause(_lib: unknown, srcId: number): void {
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        if (src.state === AL_PLAYING) src.state = AL_PAUSED;
        const seq = ++src.commandSeq;
        audioBridge.send({ cmd: 'alSourcePause', sourceId: srcId, seq });
        return;
      }
      const err = controller!.sourcePause(srcId);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourceStop(_lib: unknown, srcId: number): void {
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        src.state = AL_STOPPED;
        const seq = ++src.commandSeq;
        audioBridge.send({ cmd: 'alSourceStop', sourceId: srcId, seq });
        return;
      }
      const err = controller!.sourceStop(srcId);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alGetSourcei(
      _lib: unknown,
      srcId: number,
      param: number,
    ): number {
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return 0;
        }
        const processed = syncRemoteStateFromSab(src);
        switch (param) {
          case AL_SOURCE_STATE:
            return src.state;
          case AL_BUFFERS_QUEUED:
            return src.queue.length;
          case AL_BUFFERS_PROCESSED:
            return processed;
          case AL_BUFFER:
            return src.bufferId;
          case AL_LOOPING:
            return src.looping ? 1 : 0;
          case AL_SOURCE_RELATIVE:
            return src.relative ? 1 : 0;
          case AL_SOURCE_TYPE:
            return src.sourceType;
          case AL_DISTANCE_MODEL:
            return src.distanceModel;
          default:
            return 0;
        }
      }
      const res = controller!.getSourcei(srcId, param);
      if (res.error !== AL_NO_ERROR) lastAlError = res.error;
      return res.value;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourceQueueBuffers(
      _lib: unknown,
      srcId: number,
      bufs: Int32Array | null,
    ): void {
      if (!bufs || bufs.length === 0) return;
      const ids = Array.from(bufs);
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        src.sourceType = AL_STREAMING;
        src.queue.push(...ids);
        audioBridge.send({ cmd: 'alSourceQueueBuffers', sourceId: srcId, bufferIds: ids });
        return;
      }
      const err = controller!.sourceQueueBuffers(srcId, ids);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alSourceUnqueueBuffers(
      _lib: unknown,
      srcId: number,
      bufs: Int32Array | null,
    ): void {
      if (!bufs || bufs.length === 0) return;
      if (audioBridge) {
        const src = remoteSources.get(srcId);
        if (!src) {
          lastAlError = AL_INVALID_NAME;
          return;
        }
        const available = syncRemoteStateFromSab(src);
        if (available < bufs.length || src.queue.length < bufs.length) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        const shifted = src.queue.splice(0, bufs.length);
        src.totalUnqueued += shifted.length;
        for (let i = 0; i < shifted.length; i++) {
          bufs[i] = shifted[i];
        }
        audioBridge.send({ cmd: 'alSourceUnqueueBuffers', sourceId: srcId, bufferIds: shifted });
        return;
      }
      const err = controller!.sourceUnqueueBuffers(srcId, bufs.length, bufs);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alListener3f(
      _lib: unknown,
      param: number,
      x: number,
      y: number,
      z: number,
    ): void {
      if (audioBridge) {
        if (!allFinite(x, y, z)) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        audioBridge.send({ cmd: 'alListener3f', param, x, y, z });
        return;
      }
      const err = controller!.listener3f(param, x, y, z);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alListenerfv(
      _lib: unknown,
      param: number,
      vals: Float32Array | null,
    ): void {
      if (!vals) return;
      if (audioBridge) {
        if (param === AL_POSITION && vals.length >= 3 && !allFinite(vals[0], vals[1], vals[2])) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        if (
          param === AL_ORIENTATION &&
          vals.length >= 6 &&
          (!allFinite(vals[0], vals[1], vals[2]) || !allFinite(vals[3], vals[4], vals[5]))
        ) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        if (param === AL_GAIN && vals.length >= 1 && !Number.isFinite(vals[0])) {
          lastAlError = AL_INVALID_VALUE;
          return;
        }
        audioBridge.send({ cmd: 'alListenerfv', param, values: Array.from(vals) });
        return;
      }
      const err = controller!.listenerfv(param, vals);
      if (err !== AL_NO_ERROR) lastAlError = err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alGetError(_lib: unknown): number {
      const err = lastAlError;
      lastAlError = AL_NO_ERROR;
      return err;
    },

    Java_org_lwjgl_openal_OpenALBridge_alEnable(_lib: unknown, _cap: number): void {
      // AL_SOURCE_DISTANCE_MODEL (0x200) is always enabled per-source via PannerNode.
    },
  };
}
