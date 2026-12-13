import { decodeImageBytes, type DecodedImageResult } from '../natives/imageDecode';
import {
  SAB_CTRL_STRIDE,
  SAB_OP_PERLIN_GRID,
  SAB_PERLIN_COORDS_FLOAT_OFFSET,
  SAB_PERLIN_COORDS_INT_OFFSET,
  SAB_PERLIN_DATA_BYTES,
  SAB_PERLIN_MAX_SAMPLES,
  SAB_PERLIN_OUT_FLOAT_OFFSET,
  SAB_STATE_BUSY,
  SAB_STATE_ERROR,
  SAB_STATE_IDLE,
  SAB_STATE_SHUTDOWN,
} from '../natives/perlin';
import { unpackShaderIr } from '../natives/shader';
import { translateIrToWgsl, type WgslTranslationResult } from '../natives/wgsl';
import { createWasmKernelBackend, type ComputeBackendKind, type WasmKernelBackend } from '../wasm/kernels';
import { createSectionQueue, createSectionSlot, type SectionSlot } from '../wasm/sectionJobs';
import { dispatchSabVolumeSync, SAB_WAIT_TIMEOUT_MS } from '../wasm/sabDispatch';

export interface ComputePoolStats {
  workerCount: number;
  sabReady: boolean;
  sabWorkerCount: number;
  sabReadyWorkers: number;
  wasmBackend: ComputeBackendKind;
  imagesDecoded: number;
  shadersTranslated: number;
  sabSyncDispatches: number;
  sabVolumeDispatches: number;
}

export interface ComputePool {
  sections?: ReturnType<typeof createSectionQueue>;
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
  perlinAddToVolumeSync(
    perms: ArrayLike<number>,
    vals: Float32Array,
    sX: number,
    sY: number,
    sZ: number,
    mbX: number,
    mbY: number,
    mbZ: number,
    stX: number,
    stY: number,
    stZ: number,
    ox: number,
    oy: number,
    oz: number,
    xzS: number,
    yS: number,
    amp: number,
  ): boolean;
  smearedPerlinAddToVolumeSync(
    perms: ArrayLike<number>,
    vals: Float32Array,
    sX: number,
    sY: number,
    sZ: number,
    mbX: number,
    mbY: number,
    mbZ: number,
    stX: number,
    stY: number,
    stZ: number,
    ox: number,
    oy: number,
    oz: number,
    xzS: number,
    yS: number,
    amp: number,
    fudgeYScale: number,
  ): boolean;
  getStats(): ComputePoolStats;
  terminate(): void;
}

interface PendingTask {
  workerIdx: number;
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

const SAB_GRID_MIN_SAMPLES = 8192;

export function createComputePool(options?: {
  workerCount?: number;
  sabWorkerCount?: number;
  enableSab?: boolean;
  unpack?: WebAssembly.Module;
  enableVisibility?: boolean;
}): ComputePool {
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
  let sabVolumeDispatches = 0;

  let sabReady = false;
  let sabCtrl: Int32Array | null = null;
  let sabDataI32: Int32Array | null = null;
  let sabDataF32: Float32Array | null = null;
  let sabDataF64: Float64Array | null = null;
  const readyWorkerScratch = new Int32Array(8);

  let inlineBackend: WasmKernelBackend = createWasmKernelBackend({
    onAsyncUpgrade(upgraded) {
      inlineBackend = upgraded;
    },
  });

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
  const defaultSabCount =
    options?.sabWorkerCount !== undefined
      ? Math.max(0, Math.min(4, options.sabWorkerCount))
      : requestedCount === 0
        ? 0
        : Math.max(2, Math.min(4, hw - 2));

  const allowSab =
    (options?.enableSab ?? true) &&
    defaultSabCount > 0 &&
    canSpawnWorker &&
    typeof SharedArrayBuffer !== 'undefined' &&
    typeof Atomics !== 'undefined' &&
    typeof Atomics.wait === 'function' &&
    typeof document === 'undefined';

  const slots: SectionSlot[] = [];
  if (allowSab) {
    try {
      const ctrlSab = new SharedArrayBuffer(defaultSabCount * SAB_CTRL_STRIDE * 4);
      const dataSab = new SharedArrayBuffer(SAB_PERLIN_DATA_BYTES);
      sabCtrl = new Int32Array(ctrlSab);
      sabDataI32 = new Int32Array(dataSab);
      sabDataF32 = new Float32Array(dataSab);
      sabDataF64 = new Float64Array(dataSab);

      for (let i = 0; i < defaultSabCount; i++) {
        const sw = new Worker(new URL('./computeWorker.ts', import.meta.url), { type: 'module' });
        const wIdx = i;
        sw.onerror = () => {
          if (sabCtrl) {
            Atomics.store(sabCtrl, wIdx * SAB_CTRL_STRIDE, SAB_STATE_ERROR);
            Atomics.notify(sabCtrl, wIdx * SAB_CTRL_STRIDE, 1);
          }
        };
        sabWorkers.push(sw);
        const section = options?.unpack && createSectionSlot(options.unpack, options.enableVisibility);
        if (section) slots.push(section);
        sw.postMessage({ type: 'initSab', ctrlSab, dataSab, workerIndex: wIdx, section });
      }
      sabReady = sabWorkers.length > 0;
    } catch {
      sabReady = false;
      for (const sw of sabWorkers) sw.terminate();
      sabWorkers.length = 0;
      sabCtrl = null;
      sabDataI32 = null;
      sabDataF32 = null;
      sabDataF64 = null;
    }
  }

  function countReadySabWorkers(): number {
    if (!sabReady || !sabCtrl) return 0;
    let ready = 0;
    for (let i = 0; i < sabWorkers.length; i++) {
      const st = Atomics.load(sabCtrl, i * SAB_CTRL_STRIDE);
      if (st === SAB_STATE_IDLE || st === SAB_STATE_BUSY) ready++;
    }
    return ready;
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
    sections: sabCtrl && slots.length ? createSectionQueue(sabCtrl, slots) : undefined,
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
      if (
        !terminated &&
        sabReady &&
        sabCtrl &&
        sabDataI32 &&
        sabDataF32 &&
        count <= SAB_PERLIN_MAX_SAMPLES &&
        count >= SAB_GRID_MIN_SAMPLES
      ) {
        let readyCount = 0;
        for (let w = 0; w < sabWorkers.length; w++) {
          if (Atomics.load(sabCtrl, w * SAB_CTRL_STRIDE) === SAB_STATE_IDLE) {
            readyWorkerScratch[readyCount++] = w;
          }
        }
        if (readyCount > 0) {
          for (let i = 0; i < 256; i++) {
            sabDataI32[i] = perms[i] & 255;
          }
          // Caller computes slice 0 inline; ready SAB workers compute remaining slices in parallel
          const totalParts = readyCount + 1;
          const inlineEnd = Math.floor(count / totalParts);
          const remoteCount = count - inlineEnd;

          sabDataI32.set(
            coordsInt.subarray(inlineEnd * 3, count * 3),
            SAB_PERLIN_COORDS_INT_OFFSET + inlineEnd * 3,
          );
          sabDataF32.set(
            coordsFloat.subarray(inlineEnd * 4, count * 4),
            SAB_PERLIN_COORDS_FLOAT_OFFSET + inlineEnd * 4,
          );

          const step = Math.ceil(remoteCount / readyCount);
          let dispatched = 0;
          for (let k = 0; k < readyCount; k++) {
            const start = inlineEnd + k * step;
            const end = Math.min(count, start + step);
            if (start >= end) break;
            const wIdx = readyWorkerScratch[k];
            const base = wIdx * SAB_CTRL_STRIDE;
            Atomics.store(sabCtrl, base + 1, SAB_OP_PERLIN_GRID);
            Atomics.store(sabCtrl, base + 2, start);
            Atomics.store(sabCtrl, base + 3, end);
            Atomics.store(sabCtrl, base, SAB_STATE_BUSY);
            Atomics.notify(sabCtrl, base, 1);
            dispatched++;
          }

          // Compute slice 0 inline on Wasm SIMD128 while SAB workers run
          if (inlineEnd > 0) {
            inlineBackend.perlinEvalGrid(perms, coordsInt, coordsFloat, inlineEnd, out, 0, 0);
          }

          let anyFailed = false;
          for (let k = 0; k < dispatched; k++) {
            const wIdx = readyWorkerScratch[k];
            const base = wIdx * SAB_CTRL_STRIDE;
            let st = Atomics.load(sabCtrl, base);
            if (st === SAB_STATE_BUSY) {
              const deadline = Date.now() + SAB_WAIT_TIMEOUT_MS;
              while (st === SAB_STATE_BUSY) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) break;
                Atomics.wait(sabCtrl, base, SAB_STATE_BUSY, Math.min(10, remaining));
                st = Atomics.load(sabCtrl, base);
              }
            }
            if (st !== SAB_STATE_IDLE) {
              anyFailed = true;
              Atomics.store(sabCtrl, base, SAB_STATE_ERROR);
              const fStart = Atomics.load(sabCtrl, base + 2);
              const fEnd = Atomics.load(sabCtrl, base + 3);
              inlineBackend.perlinEvalGrid(perms, coordsInt, coordsFloat, fEnd - fStart, out, fStart, fStart);
            }
          }

          if (!anyFailed) {
            out.set(
              sabDataF32.subarray(SAB_PERLIN_OUT_FLOAT_OFFSET + inlineEnd, SAB_PERLIN_OUT_FLOAT_OFFSET + count),
              inlineEnd,
            );
          } else {
            for (let k = 0; k < dispatched; k++) {
              const wIdx = readyWorkerScratch[k];
              const base = wIdx * SAB_CTRL_STRIDE;
              if (Atomics.load(sabCtrl, base) === SAB_STATE_IDLE) {
                const okStart = Atomics.load(sabCtrl, base + 2);
                const okEnd = Atomics.load(sabCtrl, base + 3);
                out.set(
                  sabDataF32.subarray(SAB_PERLIN_OUT_FLOAT_OFFSET + okStart, SAB_PERLIN_OUT_FLOAT_OFFSET + okEnd),
                  okStart,
                );
              }
            }
          }
          sabSyncDispatches++;
          return;
        }
      }

      inlineBackend.perlinEvalGrid(perms, coordsInt, coordsFloat, count, out, 0, 0);
    },

    perlinAddToVolumeSync(perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp): boolean {
      if (terminated || !sabReady || !sabCtrl || !sabDataI32 || !sabDataF32 || !sabDataF64) {
        return false;
      }
      const ok = dispatchSabVolumeSync(
        sabCtrl,
        sabDataI32,
        sabDataF32,
        sabDataF64,
        sabWorkers.length,
        inlineBackend,
        false,
        perms,
        vals,
        sX,
        sY,
        sZ,
        mbX,
        mbY,
        mbZ,
        stX,
        stY,
        stZ,
        ox,
        oy,
        oz,
        xzS,
        yS,
        amp,
        0,
        readyWorkerScratch,
      );
      if (ok) {
        sabSyncDispatches++;
        sabVolumeDispatches++;
      }
      return ok;
    },

    smearedPerlinAddToVolumeSync(
      perms,
      vals,
      sX,
      sY,
      sZ,
      mbX,
      mbY,
      mbZ,
      stX,
      stY,
      stZ,
      ox,
      oy,
      oz,
      xzS,
      yS,
      amp,
      fudgeYScale,
    ): boolean {
      if (terminated || !sabReady || !sabCtrl || !sabDataI32 || !sabDataF32 || !sabDataF64) {
        return false;
      }
      const ok = dispatchSabVolumeSync(
        sabCtrl,
        sabDataI32,
        sabDataF32,
        sabDataF64,
        sabWorkers.length,
        inlineBackend,
        true,
        perms,
        vals,
        sX,
        sY,
        sZ,
        mbX,
        mbY,
        mbZ,
        stX,
        stY,
        stZ,
        ox,
        oy,
        oz,
        xzS,
        yS,
        amp,
        fudgeYScale,
        readyWorkerScratch,
      );
      if (ok) {
        sabSyncDispatches++;
        sabVolumeDispatches++;
      }
      return ok;
    },

    getStats(): ComputePoolStats {
      return {
        workerCount: asyncWorkers.length + sabWorkers.length,
        sabReady: sabReady && countReadySabWorkers() > 0,
        sabWorkerCount: sabWorkers.length,
        sabReadyWorkers: countReadySabWorkers(),
        wasmBackend: inlineBackend.kind,
        imagesDecoded,
        shadersTranslated,
        sabSyncDispatches,
        sabVolumeDispatches,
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
          Atomics.store(sabCtrl, i * SAB_CTRL_STRIDE, SAB_STATE_SHUTDOWN);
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
