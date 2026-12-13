/**
 * Multi-core SharedArrayBuffer parallel Perlin / SmearedPerlin dispatch & worker loop.
 * Shared between `src/workers/computePool.ts`, `src/workers/computeWorker.ts`,
 * and Node.js worker_threads verification tests.
 */

import {
  SAB_CTRL_STRIDE,
  SAB_OP_PERLIN_GRID,
  SAB_OP_PERLIN_VOLUME,
  SAB_OP_SMEARED_PERLIN_VOLUME,
  SAB_PERLIN_COORDS_FLOAT_OFFSET,
  SAB_PERLIN_COORDS_INT_OFFSET,
  SAB_PERLIN_OUT_FLOAT_OFFSET,
  SAB_STATE_BUSY,
  SAB_STATE_ERROR,
  SAB_STATE_IDLE,
  SAB_STATE_SHUTDOWN,
  SAB_VOL_F64_PARAMS_OFFSET,
  SAB_VOL_INT_PARAMS_OFFSET,
  SAB_VOL_MAX_FLOATS,
  SAB_VOL_VALS_FLOAT_OFFSET,
} from '../natives/perlin.ts';
import { createSectionRunner, SAB_OP_JAVA_UNPACK, type SectionSlot } from './sectionJobs.ts';
import { createWasmKernelBackend, type WasmKernelBackend } from './kernels.ts';

export const SAB_WAIT_TIMEOUT_MS = 2000;
export const SAB_VOL_MIN_SAMPLES = 16384;
const SAB_CALLER_SPIN_ITERS = 64;

/**
 * Worker-side lock-free Atomics.wait loop running Wasm SIMD128 compute slices.
 */
export function runSabComputeLoop(
  ctrlSab: SharedArrayBuffer,
  dataSab: SharedArrayBuffer,
  workerIndex: number,
  backendOverride?: WasmKernelBackend,
  section?: SectionSlot,
): void {
  const ctrl = new Int32Array(ctrlSab);
  const dataI32 = new Int32Array(dataSab);
  const dataF32 = new Float32Array(dataSab);
  const dataF64 = new Float64Array(dataSab);
  const base = workerIndex * SAB_CTRL_STRIDE;

  // Pre-create zero-allocation subviews for grid dispatch
  const gridCiView = dataI32.subarray(SAB_PERLIN_COORDS_INT_OFFSET);
  const gridCfView = dataF32.subarray(SAB_PERLIN_COORDS_FLOAT_OFFSET);
  const gridOutView = dataF32.subarray(SAB_PERLIN_OUT_FLOAT_OFFSET);

  let backend: WasmKernelBackend;
  let runSection: ReturnType<typeof createSectionRunner> | undefined;
  try {
    backend = backendOverride ?? createWasmKernelBackend();
    if (section) runSection = createSectionRunner(section);
  } catch {
    Atomics.store(ctrl, base, SAB_STATE_ERROR);
    Atomics.notify(ctrl, base, 1);
    return;
  }

  // Announce readiness after Wasm backend initialization completes
  Atomics.store(ctrl, base, SAB_STATE_IDLE);
  Atomics.notify(ctrl, base, 1);

  while (true) {
    const state = Atomics.load(ctrl, base);
    if (state === SAB_STATE_SHUTDOWN) break;
    if (state === SAB_STATE_BUSY) {
      try {
        const op = Atomics.load(ctrl, base + 1);
        if (op === SAB_OP_JAVA_UNPACK && runSection) {
          runSection(Atomics.load(ctrl, base + 2), Atomics.load(ctrl, base + 3));
        } else if (op === SAB_OP_PERLIN_GRID) {
          const start = Atomics.load(ctrl, base + 2);
          const end = Atomics.load(ctrl, base + 3);
          const count = end - start;
          if (count > 0) {
            backend.perlinEvalGrid(dataI32, gridCiView, gridCfView, count, gridOutView, start, start);
          }
        } else if (op === SAB_OP_PERLIN_VOLUME || op === SAB_OP_SMEARED_PERLIN_VOLUME) {
          const xStart = Atomics.load(ctrl, base + 2);
          const xEnd = Atomics.load(ctrl, base + 3);
          const sX = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 0];
          const sY = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 1];
          const sZ = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 2];
          const mbX = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 3];
          const mbY = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 4];
          const mbZ = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 5];
          const stX = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 6];
          const stY = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 7];
          const stZ = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 8];
          const sliceBaseX = dataI32[SAB_VOL_INT_PARAMS_OFFSET + 9];

          const ox = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 0];
          const oy = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 1];
          const oz = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 2];
          const xzS = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 3];
          const yS = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 4];
          const amp = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 5];
          const fudgeYScale = dataF64[SAB_VOL_F64_PARAMS_OFFSET + 6];

          const valsSliceOffset = SAB_VOL_VALS_FLOAT_OFFSET + (xStart - sliceBaseX) * sZ * sY;
          if (op === SAB_OP_PERLIN_VOLUME) {
            backend.perlinAddToVolumeSlice(
              dataI32,
              dataF32,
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
              xStart,
              xEnd,
              valsSliceOffset,
            );
          } else {
            backend.smearedPerlinAddToVolumeSlice(
              dataI32,
              dataF32,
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
              xStart,
              xEnd,
              valsSliceOffset,
            );
          }
        }
        // Atomically transition BUSY -> IDLE; if coordinator marked ERROR or SHUTDOWN on timeout, exit cleanly.
        const prev = Atomics.compareExchange(ctrl, base, SAB_STATE_BUSY, SAB_STATE_IDLE);
        Atomics.notify(ctrl, base, 1);
        if (prev !== SAB_STATE_BUSY) break;
      } catch {
        Atomics.store(ctrl, base, SAB_STATE_ERROR);
        Atomics.notify(ctrl, base, 1);
        break;
      }
      continue;
    }
    Atomics.wait(ctrl, base, state);
  }
}

/**
 * Coordinator-side synchronous parallel volume dispatcher.
 * Splits X slices across `k` ready SAB workers AND runs slice 0 inline on the calling thread's
 * Wasm SIMD128 backend so all `k + 1` CPU cores execute simultaneously with minimal copy overhead.
 */
export function dispatchSabVolumeSync(
  ctrl: Int32Array,
  dataI32: Int32Array,
  dataF32: Float32Array,
  dataF64: Float64Array,
  sabWorkerCount: number,
  inlineBackend: WasmKernelBackend,
  isSmeared: boolean,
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
  readyScratch: Int32Array,
  minSamples = SAB_VOL_MIN_SAMPLES,
): boolean {
  const totalSamples = sX * sY * sZ;
  if (
    sX < 2 ||
    sY <= 0 ||
    sZ <= 0 ||
    totalSamples < minSamples ||
    vals.length < totalSamples ||
    sabWorkerCount <= 0
  ) {
    return false;
  }

  let readyCount = 0;
  for (let w = 0; w < sabWorkerCount; w++) {
    if (Atomics.load(ctrl, w * SAB_CTRL_STRIDE) === SAB_STATE_IDLE) {
      readyScratch[readyCount++] = w;
    }
  }
  if (readyCount === 0) return false;

  const yzStride = sY * sZ;
  if (yzStride > SAB_VOL_MAX_FLOATS) return false;

  for (let i = 0; i < 256; i++) {
    dataI32[i] = perms[i] & 255;
  }
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 0] = sX | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 1] = sY | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 2] = sZ | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 3] = mbX | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 4] = mbY | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 5] = mbZ | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 6] = stX | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 7] = stY | 0;
  dataI32[SAB_VOL_INT_PARAMS_OFFSET + 8] = stZ | 0;

  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 0] = ox;
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 1] = oy;
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 2] = oz;
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 3] = xzS;
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 4] = yS;
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 5] = Math.fround(amp);
  dataF64[SAB_VOL_F64_PARAMS_OFFSET + 6] = fudgeYScale;

  const op = isSmeared ? SAB_OP_SMEARED_PERLIN_VOLUME : SAB_OP_PERLIN_VOLUME;
  const maxWorkerXPerBatch = Math.floor(SAB_VOL_MAX_FLOATS / yzStride);
  if (maxWorkerXPerBatch <= 0) return false;

  let batchX0 = 0;
  let batchReadyCount = readyCount;
  while (batchX0 < sX) {
    if (batchX0 > 0) {
      // Re-filter IDLE workers before each subsequent batch so any worker that failed/timed out
      // in an earlier batch is never re-dispatched or overwritten back to BUSY.
      batchReadyCount = 0;
      for (let w = 0; w < sabWorkerCount; w++) {
        if (Atomics.load(ctrl, w * SAB_CTRL_STRIDE) === SAB_STATE_IDLE) {
          readyScratch[batchReadyCount++] = w;
        }
      }
    }

    const remTotalX = sX - batchX0;
    if (batchReadyCount === 0 || remTotalX < 2) {
      if (isSmeared) {
        inlineBackend.smearedPerlinAddToVolumeSlice(
          perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, fudgeYScale, batchX0, sX,
        );
      } else {
        inlineBackend.perlinAddToVolumeSlice(
          perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, batchX0, sX,
        );
      }
      break;
    }

    const maxSlices = Math.min(remTotalX, batchReadyCount + 1);
    const workerSlices = maxSlices - 1;
    const maxBatchX = Math.max(2, Math.floor((maxWorkerXPerBatch * maxSlices) / workerSlices));
    const batchX1 = Math.min(sX, batchX0 + maxBatchX);
    const batchLenX = batchX1 - batchX0;

    const activeWorkers = Math.min(workerSlices, batchLenX - 1);
    const totalParts = activeWorkers + 1;
    let inlineEnd = batchX0 + Math.floor(batchLenX / totalParts);
    if (inlineEnd <= batchX0) inlineEnd = batchX0 + 1;
    const minInlineEnd = batchX1 - maxWorkerXPerBatch;
    if (inlineEnd < minInlineEnd) inlineEnd = minInlineEnd;
    if (inlineEnd >= batchX1) {
      if (isSmeared) {
        inlineBackend.smearedPerlinAddToVolumeSlice(
          perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, fudgeYScale, batchX0, batchX1,
        );
      } else {
        inlineBackend.perlinAddToVolumeSlice(
          perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, batchX0, batchX1,
        );
      }
      batchX0 = batchX1;
      continue;
    }

    const remoteX0 = inlineEnd;
    const remoteLenX = batchX1 - remoteX0;
    const remoteFloatStart = remoteX0 * yzStride;
    const remoteFloatCount = remoteLenX * yzStride;

    dataI32[SAB_VOL_INT_PARAMS_OFFSET + 9] = remoteX0 | 0;
    dataF32.set(vals.subarray(remoteFloatStart, remoteFloatStart + remoteFloatCount), SAB_VOL_VALS_FLOAT_OFFSET);

    let dispatched = 0;
    let curX = remoteX0;
    for (let k = 0; k < activeWorkers && curX < batchX1; k++) {
      const remWorkers = activeWorkers - k;
      const remX = batchX1 - curX;
      const stepX = Math.ceil(remX / remWorkers);
      const nextX = Math.min(batchX1, curX + stepX);
      const wIdx = readyScratch[k];
      const base = wIdx * SAB_CTRL_STRIDE;

      Atomics.store(ctrl, base + 1, op);
      Atomics.store(ctrl, base + 2, curX);
      Atomics.store(ctrl, base + 3, nextX);
      Atomics.store(ctrl, base, SAB_STATE_BUSY);
      Atomics.notify(ctrl, base, 1);

      dispatched++;
      curX = nextX;
    }

    // Run slice 0 inline on calling thread while SAB workers run in parallel
    if (isSmeared) {
      inlineBackend.smearedPerlinAddToVolumeSlice(
        perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, fudgeYScale, batchX0, inlineEnd,
      );
    } else {
      inlineBackend.perlinAddToVolumeSlice(
        perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, batchX0, inlineEnd,
      );
    }

    let anyFailed = false;
    for (let k = 0; k < dispatched; k++) {
      const wIdx = readyScratch[k];
      const base = wIdx * SAB_CTRL_STRIDE;
      let st = Atomics.load(ctrl, base);
      if (st === SAB_STATE_BUSY) {
        // Brief spin avoids futex syscall when workers are microseconds from completing after inline slice 0
        for (let spin = 0; spin < SAB_CALLER_SPIN_ITERS && st === SAB_STATE_BUSY; spin++) {
          st = Atomics.load(ctrl, base);
        }
      }
      if (st === SAB_STATE_BUSY) {
        const deadline = Date.now() + SAB_WAIT_TIMEOUT_MS;
        while (st === SAB_STATE_BUSY) {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          Atomics.wait(ctrl, base, SAB_STATE_BUSY, Math.min(10, remaining));
          st = Atomics.load(ctrl, base);
        }
      }
      if (st !== SAB_STATE_IDLE) {
        anyFailed = true;
        Atomics.store(ctrl, base, SAB_STATE_ERROR);
        const failX0 = Atomics.load(ctrl, base + 2);
        const failX1 = Atomics.load(ctrl, base + 3);
        if (isSmeared) {
          inlineBackend.smearedPerlinAddToVolumeSlice(
            perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, fudgeYScale, failX0, failX1,
          );
        } else {
          inlineBackend.perlinAddToVolumeSlice(
            perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, failX0, failX1,
          );
        }
      }
    }

    if (!anyFailed) {
      vals.set(dataF32.subarray(SAB_VOL_VALS_FLOAT_OFFSET, SAB_VOL_VALS_FLOAT_OFFSET + remoteFloatCount), remoteFloatStart);
    } else {
      for (let k = 0; k < dispatched; k++) {
        const wIdx = readyScratch[k];
        const base = wIdx * SAB_CTRL_STRIDE;
        if (Atomics.load(ctrl, base) === SAB_STATE_IDLE) {
          const okX0 = Atomics.load(ctrl, base + 2);
          const okX1 = Atomics.load(ctrl, base + 3);
          const sabOff = SAB_VOL_VALS_FLOAT_OFFSET + (okX0 - remoteX0) * yzStride;
          const cnt = (okX1 - okX0) * yzStride;
          vals.set(dataF32.subarray(sabOff, sabOff + cnt), okX0 * yzStride);
        }
      }
    }

    batchX0 = batchX1;
  }

  return true;
}
