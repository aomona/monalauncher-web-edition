/**
 * Runtime loader, memory manager, RTree registry, and `globalThis.__mwKernels` API
 * for MineWeb's Wasm SIMD128 compute kernels (with automatic Wasm scalar and JS fallbacks,
 * plus optional multi-core SharedArrayBuffer ComputePool dispatch for large Perlin volumes).
 */

import type { ComputePool } from '../workers/computePool.ts';
import {
  beardifierBatchJs,
  beardifierContribJs,
  beardifierEvalPointJs,
  dataLayerFillJs,
  dataLayerIsEmptyJs,
  dataLayerPackJs,
  dataLayerUnpackJs,
  frustumTestAabbBatchJs,
  frustumTestAabbJs,
  getBeardKernelJs,
  lightPropagateBfsJs,
  mat4MulBatchJs,
  mat4MulJs,
  perlinAddToVolumeJs,
  perlinEvalGridJs,
  rtreeSearchJs,
  smearedPerlinAddToVolumeJs,
} from './jsFallback.ts';
import { buildScalarKernelWasm, buildSimdKernelWasm, type KernelWasmExports } from './kernelModule.ts';
import {
  PERLIN_GX_F32,
  PERLIN_GY_F32,
  PERLIN_GZ_F32,
  RTREE_NODE_BYTES,
  RTREE_NODE_STRIDE,
  WASM_BEARD_KERNEL_OFFSET,
  WASM_FRUSTUM_PLANES_OFFSET,
  WASM_LIGHT_BORDER_MASK_OFFSET,
  WASM_LIGHT_NIBBLES_OFFSET,
  WASM_LIGHT_OPACITY_OFFSET,
  WASM_LIGHT_SEEDS_OFFSET,
  WASM_LIGHT_UNPACKED_OFFSET,
  WASM_PERLIN_GX_OFFSET,
  WASM_PERLIN_GY_OFFSET,
  WASM_PERLIN_GZ_OFFSET,
  WASM_PERLIN_PERMS_OFFSET,
  WASM_RTREE_SLAB_BYTES,
  WASM_RTREE_SLAB_OFFSET,
  WASM_SCRATCH_OFFSET,
} from './memoryLayout.ts';

export { RTREE_NODE_STRIDE };

export type ComputeBackendKind = 'wasm-simd128' | 'wasm-scalar' | 'js-fallback';

export interface MwComputeKernelStats {
  backend: ComputeBackendKind;
  simdEnabled: boolean;
  wasmEnabled: boolean;
  sabParallelEnabled: boolean;
  sabWorkers: number;
  perlinVolumeCalls: number;
  perlinVolumeSabDispatches: number;
  smearedPerlinVolumeCalls: number;
  smearedPerlinVolumeSabDispatches: number;
  beardifierCalls: number;
  rtreeSearches: number;
  lightBfsCalls: number;
}

export interface MwComputeKernels {
  readonly RTREE_NODE_STRIDE: 16;
  readonly simdEnabled: boolean;
  readonly wasmEnabled: boolean;
  readonly sabParallelEnabled: boolean;

  perlinAddToVolume(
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
  ): void;

  smearedPerlinAddToVolume(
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
  ): void;

  perlinEvalGrid(
    perms: ArrayLike<number>,
    coordsInt: Int32Array,
    coordsFloat: Float32Array,
    count: number,
    out: Float32Array,
  ): void;

  beardifierContrib(dx: number, dy: number, dz: number, yToGround: number): number;
  beardifierBatch(
    dx: Int32Array,
    dy: Int32Array,
    dz: Int32Array,
    yToGround: Int32Array,
    count: number,
    out: Float32Array,
    scale?: number,
    accumulate?: boolean,
  ): void;
  beardifierEvalPoint(
    x: number,
    y: number,
    z: number,
    boxes: Int32Array,
    boxCount: number,
    junctions?: Int32Array | null,
    junctionCount?: number,
  ): number;
  getBeardKernel(): Float32Array;

  registerRTree(nodes: Int32Array, nodeCount: number): number;
  unregisterRTree(treeId: number): void;
  rtreeSearch(
    treeId: number,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx?: number,
  ): number;
  rtreeSearchFlat(
    nodes: Int32Array,
    nodeCount: number,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx?: number,
  ): number;
  rtreeSearchBatch(
    treeId: number,
    targets: Int32Array,
    count: number,
    outLeafNodeIndices: Int32Array,
    initialLastLeafNodeIdx?: number,
  ): void;

  lightPropagateBfs(
    nibbles: Uint8Array | Int8Array,
    opacity: Uint8Array,
    seedPositions: Int32Array | null,
    seedCount: number,
    flags?: number,
    outBorderMask?: Int32Array | null,
  ): number;
  dataLayerUnpack(nibbles: Uint8Array | Int8Array, outBytes: Uint8Array): void;
  dataLayerPack(bytes: Uint8Array, outNibbles: Uint8Array | Int8Array): void;
  dataLayerFill(nibbles: Uint8Array | Int8Array, lightLevel: number): void;
  dataLayerIsEmpty(nibbles: Uint8Array | Int8Array): boolean;

  mat4Mul(a: Float32Array, b: Float32Array, out: Float32Array, aOff?: number, bOff?: number, outOff?: number): void;
  mat4MulBatch(a: Float32Array, b: Float32Array, out: Float32Array, count: number): void;
  frustumTestAabb(
    planes: Float32Array,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
  ): number;
  frustumTestAabbBatch(planes: Float32Array, aabbs: Float32Array, count: number, outResults: Int8Array): void;

  getStats(): MwComputeKernelStats;
}

interface RTreeEntry {
  id: number;
  nodes: Int32Array;
  nodeCount: number;
  wasmOffset: number; // -1 if not uploaded into persistent slab
  wasmBytes: number;
}

interface SlabFreeBlock {
  offset: number;
  size: number;
}

export interface WasmKernelBackend {
  readonly kind: ComputeBackendKind;
  readonly exports: KernelWasmExports | null;
  perlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void;
  smearedPerlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void;
  perlinEvalGrid(
    perms: ArrayLike<number>,
    coordsInt: Int32Array,
    coordsFloat: Float32Array,
    count: number,
    out: Float32Array,
    srcStart?: number,
    dstStart?: number,
  ): void;
  beardifierContrib(dx: number, dy: number, dz: number, yToGround: number): number;
  beardifierBatch(
    dx: Int32Array,
    dy: Int32Array,
    dz: Int32Array,
    yToGround: Int32Array,
    count: number,
    out: Float32Array,
    scale?: number,
    accumulate?: boolean,
  ): void;
  beardifierEvalPoint(
    x: number,
    y: number,
    z: number,
    boxes: Int32Array,
    boxCount: number,
    junctions?: Int32Array | null,
    junctionCount?: number,
  ): number;
  uploadRTreeToSlab(entry: RTreeEntry): boolean;
  freeRTreeFromSlab(entry: RTreeEntry): void;
  rtreeSearchRegistered(
    entry: RTreeEntry,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number;
  rtreeSearchFlat(
    nodes: Int32Array,
    nodeCount: number,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number;
  rtreeSearchBatchRegistered(
    entry: RTreeEntry,
    targets: Int32Array,
    count: number,
    outLeafNodeIndices: Int32Array,
    initialLastLeafNodeIdx: number,
  ): void;
  lightPropagateBfs(
    nibbles: Uint8Array | Int8Array,
    opacity: Uint8Array,
    seedPositions: Int32Array | null,
    seedCount: number,
    flags: number,
    outBorderMask?: Int32Array | null,
  ): number;
  dataLayerUnpack(nibbles: Uint8Array | Int8Array, outBytes: Uint8Array): void;
  dataLayerPack(bytes: Uint8Array, outNibbles: Uint8Array | Int8Array): void;
  dataLayerFill(nibbles: Uint8Array | Int8Array, lightLevel: number): void;
  dataLayerIsEmpty(nibbles: Uint8Array | Int8Array): boolean;
  mat4MulBatch(a: Float32Array, b: Float32Array, out: Float32Array, count: number): void;
  frustumTestAabbBatch(planes: Float32Array, aabbs: Float32Array, count: number, outResults: Int8Array): void;
}

class LiveWasmBackend implements WasmKernelBackend {
  readonly kind: ComputeBackendKind;
  readonly exports: KernelWasmExports;
  private readonly memory: WebAssembly.Memory;
  private cachedBuf: ArrayBuffer;
  private memU8: Uint8Array;
  private memI8: Int8Array;
  private memI32: Int32Array;
  private memF32: Float32Array;
  private readonly freeBlocks: SlabFreeBlock[] = [{ offset: WASM_RTREE_SLAB_OFFSET, size: WASM_RTREE_SLAB_BYTES }];

  constructor(kind: 'wasm-simd128' | 'wasm-scalar', instance: WebAssembly.Instance) {
    this.kind = kind;
    this.exports = instance.exports as unknown as KernelWasmExports;
    this.memory = this.exports.memory;
    this.cachedBuf = this.memory.buffer;
    this.memU8 = new Uint8Array(this.cachedBuf);
    this.memI8 = new Int8Array(this.cachedBuf);
    this.memI32 = new Int32Array(this.cachedBuf);
    this.memF32 = new Float32Array(this.cachedBuf);

    // Populate immutable LUTs once inside Wasm linear memory
    this.memF32.set(PERLIN_GX_F32, WASM_PERLIN_GX_OFFSET >>> 2);
    this.memF32.set(PERLIN_GY_F32, WASM_PERLIN_GY_OFFSET >>> 2);
    this.memF32.set(PERLIN_GZ_F32, WASM_PERLIN_GZ_OFFSET >>> 2);
    this.memF32.set(getBeardKernelJs(), WASM_BEARD_KERNEL_OFFSET >>> 2);
  }

  private syncViews(): void {
    if (this.memory.buffer !== this.cachedBuf) {
      this.cachedBuf = this.memory.buffer;
      this.memU8 = new Uint8Array(this.cachedBuf);
      this.memI8 = new Int8Array(this.cachedBuf);
      this.memI32 = new Int32Array(this.cachedBuf);
      this.memF32 = new Float32Array(this.cachedBuf);
    }
  }

  private ensureScratchBytes(bytesNeeded: number): boolean {
    const end = WASM_SCRATCH_OFFSET + bytesNeeded;
    const cur = this.memory.buffer.byteLength;
    if (end <= cur) {
      this.syncViews();
      return true;
    }
    const extraPages = Math.ceil((end - cur) / 65536);
    try {
      this.memory.grow(extraPages);
      this.syncViews();
      return true;
    } catch {
      return false;
    }
  }

  private writePerms(perms: ArrayLike<number>): void {
    if (perms instanceof Uint8Array) {
      this.memU8.set(perms.length === 256 ? perms : perms.subarray(0, 256), WASM_PERLIN_PERMS_OFFSET);
    } else if (perms instanceof Int8Array) {
      this.memI8.set(perms.length === 256 ? perms : perms.subarray(0, 256), WASM_PERLIN_PERMS_OFFSET);
    } else {
      const dst = this.memU8;
      for (let i = 0; i < 256; i++) {
        dst[WASM_PERLIN_PERMS_OFFSET + i] = perms[i] & 255;
      }
    }
  }

  perlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void {
    const start = Math.max(0, xStart | 0);
    const end = Math.min(sX | 0, xEnd | 0);
    const sliceX = end - start;
    if (sliceX <= 0 || sY <= 0 || sZ <= 0) return;

    const sliceFloats = sliceX * sZ * sY;
    const baseFloat = valsSliceOffset ?? start * sZ * sY;
    if (baseFloat < 0 || baseFloat + sliceFloats > vals.length) return;
    const bytesNeeded = sliceFloats * 4;
    if (!this.ensureScratchBytes(bytesNeeded)) {
      const view = vals.subarray(baseFloat, baseFloat + sliceFloats);
      perlinAddToVolumeJs(perms, view, sliceX, sY, sZ, (mbX + Math.imul(start, stX)) | 0, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp);
      return;
    }
    this.writePerms(perms);
    const f32Off = WASM_SCRATCH_OFFSET >>> 2;
    this.memF32.set(vals.subarray(baseFloat, baseFloat + sliceFloats), f32Off);
    this.exports.perlinAddToVolume(
      WASM_SCRATCH_OFFSET,
      sX | 0,
      sY | 0,
      sZ | 0,
      mbX | 0,
      mbY | 0,
      mbZ | 0,
      stX | 0,
      stY | 0,
      stZ | 0,
      ox,
      oy,
      oz,
      xzS,
      yS,
      Math.fround(amp),
      start,
      end,
    );
    vals.set(this.memF32.subarray(f32Off, f32Off + sliceFloats), baseFloat);
  }

  smearedPerlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void {
    const start = Math.max(0, xStart | 0);
    const end = Math.min(sX | 0, xEnd | 0);
    const sliceX = end - start;
    if (sliceX <= 0 || sY <= 0 || sZ <= 0) return;

    const sliceFloats = sliceX * sZ * sY;
    const baseFloat = valsSliceOffset ?? start * sZ * sY;
    if (baseFloat < 0 || baseFloat + sliceFloats > vals.length) return;
    const bytesNeeded = sliceFloats * 4;
    if (!this.ensureScratchBytes(bytesNeeded)) {
      const view = vals.subarray(baseFloat, baseFloat + sliceFloats);
      smearedPerlinAddToVolumeJs(
        perms,
        view,
        sliceX,
        sY,
        sZ,
        (mbX + Math.imul(start, stX)) | 0,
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
      );
      return;
    }
    this.writePerms(perms);
    const f32Off = WASM_SCRATCH_OFFSET >>> 2;
    this.memF32.set(vals.subarray(baseFloat, baseFloat + sliceFloats), f32Off);
    this.exports.smearedPerlinAddToVolume(
      WASM_SCRATCH_OFFSET,
      sX | 0,
      sY | 0,
      sZ | 0,
      mbX | 0,
      mbY | 0,
      mbZ | 0,
      stX | 0,
      stY | 0,
      stZ | 0,
      ox,
      oy,
      oz,
      xzS,
      yS,
      Math.fround(amp),
      fudgeYScale,
      start,
      end,
    );
    vals.set(this.memF32.subarray(f32Off, f32Off + sliceFloats), baseFloat);
  }

  perlinEvalGrid(
    perms: ArrayLike<number>,
    coordsInt: Int32Array,
    coordsFloat: Float32Array,
    count: number,
    out: Float32Array,
    srcStart = 0,
    dstStart = 0,
  ): void {
    if (count <= 0) return;
    const ciBytes = ((count * 12 + 15) & ~15);
    const cfBytes = count * 16;
    const outBytes = count * 4;
    const total = ciBytes + cfBytes + outBytes;
    if (!this.ensureScratchBytes(total)) {
      perlinEvalGridJs(
        perms,
        coordsInt.subarray(srcStart * 3, (srcStart + count) * 3),
        coordsFloat.subarray(srcStart * 4, (srcStart + count) * 4),
        count,
        out.subarray(dstStart, dstStart + count),
      );
      return;
    }
    this.writePerms(perms);
    const ciPtr = WASM_SCRATCH_OFFSET;
    const cfPtr = ciPtr + ciBytes;
    const outPtr = cfPtr + cfBytes;
    this.memI32.set(coordsInt.subarray(srcStart * 3, (srcStart + count) * 3), ciPtr >>> 2);
    this.memF32.set(coordsFloat.subarray(srcStart * 4, (srcStart + count) * 4), cfPtr >>> 2);
    this.exports.perlinEvalGrid(ciPtr, cfPtr, outPtr, count | 0);
    out.set(this.memF32.subarray(outPtr >>> 2, (outPtr >>> 2) + count), dstStart);
  }

  beardifierContrib(dx: number, dy: number, dz: number, yToGround: number): number {
    return this.exports.beardifierContrib(dx | 0, dy | 0, dz | 0, yToGround | 0);
  }

  beardifierBatch(
    dx: Int32Array,
    dy: Int32Array,
    dz: Int32Array,
    yToGround: Int32Array,
    count: number,
    out: Float32Array,
    scale = 1.0,
    accumulate = false,
  ): void {
    if (count <= 0) return;
    const strideBytes = (count * 4 + 15) & ~15;
    if (!this.ensureScratchBytes(strideBytes * 5)) {
      beardifierBatchJs(dx, dy, dz, yToGround, count, out, scale, accumulate);
      return;
    }
    const dxPtr = WASM_SCRATCH_OFFSET;
    const dyPtr = dxPtr + strideBytes;
    const dzPtr = dyPtr + strideBytes;
    const ytgPtr = dzPtr + strideBytes;
    const outPtr = ytgPtr + strideBytes;
    this.memI32.set(dx.subarray(0, count), dxPtr >>> 2);
    this.memI32.set(dy.subarray(0, count), dyPtr >>> 2);
    this.memI32.set(dz.subarray(0, count), dzPtr >>> 2);
    this.memI32.set(yToGround.subarray(0, count), ytgPtr >>> 2);
    if (accumulate) {
      this.memF32.set(out.subarray(0, count), outPtr >>> 2);
    }
    this.exports.beardifierBatch(dxPtr, dyPtr, dzPtr, ytgPtr, outPtr, count | 0, Math.fround(scale), accumulate ? 1 : 0);
    out.set(this.memF32.subarray(outPtr >>> 2, (outPtr >>> 2) + count), 0);
  }

  beardifierEvalPoint(
    x: number,
    y: number,
    z: number,
    boxes: Int32Array,
    boxCount: number,
    junctions: Int32Array | null = null,
    junctionCount = 0,
  ): number {
    const bBytes = ((Math.max(0, boxCount) * 32 + 15) & ~15);
    const jBytes = Math.max(0, junctionCount) * 12;
    if (!this.ensureScratchBytes(bBytes + jBytes + 16)) {
      return beardifierEvalPointJs(x, y, z, boxes, boxCount, junctions, junctionCount);
    }
    const bPtr = WASM_SCRATCH_OFFSET;
    const jPtr = bPtr + bBytes;
    if (boxCount > 0) {
      this.memI32.set(boxes.subarray(0, boxCount * 8), bPtr >>> 2);
    }
    if (junctions && junctionCount > 0) {
      this.memI32.set(junctions.subarray(0, junctionCount * 3), jPtr >>> 2);
    }
    return this.exports.beardifierEvalPoint(x | 0, y | 0, z | 0, bPtr, boxCount | 0, jPtr, junctionCount | 0);
  }

  uploadRTreeToSlab(entry: RTreeEntry): boolean {
    const need = entry.nodeCount * RTREE_NODE_BYTES;
    if (need <= 0 || need > WASM_RTREE_SLAB_BYTES) return false;
    // First-fit search in free list
    for (let i = 0; i < this.freeBlocks.length; i++) {
      const blk = this.freeBlocks[i];
      if (blk.size >= need) {
        const offset = blk.offset;
        if (blk.size === need) {
          this.freeBlocks.splice(i, 1);
        } else {
          blk.offset += need;
          blk.size -= need;
        }
        this.syncViews();
        this.memI32.set(entry.nodes.subarray(0, entry.nodeCount * RTREE_NODE_STRIDE), offset >>> 2);
        entry.wasmOffset = offset;
        entry.wasmBytes = need;
        return true;
      }
    }
    return false;
  }

  freeRTreeFromSlab(entry: RTreeEntry): void {
    if (entry.wasmOffset < 0 || entry.wasmBytes <= 0) return;
    const offset = entry.wasmOffset;
    const size = entry.wasmBytes;
    entry.wasmOffset = -1;
    entry.wasmBytes = 0;
    this.freeBlocks.push({ offset, size });
    this.freeBlocks.sort((a, b) => a.offset - b.offset);
    // Coalesce adjacent free blocks
    for (let i = 0; i + 1 < this.freeBlocks.length; ) {
      const a = this.freeBlocks[i];
      const b = this.freeBlocks[i + 1];
      if (a.offset + a.size === b.offset) {
        a.size += b.size;
        this.freeBlocks.splice(i + 1, 1);
      } else {
        i++;
      }
    }
  }

  rtreeSearchRegistered(
    entry: RTreeEntry,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number {
    if (entry.wasmOffset >= 0) {
      return this.exports.rtreeSearch(
        entry.wasmOffset,
        entry.nodeCount | 0,
        t0 | 0,
        t1 | 0,
        t2 | 0,
        t3 | 0,
        t4 | 0,
        t5 | 0,
        lastLeafNodeIdx | 0,
      );
    }
    // Avoid O(N) per-query copy when tree did not fit in the persistent Wasm slab
    return rtreeSearchJs(entry.nodes, entry.nodeCount, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx);
  }

  rtreeSearchFlat(
    nodes: Int32Array,
    nodeCount: number,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number {
    const need = nodeCount * RTREE_NODE_BYTES;
    if (need <= 0 || !this.ensureScratchBytes(need)) {
      return rtreeSearchJs(nodes, nodeCount, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx);
    }
    this.memI32.set(nodes.subarray(0, nodeCount * RTREE_NODE_STRIDE), WASM_SCRATCH_OFFSET >>> 2);
    return this.exports.rtreeSearch(
      WASM_SCRATCH_OFFSET,
      nodeCount | 0,
      t0 | 0,
      t1 | 0,
      t2 | 0,
      t3 | 0,
      t4 | 0,
      t5 | 0,
      lastLeafNodeIdx | 0,
    );
  }

  rtreeSearchBatchRegistered(
    entry: RTreeEntry,
    targets: Int32Array,
    count: number,
    outLeafNodeIndices: Int32Array,
    initialLastLeafNodeIdx: number,
  ): void {
    if (count <= 0) return;
    const tBytes = (count * 24 + 15) & ~15;
    const oBytes = count * 4;
    if (entry.wasmOffset < 0 || !this.ensureScratchBytes(tBytes + oBytes)) {
      let last = initialLastLeafNodeIdx;
      for (let i = 0; i < count; i++) {
        const o = i * 6;
        last = rtreeSearchJs(
          entry.nodes,
          entry.nodeCount,
          targets[o],
          targets[o + 1],
          targets[o + 2],
          targets[o + 3],
          targets[o + 4],
          targets[o + 5],
          last,
        );
        outLeafNodeIndices[i] = last;
      }
      return;
    }
    const tPtr = WASM_SCRATCH_OFFSET;
    const oPtr = tPtr + tBytes;
    this.memI32.set(targets.subarray(0, count * 6), tPtr >>> 2);
    this.exports.rtreeSearchBatch(entry.wasmOffset, entry.nodeCount | 0, tPtr, oPtr, count | 0, initialLastLeafNodeIdx | 0);
    outLeafNodeIndices.set(this.memI32.subarray(oPtr >>> 2, (oPtr >>> 2) + count), 0);
  }

  lightPropagateBfs(
    nibbles: Uint8Array | Int8Array,
    opacity: Uint8Array,
    seedPositions: Int32Array | null,
    seedCount: number,
    flags: number,
    outBorderMask?: Int32Array | null,
  ): number {
    if (nibbles.length < 2048 || opacity.length < 4096) return 0;
    this.syncViews();
    if (nibbles instanceof Uint8Array) {
      this.memU8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    } else {
      this.memI8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    }
    this.memU8.set(opacity.length === 4096 ? opacity : opacity.subarray(0, 4096), WASM_LIGHT_OPACITY_OFFSET);

    const effSeedCount = seedPositions === null ? -1 : Math.min(seedCount | 0, 4096);
    if (seedPositions !== null && effSeedCount > 0) {
      this.memI32.set(seedPositions.subarray(0, effSeedCount), WASM_LIGHT_SEEDS_OFFSET >>> 2);
    }

    const updated = this.exports.lightPropagateBfs(effSeedCount, flags | 0);
    if (outBorderMask && outBorderMask.length > 0) {
      outBorderMask[0] = this.memI32[WASM_LIGHT_BORDER_MASK_OFFSET >>> 2];
    }
    if (updated > 0) {
      if (nibbles instanceof Uint8Array) {
        nibbles.set(this.memU8.subarray(WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_NIBBLES_OFFSET + 2048), 0);
      } else {
        nibbles.set(this.memI8.subarray(WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_NIBBLES_OFFSET + 2048), 0);
      }
    }
    return updated;
  }

  dataLayerUnpack(nibbles: Uint8Array | Int8Array, outBytes: Uint8Array): void {
    if (nibbles.length < 2048 || outBytes.length < 4096) return;
    this.syncViews();
    if (nibbles instanceof Uint8Array) {
      this.memU8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    } else {
      this.memI8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    }
    this.exports.dataLayerUnpack(WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_UNPACKED_OFFSET);
    outBytes.set(this.memU8.subarray(WASM_LIGHT_UNPACKED_OFFSET, WASM_LIGHT_UNPACKED_OFFSET + 4096), 0);
  }

  dataLayerPack(bytes: Uint8Array, outNibbles: Uint8Array | Int8Array): void {
    if (bytes.length < 4096 || outNibbles.length < 2048) return;
    this.syncViews();
    this.memU8.set(bytes.length === 4096 ? bytes : bytes.subarray(0, 4096), WASM_LIGHT_UNPACKED_OFFSET);
    this.exports.dataLayerPack(WASM_LIGHT_UNPACKED_OFFSET, WASM_LIGHT_NIBBLES_OFFSET);
    if (outNibbles instanceof Uint8Array) {
      outNibbles.set(this.memU8.subarray(WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_NIBBLES_OFFSET + 2048), 0);
    } else {
      outNibbles.set(this.memI8.subarray(WASM_LIGHT_NIBBLES_OFFSET, WASM_LIGHT_NIBBLES_OFFSET + 2048), 0);
    }
  }

  dataLayerFill(nibbles: Uint8Array | Int8Array, lightLevel: number): void {
    dataLayerFillJs(nibbles, lightLevel);
  }

  dataLayerIsEmpty(nibbles: Uint8Array | Int8Array): boolean {
    if (nibbles.length < 2048) return dataLayerIsEmptyJs(nibbles);
    this.syncViews();
    if (nibbles instanceof Uint8Array) {
      this.memU8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    } else {
      this.memI8.set(nibbles.length === 2048 ? nibbles : nibbles.subarray(0, 2048), WASM_LIGHT_NIBBLES_OFFSET);
    }
    return this.exports.dataLayerIsEmpty(WASM_LIGHT_NIBBLES_OFFSET) !== 0;
  }

  mat4MulBatch(a: Float32Array, b: Float32Array, out: Float32Array, count: number): void {
    if (count <= 0) return;
    const matBytes = count * 64;
    if (!this.ensureScratchBytes(matBytes * 3)) {
      mat4MulBatchJs(a, b, out, count);
      return;
    }
    const aPtr = WASM_SCRATCH_OFFSET;
    const bPtr = aPtr + matBytes;
    const outPtr = bPtr + matBytes;
    const floats = count * 16;
    this.memF32.set(a.subarray(0, floats), aPtr >>> 2);
    this.memF32.set(b.subarray(0, floats), bPtr >>> 2);
    this.exports.mat4MulBatch(aPtr, bPtr, outPtr, count | 0);
    out.set(this.memF32.subarray(outPtr >>> 2, (outPtr >>> 2) + floats), 0);
  }

  frustumTestAabbBatch(planes: Float32Array, aabbs: Float32Array, count: number, outResults: Int8Array): void {
    if (count <= 0) return;
    const aabbBytes = (count * 24 + 15) & ~15;
    if (!this.ensureScratchBytes(aabbBytes + count)) {
      frustumTestAabbBatchJs(planes, aabbs, count, outResults);
      return;
    }
    this.memF32.set(planes.subarray(0, 24), WASM_FRUSTUM_PLANES_OFFSET >>> 2);
    const aabbPtr = WASM_SCRATCH_OFFSET;
    const outPtr = aabbPtr + aabbBytes;
    this.memF32.set(aabbs.subarray(0, count * 6), aabbPtr >>> 2);
    this.exports.frustumTestAabbBatch(WASM_FRUSTUM_PLANES_OFFSET, aabbPtr, outPtr, count | 0);
    outResults.set(this.memI8.subarray(outPtr, outPtr + count), 0);
  }
}

class JsFallbackBackend implements WasmKernelBackend {
  readonly kind: ComputeBackendKind = 'js-fallback';
  readonly exports: KernelWasmExports | null = null;

  perlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void {
    const start = Math.max(0, xStart | 0);
    const end = Math.min(sX | 0, xEnd | 0);
    const sliceX = end - start;
    if (sliceX <= 0 || sY <= 0 || sZ <= 0) return;
    const sliceFloats = sliceX * sZ * sY;
    const baseFloat = valsSliceOffset ?? start * sZ * sY;
    if (baseFloat < 0 || baseFloat + sliceFloats > vals.length) return;
    if (valsSliceOffset !== undefined && valsSliceOffset !== start * sZ * sY) {
      const view = vals.subarray(baseFloat, baseFloat + sliceFloats);
      perlinAddToVolumeJs(perms, view, sliceX, sY, sZ, (mbX + Math.imul(start, stX)) | 0, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp);
      return;
    }
    perlinAddToVolumeJs(perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, start, end);
  }

  smearedPerlinAddToVolumeSlice(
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
    xStart: number,
    xEnd: number,
    valsSliceOffset?: number,
  ): void {
    const start = Math.max(0, xStart | 0);
    const end = Math.min(sX | 0, xEnd | 0);
    const sliceX = end - start;
    if (sliceX <= 0 || sY <= 0 || sZ <= 0) return;
    const sliceFloats = sliceX * sZ * sY;
    const baseFloat = valsSliceOffset ?? start * sZ * sY;
    if (baseFloat < 0 || baseFloat + sliceFloats > vals.length) return;
    if (valsSliceOffset !== undefined && valsSliceOffset !== start * sZ * sY) {
      const view = vals.subarray(baseFloat, baseFloat + sliceFloats);
      smearedPerlinAddToVolumeJs(
        perms,
        view,
        sliceX,
        sY,
        sZ,
        (mbX + Math.imul(start, stX)) | 0,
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
      );
      return;
    }
    smearedPerlinAddToVolumeJs(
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
      start,
      end,
    );
  }

  perlinEvalGrid(
    perms: ArrayLike<number>,
    coordsInt: Int32Array,
    coordsFloat: Float32Array,
    count: number,
    out: Float32Array,
    srcStart = 0,
    dstStart = 0,
  ): void {
    if (srcStart === 0 && dstStart === 0) {
      perlinEvalGridJs(perms, coordsInt, coordsFloat, count, out);
    } else {
      perlinEvalGridJs(
        perms,
        coordsInt.subarray(srcStart * 3, (srcStart + count) * 3),
        coordsFloat.subarray(srcStart * 4, (srcStart + count) * 4),
        count,
        out.subarray(dstStart, dstStart + count),
      );
    }
  }

  beardifierContrib = beardifierContribJs;
  beardifierBatch = beardifierBatchJs;
  beardifierEvalPoint = beardifierEvalPointJs;
  uploadRTreeToSlab(): boolean {
    return false;
  }
  freeRTreeFromSlab(): void {}
  rtreeSearchRegistered(
    entry: RTreeEntry,
    t0: number,
    t1: number,
    t2: number,
    t3: number,
    t4: number,
    t5: number,
    lastLeafNodeIdx: number,
  ): number {
    return rtreeSearchJs(entry.nodes, entry.nodeCount, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx);
  }
  rtreeSearchFlat = rtreeSearchJs;
  rtreeSearchBatchRegistered(
    entry: RTreeEntry,
    targets: Int32Array,
    count: number,
    outLeafNodeIndices: Int32Array,
    initialLastLeafNodeIdx: number,
  ): void {
    let last = initialLastLeafNodeIdx;
    for (let i = 0; i < count; i++) {
      const o = i * 6;
      last = rtreeSearchJs(
        entry.nodes,
        entry.nodeCount,
        targets[o],
        targets[o + 1],
        targets[o + 2],
        targets[o + 3],
        targets[o + 4],
        targets[o + 5],
        last,
      );
      outLeafNodeIndices[i] = last;
    }
  }
  lightPropagateBfs = lightPropagateBfsJs;
  dataLayerUnpack = dataLayerUnpackJs;
  dataLayerPack = dataLayerPackJs;
  dataLayerFill = dataLayerFillJs;
  dataLayerIsEmpty = dataLayerIsEmptyJs;
  mat4MulBatch = mat4MulBatchJs;
  frustumTestAabbBatch = frustumTestAabbBatchJs;
}

function tryCompileSync(bytes: Uint8Array, kind: 'wasm-simd128' | 'wasm-scalar'): LiveWasmBackend | null {
  if (typeof WebAssembly === 'undefined') return null;
  if (!WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)) return null;
  const mod = new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
  const inst = new WebAssembly.Instance(mod);
  return new LiveWasmBackend(kind, inst);
}

async function tryCompileAsync(bytes: Uint8Array, kind: 'wasm-simd128' | 'wasm-scalar'): Promise<LiveWasmBackend | null> {
  if (typeof WebAssembly === 'undefined') return null;
  if (!WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)) return null;
  const { instance } = await WebAssembly.instantiate(bytes as Uint8Array<ArrayBuffer>);
  return new LiveWasmBackend(kind, instance);
}

/**
 * Creates a standalone Wasm/JS compute backend (used by ComputePool, computeWorker, and tests).
 * Automatically cascades: Wasm SIMD128 -> Wasm Scalar -> JS Fallback.
 */
export function createWasmKernelBackend(options?: {
  forceMode?: 'simd' | 'scalar' | 'js';
  onAsyncUpgrade?: (upgraded: WasmKernelBackend) => void;
}): WasmKernelBackend {
  const mode = options?.forceMode;
  if (mode === 'js' || typeof WebAssembly === 'undefined') {
    return new JsFallbackBackend();
  }

  let needsAsyncUpgrade: Array<{ bytes: Uint8Array; kind: 'wasm-simd128' | 'wasm-scalar' }> = [];

  if (mode === 'simd' || mode === undefined) {
    const simdBytes = buildSimdKernelWasm();
    try {
      const b = tryCompileSync(simdBytes, 'wasm-simd128');
      if (b) return b;
    } catch (err) {
      // Chromium main thread throws RangeError for sync WebAssembly.Module > 4KB; upgrade asynchronously.
      if (err instanceof RangeError) {
        needsAsyncUpgrade.push({ bytes: simdBytes, kind: 'wasm-simd128' });
      }
    }
    if (mode === 'simd' && needsAsyncUpgrade.length === 0) {
      return new JsFallbackBackend();
    }
  }

  if (mode === 'scalar' || mode === undefined) {
    const scalarBytes = buildScalarKernelWasm();
    try {
      const b = tryCompileSync(scalarBytes, 'wasm-scalar');
      if (b) return b;
    } catch (err) {
      if (err instanceof RangeError) {
        needsAsyncUpgrade.push({ bytes: scalarBytes, kind: 'wasm-scalar' });
      }
    }
  }

  if (needsAsyncUpgrade.length > 0 && options?.onAsyncUpgrade) {
    const candidates = needsAsyncUpgrade;
    const onUpgrade = options.onAsyncUpgrade;
    void (async () => {
      for (const c of candidates) {
        try {
          const upgraded = await tryCompileAsync(c.bytes, c.kind);
          if (upgraded) {
            onUpgrade(upgraded);
            return;
          }
        } catch {
          // Try next tier
        }
      }
    })();
  }

  return new JsFallbackBackend();
}

// Minimum volume samples before waking multi-core SAB workers (benchmarked crossover vs 1-core Wasm SIMD128)
const SAB_VOLUME_MIN_SAMPLES = 16384;
const SAB_GRID_MIN_SAMPLES = 8192;

// Minimum batch sizes before dispatching small float32 math batches to Wasm (avoids copy overhead on tiny batches)
const WASM_MAT4_BATCH_MIN = 4;
const WASM_FRUSTUM_BATCH_MIN = 8;

let singletonKernels: MwComputeKernels | null = null;
let singletonAttachPool: ((pool: ComputePool | undefined) => void) | null = null;

export function createComputeKernels(options?: {
  pool?: ComputePool;
  forceMode?: 'simd' | 'scalar' | 'js';
}): { kernels: MwComputeKernels; attachPool: (pool: ComputePool | undefined) => void } {
  let pool: ComputePool | undefined = options?.pool;
  const rtreeRegistry = new Map<number, RTreeEntry>();
  let nextTreeId = 1;

  let backend: WasmKernelBackend = createWasmKernelBackend({
    forceMode: options?.forceMode,
    onAsyncUpgrade(upgraded) {
      backend = upgraded;
      // Migrate any already-registered RTrees into the upgraded Wasm slab
      for (const entry of rtreeRegistry.values()) {
        entry.wasmOffset = -1;
        entry.wasmBytes = 0;
        backend.uploadRTreeToSlab(entry);
      }
    },
  });

  let perlinVolumeCalls = 0;
  let perlinVolumeSabDispatches = 0;
  let smearedPerlinVolumeCalls = 0;
  let smearedPerlinVolumeSabDispatches = 0;
  let beardifierCalls = 0;
  let rtreeSearches = 0;
  let lightBfsCalls = 0;

  const kernels: MwComputeKernels = {
    RTREE_NODE_STRIDE: 16,

    get simdEnabled(): boolean {
      return backend.kind === 'wasm-simd128';
    },

    get wasmEnabled(): boolean {
      return backend.kind !== 'js-fallback';
    },

    get sabParallelEnabled(): boolean {
      return Boolean(pool?.getStats().sabReady);
    },

    perlinAddToVolume(perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp): void {
      perlinVolumeCalls++;
      if (sX <= 0 || sY <= 0 || sZ <= 0) return;
      const total = sX * sY * sZ;
      if (vals.length < total) return;
      if (
        pool &&
        sX >= 2 &&
        total >= SAB_VOLUME_MIN_SAMPLES &&
        pool.perlinAddToVolumeSync(perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp)
      ) {
        perlinVolumeSabDispatches++;
        return;
      }
      backend.perlinAddToVolumeSlice(perms, vals, sX, sY, sZ, mbX, mbY, mbZ, stX, stY, stZ, ox, oy, oz, xzS, yS, amp, 0, sX);
    },

    smearedPerlinAddToVolume(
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
    ): void {
      smearedPerlinVolumeCalls++;
      if (sX <= 0 || sY <= 0 || sZ <= 0) return;
      const total = sX * sY * sZ;
      if (vals.length < total) return;
      if (
        pool &&
        sX >= 2 &&
        total >= SAB_VOLUME_MIN_SAMPLES &&
        pool.smearedPerlinAddToVolumeSync(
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
        )
      ) {
        smearedPerlinVolumeSabDispatches++;
        return;
      }
      backend.smearedPerlinAddToVolumeSlice(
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
        0,
        sX,
      );
    },

    perlinEvalGrid(perms, coordsInt, coordsFloat, count, out): void {
      if (count <= 0) return;
      if (pool && count >= SAB_GRID_MIN_SAMPLES && pool.getStats().sabReady) {
        pool.evalPerlinGridSync(perms, coordsInt, coordsFloat, count, out);
        return;
      }
      backend.perlinEvalGrid(perms, coordsInt, coordsFloat, count, out);
    },

    beardifierContrib(dx, dy, dz, yToGround): number {
      beardifierCalls++;
      return backend.beardifierContrib(dx, dy, dz, yToGround);
    },

    beardifierBatch(dx, dy, dz, yToGround, count, out, scale = 1.0, accumulate = false): void {
      beardifierCalls++;
      if (count <= 0) return;
      backend.beardifierBatch(dx, dy, dz, yToGround, count, out, scale, accumulate);
    },

    beardifierEvalPoint(x, y, z, boxes, boxCount, junctions = null, junctionCount = 0): number {
      beardifierCalls++;
      if (boxCount <= 0 && junctionCount <= 0) return 0;
      // Avoid copy overhead when only 1-2 boxes/junctions exist
      if (boxCount + junctionCount <= 2) {
        return beardifierEvalPointJs(x, y, z, boxes, boxCount, junctions, junctionCount);
      }
      return backend.beardifierEvalPoint(x, y, z, boxes, boxCount, junctions, junctionCount);
    },

    getBeardKernel(): Float32Array {
      return getBeardKernelJs();
    },

    registerRTree(nodes, nodeCount): number {
      if (nodeCount <= 0 || nodes.length < nodeCount * RTREE_NODE_STRIDE) return -1;
      const id = nextTreeId++;
      const entry: RTreeEntry = {
        id,
        nodes,
        nodeCount: nodeCount | 0,
        wasmOffset: -1,
        wasmBytes: 0,
      };
      backend.uploadRTreeToSlab(entry);
      rtreeRegistry.set(id, entry);
      return id;
    },

    unregisterRTree(treeId): void {
      const entry = rtreeRegistry.get(treeId);
      if (!entry) return;
      backend.freeRTreeFromSlab(entry);
      rtreeRegistry.delete(treeId);
    },

    rtreeSearch(treeId, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx = -1): number {
      rtreeSearches++;
      const entry = rtreeRegistry.get(treeId);
      if (!entry) return -1;
      return backend.rtreeSearchRegistered(entry, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx);
    },

    rtreeSearchFlat(nodes, nodeCount, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx = -1): number {
      rtreeSearches++;
      if (nodeCount <= 0) return -1;
      // For a one-shot unregistered search, JS avoids O(N) copy of the entire tree
      return rtreeSearchJs(nodes, nodeCount, t0, t1, t2, t3, t4, t5, lastLeafNodeIdx);
    },

    rtreeSearchBatch(treeId, targets, count, outLeafNodeIndices, initialLastLeafNodeIdx = -1): void {
      rtreeSearches += Math.max(0, count | 0);
      const entry = rtreeRegistry.get(treeId);
      if (!entry || count <= 0) return;
      backend.rtreeSearchBatchRegistered(entry, targets, count, outLeafNodeIndices, initialLastLeafNodeIdx);
    },

    lightPropagateBfs(nibbles, opacity, seedPositions, seedCount, flags = 0, outBorderMask = null): number {
      lightBfsCalls++;
      return backend.lightPropagateBfs(nibbles, opacity, seedPositions, seedCount, flags, outBorderMask);
    },

    dataLayerUnpack(nibbles, outBytes): void {
      backend.dataLayerUnpack(nibbles, outBytes);
    },

    dataLayerPack(bytes, outNibbles): void {
      backend.dataLayerPack(bytes, outNibbles);
    },

    dataLayerFill(nibbles, lightLevel): void {
      dataLayerFillJs(nibbles, lightLevel);
    },

    dataLayerIsEmpty(nibbles): boolean {
      // Benchmarked: Wasm SIMD128 (zero-alloc) is 1.76x faster than JS Uint32Array and 13.4x faster than JS byte scan
      return backend.dataLayerIsEmpty(nibbles);
    },

    mat4Mul(a, b, out, aOff = 0, bOff = 0, outOff = 0): void {
      // Single 4x4 matmul is faster inline in JS than copying 192B across the Wasm boundary
      mat4MulJs(a, b, out, aOff, bOff, outOff);
    },

    mat4MulBatch(a, b, out, count): void {
      if (count <= 0) return;
      if (count < WASM_MAT4_BATCH_MIN || backend.kind === 'js-fallback') {
        mat4MulBatchJs(a, b, out, count);
        return;
      }
      backend.mat4MulBatch(a, b, out, count);
    },

    frustumTestAabb(planes, minX, minY, minZ, maxX, maxY, maxZ): number {
      // Single AABB vs 6 planes is faster inline in JS than crossing Wasm boundary
      return frustumTestAabbJs(planes, minX, minY, minZ, maxX, maxY, maxZ);
    },

    frustumTestAabbBatch(planes, aabbs, count, outResults): void {
      if (count <= 0) return;
      if (count < WASM_FRUSTUM_BATCH_MIN || backend.kind === 'js-fallback') {
        frustumTestAabbBatchJs(planes, aabbs, count, outResults);
        return;
      }
      backend.frustumTestAabbBatch(planes, aabbs, count, outResults);
    },

    getStats(): MwComputeKernelStats {
      const ps = pool?.getStats();
      return {
        backend: backend.kind,
        simdEnabled: backend.kind === 'wasm-simd128',
        wasmEnabled: backend.kind !== 'js-fallback',
        sabParallelEnabled: Boolean(ps?.sabReady),
        sabWorkers: ps?.sabWorkerCount ?? 0,
        perlinVolumeCalls,
        perlinVolumeSabDispatches,
        smearedPerlinVolumeCalls,
        smearedPerlinVolumeSabDispatches,
        beardifierCalls,
        rtreeSearches,
        lightBfsCalls,
      };
    },
  };

  return {
    kernels,
    attachPool(nextPool: ComputePool | undefined): void {
      pool = nextPool;
    },
  };
}

export function attachComputePoolToKernels(pool: ComputePool | undefined): void {
  singletonAttachPool?.(pool);
}

/**
 * Installs (or updates the ComputePool binding on) `globalThis.__mwKernels`
 * with a clean, stable, zero-allocation Wasm SIMD128 compute API.
 */
export function installGlobalComputeKernels(pool?: ComputePool): MwComputeKernels {
  if (singletonKernels !== null) {
    if (pool !== undefined) {
      singletonAttachPool?.(pool);
    }
    (globalThis as unknown as { __mwKernels?: MwComputeKernels }).__mwKernels = singletonKernels;
    return singletonKernels;
  }
  const created = createComputeKernels({ pool });
  singletonKernels = created.kernels;
  singletonAttachPool = created.attachPool;
  (globalThis as unknown as { __mwKernels?: MwComputeKernels }).__mwKernels = singletonKernels;
  return singletonKernels;
}
