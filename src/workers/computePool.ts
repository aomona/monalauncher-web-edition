import { decodeImageBytes, type DecodedImageResult } from '../natives/imageDecode';
import {
  evalPerlinSample,
  SAB_CTRL_STRIDE,
  SAB_OP_PERLIN_GRID,
  SAB_PERLIN_COORDS_FLOAT_OFFSET,
  SAB_PERLIN_COORDS_INT_OFFSET,
  SAB_PERLIN_DATA_BYTES,
  SAB_PERLIN_MAX_SAMPLES,
  SAB_PERLIN_OUT_FLOAT_OFFSET,
} from '../natives/perlin';
import { unpackShaderIr } from '../natives/shader';
import { translateIrToWgsl, type WgslTranslationResult } from '../natives/wgsl';

export interface ComputePoolStats {
  workerCount: number;
  sabReady: boolean;
  imagesDecoded: number;
  shadersTranslated: number;
  sabSyncDispatches: number;
}

export interface ComputePool {
  decodeImage(bytes: Uint8Array, desiredComp: number, transferInput?: boolean): Promise<DecodedImageResult>;
  translateWgsl(
    irBytes: Int8Array,
    opts?: { flipClipY?: boolean; uniformBindingMap?: Map<string, number> },
  ): Promise<WgslTranslationResult>;
  evalPerlinGridSync(
    perms: ArrayLike<number>,
    coordsInt: Int32Array,
    coordsFloat: Float32Array,
    count: number,
    out: Float32Array,
  ): void;
  getStats(): ComputePoolStats;
  terminate(): void;
}

interface PendingTask {
  workerIdx: number;
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

export function createComputePool(options?: { workerCount?: number; enableSab?: boolean }): ComputePool {
  const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const requestedCount = options?.workerCount ?? Math.max(2, Math.min(4, hw - 2));
  const asyncWorkers: Worker[] = [];
  const workerInFlight: number[] = [];
  const sabWorkers: Worker[] = [];
  const pending = new Map<number, PendingTask>();

  let nextTaskId = 1;
  let rrIdx = 0;
  let terminated = false;
  let imagesDecoded = 0;
  let shadersTranslated = 0;
  let sabSyncDispatches = 0;

  let sabReady = false;
  let sabCtrl: Int32Array | null = null;
  let sabDataI32: Int32Array | null = null;
  let sabDataF32: Float32Array | null = null;

  const canSpawnWorker = typeof Worker !== 'undefined';

  if (canSpawnWorker && requestedCount > 0) {
    for (let i = 0; i < requestedCount; i++) {
      try {
        const wIdx = asyncWorkers.length;
        const w = new Worker(new URL('./computeWorker.ts', import.meta.url), { type: 'module' });
        w.onmessage = (ev: MessageEvent<{ id?: number; ok?: boolean; error?: string }>) => {
          const msg = ev.data;
          if (!msg || typeof msg.id !== 'number') return;
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          workerInFlight[entry.workerIdx] = Math.max(0, (workerInFlight[entry.workerIdx] ?? 1) - 1);
          if (msg.ok) {
            entry.resolve(msg);
          } else {
            entry.reject(new Error(msg.error || 'Compute worker task failed'));
          }
        };
        w.onerror = () => {
          // Reject any tasks stuck on this worker so callers fall back inline cleanly.
          for (const [taskId, entry] of pending) {
            if (entry.workerIdx === wIdx) {
              pending.delete(taskId);
              entry.reject(new Error('Compute worker error'));
            }
          }
          workerInFlight[wIdx] = 0;
        };
        asyncWorkers.push(w);
        workerInFlight.push(0);
      } catch {
        break;
      }
    }
  }

  // Only enable synchronous Atomics.wait SAB compute workers inside a parent Worker (where Atomics.wait is permitted).
  const allowSab =
    (options?.enableSab ?? true) &&
    canSpawnWorker &&
    typeof SharedArrayBuffer !== 'undefined' &&
    typeof Atomics !== 'undefined' &&
    typeof Atomics.wait === 'function' &&
    typeof document === 'undefined' &&
    asyncWorkers.length > 0;

  if (allowSab) {
    try {
      const sabCount = Math.min(2, requestedCount);
      const ctrlSab = new SharedArrayBuffer(sabCount * SAB_CTRL_STRIDE * 4);
      const dataSab = new SharedArrayBuffer(SAB_PERLIN_DATA_BYTES);
      sabCtrl = new Int32Array(ctrlSab);
      sabDataI32 = new Int32Array(dataSab);
      sabDataF32 = new Float32Array(dataSab);

      for (let i = 0; i < sabCount; i++) {
        const sw = new Worker(new URL('./computeWorker.ts', import.meta.url), { type: 'module' });
        sw.postMessage({ type: 'initSab', ctrlSab, dataSab, workerIndex: i });
        sabWorkers.push(sw);
      }
      sabReady = sabWorkers.length > 0;
    } catch {
      sabReady = false;
      for (const sw of sabWorkers) sw.terminate();
      sabWorkers.length = 0;
    }
  }

  function runOnWorker<T>(buildMsg: (id: number) => { payload: unknown; transfer?: Transferable[] }): Promise<T> {
    if (terminated || asyncWorkers.length === 0) {
      return Promise.reject(new Error('No compute workers available'));
    }
    // Dispatch to the least-loaded worker (breaking ties round-robin)
    let bestIdx = rrIdx % asyncWorkers.length;
    let bestLoad = workerInFlight[bestIdx] ?? 0;
    for (let k = 1; k < asyncWorkers.length; k++) {
      const idx = (rrIdx + k) % asyncWorkers.length;
      const load = workerInFlight[idx] ?? 0;
      if (load < bestLoad) {
        bestLoad = load;
        bestIdx = idx;
      }
    }
    rrIdx = (bestIdx + 1) % asyncWorkers.length;
    const worker = asyncWorkers[bestIdx];
    const id = nextTaskId++;
    const { payload, transfer } = buildMsg(id);
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { workerIdx: bestIdx, resolve, reject });
      workerInFlight[bestIdx] = (workerInFlight[bestIdx] ?? 0) + 1;
      try {
        if (transfer && transfer.length > 0) {
          worker.postMessage(payload, transfer);
        } else {
          worker.postMessage(payload);
        }
      } catch (err) {
        pending.delete(id);
        workerInFlight[bestIdx] = Math.max(0, (workerInFlight[bestIdx] ?? 1) - 1);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  return {
    async decodeImage(bytes: Uint8Array, desiredComp: number, transferInput = false): Promise<DecodedImageResult> {
      if (!terminated && asyncWorkers.length > 0) {
        try {
          const canTransferDirect =
            transferInput &&
            bytes.byteOffset === 0 &&
            bytes.byteLength === bytes.buffer.byteLength &&
            bytes.buffer instanceof ArrayBuffer;
          const transferBuf = canTransferDirect ? bytes.buffer : bytes.slice().buffer;
          const res = await runOnWorker<{
            width: number;
            height: number;
            srcChannels: number;
            outputChannels: number;
            data: ArrayBuffer;
          }>((id) => ({
            payload: { type: 'decodeImage', id, bytes: transferBuf, desiredComp },
            transfer: [transferBuf],
          }));
          imagesDecoded++;
          return {
            width: res.width,
            height: res.height,
            srcChannels: res.srcChannels,
            outputChannels: res.outputChannels,
            data: new Uint8Array(res.data),
          };
        } catch {
          // Fall back inline on any worker issue (only if input buffer wasn't detached).
          if (bytes.byteLength === 0) {
            throw new Error('Image decode worker failed after input buffer transfer');
          }
        }
      }
      imagesDecoded++;
      return decodeImageBytes(bytes, desiredComp);
    },

    async translateWgsl(irBytes, opts) {
      if (!terminated && asyncWorkers.length > 0) {
        try {
          const copy = new Int8Array(irBytes.byteLength);
          copy.set(irBytes);
          const uniformBindings = opts?.uniformBindingMap
            ? Array.from(opts.uniformBindingMap.entries())
            : undefined;
          const res = await runOnWorker<{ result: WgslTranslationResult }>((id) => ({
            payload: {
              type: 'translateWgsl',
              id,
              irBytes: copy.buffer,
              flipClipY: opts?.flipClipY ?? true,
              uniformBindings,
            },
            transfer: [copy.buffer],
          }));
          shadersTranslated++;
          return res.result;
        } catch {
          // Fall back inline cleanly.
        }
      }
      shadersTranslated++;
      const ir = unpackShaderIr(irBytes, 0, irBytes.byteLength);
      return translateIrToWgsl(ir, opts);
    },

    evalPerlinGridSync(perms, coordsInt, coordsFloat, count, out): void {
      if (count <= 0) return;
      if (sabReady && sabCtrl && sabDataI32 && sabDataF32 && count <= SAB_PERLIN_MAX_SAMPLES && count >= 64) {
        for (let i = 0; i < 256; i++) {
          sabDataI32[i] = perms[i] | 0;
        }
        sabDataI32.set(coordsInt.subarray(0, count * 3), SAB_PERLIN_COORDS_INT_OFFSET);
        sabDataF32.set(coordsFloat.subarray(0, count * 4), SAB_PERLIN_COORDS_FLOAT_OFFSET);

        const n = sabWorkers.length;
        const step = Math.ceil(count / n);
        for (let w = 0; w < n; w++) {
          const start = w * step;
          const end = Math.min(count, start + step);
          const base = w * SAB_CTRL_STRIDE;
          Atomics.store(sabCtrl, base + 1, SAB_OP_PERLIN_GRID);
          Atomics.store(sabCtrl, base + 2, start);
          Atomics.store(sabCtrl, base + 3, end);
          Atomics.store(sabCtrl, base, 1);
          Atomics.notify(sabCtrl, base, 1);
        }
        for (let w = 0; w < n; w++) {
          const base = w * SAB_CTRL_STRIDE;
          while (Atomics.load(sabCtrl, base) !== 2) {
            Atomics.wait(sabCtrl, base, 1, 5);
          }
          Atomics.store(sabCtrl, base, 0);
        }
        out.set(sabDataF32.subarray(SAB_PERLIN_OUT_FLOAT_OFFSET, SAB_PERLIN_OUT_FLOAT_OFFSET + count));
        sabSyncDispatches++;
        return;
      }

      for (let i = 0; i < count; i++) {
        out[i] = evalPerlinSample(
          perms,
          coordsInt[i * 3],
          coordsInt[i * 3 + 1],
          coordsInt[i * 3 + 2],
          coordsFloat[i * 4],
          coordsFloat[i * 4 + 1],
          coordsFloat[i * 4 + 2],
          coordsFloat[i * 4 + 3],
        );
      }
    },

    getStats(): ComputePoolStats {
      return {
        workerCount: asyncWorkers.length + sabWorkers.length,
        sabReady,
        imagesDecoded,
        shadersTranslated,
        sabSyncDispatches,
      };
    },

    terminate(): void {
      terminated = true;
      for (const [, entry] of pending) {
        entry.reject(new Error('ComputePool terminated'));
      }
      pending.clear();
      for (const w of asyncWorkers) {
        w.terminate();
      }
      asyncWorkers.length = 0;
      if (sabCtrl) {
        for (let i = 0; i < sabWorkers.length; i++) {
          Atomics.store(sabCtrl, i * SAB_CTRL_STRIDE, -1);
          Atomics.notify(sabCtrl, i * SAB_CTRL_STRIDE, 1);
        }
      }
      for (const sw of sabWorkers) {
        sw.terminate();
      }
      sabWorkers.length = 0;
      sabReady = false;
    },
  };
}
