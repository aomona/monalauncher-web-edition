import {
  asLongNumber,
  maybeFinishWorldLoading,
  type MineWebCanvasHost,
  type NativeRegistry,
} from './contracts';
import { requestBestWebGpuAdapter, requestWebGpuDeviceSafe } from './webgpu';
import type {
  RenderWorkerOp,
  RenderWorkerReq,
  RenderWorkerRes,
  WebGpuCapsSnapshot,
} from '../workers/renderWorker';

type Long = bigint | number;

const SLAB_SHIFT = 30n;
const SLAB_OFFSET_MASK = 0x3fffffffn;
const USAGE_MAP_READ = 1;
const BATCH_MAX_STAGED_BYTES = 4 * 1024 * 1024;

function getArenaSliceCopy(memAddr: Long, byteLength: number): Uint8Array {
  if (byteLength <= 0) return new Uint8Array(0);
  const slabs = (globalThis as unknown as { __mwSlabs?: Int8Array[] }).__mwSlabs;
  const big = typeof memAddr === 'bigint' ? memAddr : BigInt(memAddr);
  const slabIdx = Number(big >> SLAB_SHIFT) - 1;
  const offset = Number(big & SLAB_OFFSET_MASK);
  const slab = slabs?.[slabIdx];
  if (!slab) {
    throw new Error(`Invalid MemoryArena address in WebGPU proxy: ${big.toString()}`);
  }
  const out = new Uint8Array(byteLength);
  out.set(new Uint8Array(slab.buffer, slab.byteOffset + offset, byteLength));
  return out;
}

function getArenaTargetView(memAddr: Long, byteLength: number): Uint8Array {
  if (byteLength <= 0) return new Uint8Array(0);
  const slabs = (globalThis as unknown as { __mwSlabs?: Int8Array[] }).__mwSlabs;
  const big = typeof memAddr === 'bigint' ? memAddr : BigInt(memAddr);
  const slabIdx = Number(big >> SLAB_SHIFT) - 1;
  const offset = Number(big & SLAB_OFFSET_MASK);
  const slab = slabs?.[slabIdx];
  if (!slab) {
    throw new Error(`Invalid MemoryArena address in WebGPU proxy: ${big.toString()}`);
  }
  return new Uint8Array(slab.buffer, slab.byteOffset + offset, byteLength);
}

function copyInt8Range(arr: Int8Array | null, offset: number, length: number): ArrayBuffer {
  if (!arr || length <= 0) return new ArrayBuffer(0);
  const src = new Uint8Array(arr.buffer, arr.byteOffset + offset, length);
  const copy = new Uint8Array(length);
  copy.set(src);
  return copy.buffer;
}

function copyInt32Range(arr: Int32Array | null, count?: number): ArrayBuffer {
  if (!arr) return new ArrayBuffer(0);
  const n = count !== undefined ? Math.min(count, arr.length) : arr.length;
  if (n <= 0) return new ArrayBuffer(0);
  const copy = new Int32Array(n);
  copy.set(arr.subarray(0, n));
  return copy.buffer;
}

function copyFloat32Range(arr: Float32Array | null, count?: number): ArrayBuffer {
  if (!arr) return new ArrayBuffer(0);
  const n = count !== undefined ? Math.min(count, arr.length) : arr.length;
  if (n <= 0) return new ArrayBuffer(0);
  const copy = new Float32Array(n);
  copy.set(arr.subarray(0, n));
  return copy.buffer;
}

export interface WebGpuWorkerHandle {
  natives: NativeRegistry;
  caps: WebGpuCapsSnapshot;
  terminate: () => void;
}

export interface WebGpuWorkerInitResult {
  handle: WebGpuWorkerHandle | null;
  /** Non-null if the canvas is still intact & un-touched so the caller can reuse it without requesting a fresh one. */
  returnedCanvas: OffscreenCanvas | null;
  /** True when the OffscreenCanvas was transferred and either touched by WebGPU or lost on worker timeout/error. */
  canvasNeedsReplacement: boolean;
  error?: string;
}

/**
 * Probe WebGPU adapter + device availability BEFORE transferring OffscreenCanvas, then spawn
 * renderWorker.ts to offload WebGPU device encoding, pipeline/bindgroup caches, and rAF pacing.
 * Never silently neuters the OffscreenCanvas on failure.
 */
export async function initWebGpuRenderWorker(
  canvas: OffscreenCanvas,
  host: MineWebCanvasHost,
  options?: { allowFallbackAdapter?: boolean },
): Promise<WebGpuWorkerInitResult> {
  if (typeof Worker === 'undefined' || typeof navigator === 'undefined' || !navigator.gpu) {
    return { handle: null, returnedCanvas: canvas, canvasNeedsReplacement: false, error: 'navigator.gpu unavailable' };
  }

  const found = await requestBestWebGpuAdapter({
    allowFallbackAdapter: options?.allowFallbackAdapter,
  });
  if (!found) {
    return { handle: null, returnedCanvas: canvas, canvasNeedsReplacement: false, error: 'WebGPU adapter unavailable' };
  }

  // Probe device acquisition BEFORE transferring OffscreenCanvas so Linux Vulkan/Mesa
  // requestDevice failures never neuter the canvas or stall fallback to WebGL2.
  const probeDevice = await requestWebGpuDeviceSafe(found.adapter);
  if (!probeDevice) {
    return { handle: null, returnedCanvas: canvas, canvasNeedsReplacement: false, error: 'WebGPU device unavailable' };
  }
  try {
    probeDevice.destroy();
  } catch {
    // Ignore probe cleanup errors.
  }

  const worker = new Worker(new URL('../workers/renderWorker.ts', import.meta.url), {
    type: 'module',
  });

  let nextId = 1;
  let pendingOps: RenderWorkerOp[] = [];
  let pendingTransfers: Transferable[] = [];
  let stagedBytes = 0;

  let frameSeqCounter = 0;
  let lastCompletedFrameSeq = 0;
  let lastTriangles = 0;
  let lastFrameTris = 0;
  let markedRenderThread = false;

  const mapReadShadows = new Map<number, Uint8Array>();
  const queryPoolCache = new Map<number, { values: BigInt64Array; valid: Uint8Array }>();
  const completedCallbackIds: number[] = [];
  const pendingErrors: string[] = [];
  // Zero-clamp macrotask yield using MessageChannel (avoids browser 4ms setTimeout nesting clamp)
  const yieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
  let yieldResolve: (() => void) | null = null;
  if (yieldChannel) {
    yieldChannel.port1.onmessage = () => {
      const fn = yieldResolve;
      yieldResolve = null;
      fn?.();
    };
  }
  const fastYieldMacrotask = (): Promise<void> =>
    yieldChannel
      ? new Promise<void>((resolve) => {
          yieldResolve = resolve;
          yieldChannel.port2.postMessage(null);
        })
      : new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));

  const frameWaiters = new Map<number, () => void>();

  const postReq = (msg: RenderWorkerReq, transfer?: Transferable[]): void => {
    if (transfer && transfer.length > 0) {
      worker.postMessage(msg, transfer);
    } else {
      worker.postMessage(msg);
    }
  };

  const flushBatch = (): void => {
    if (pendingOps.length === 0) return;
    const ops = pendingOps;
    const xfer = pendingTransfers;
    pendingOps = [];
    pendingTransfers = [];
    stagedBytes = 0;
    postReq({ type: 'batch', ops }, xfer);
  };

  const pushOp = (op: RenderWorkerOp, transfer?: ArrayBuffer | null): void => {
    pendingOps.push(op);
    if (transfer && transfer.byteLength > 0) {
      pendingTransfers.push(transfer);
      stagedBytes += transfer.byteLength;
    }
    if (stagedBytes >= BATCH_MAX_STAGED_BYTES) {
      flushBatch();
    }
  };

  type InitOutcome =
    | { ok: true; caps: WebGpuCapsSnapshot }
    | { ok: false; error: string; returnedCanvas: OffscreenCanvas | null; canvasNeedsReplacement: boolean };

  const initOutcome = await new Promise<InitOutcome>((resolve) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({
          ok: false,
          error: 'renderWorker initialization timed out',
          returnedCanvas: null,
          canvasNeedsReplacement: true,
        });
      }
    }, 10000);

    worker.onmessage = (ev: MessageEvent<RenderWorkerRes>) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'initResult':
          if (!settled) {
            settled = true;
            globalThis.clearTimeout(timer);
            if (msg.ok) {
              resolve({ ok: true, caps: msg.caps });
            } else {
              resolve({
                ok: false,
                error: msg.error,
                returnedCanvas: msg.canvas ?? null,
                canvasNeedsReplacement: Boolean(msg.canvasTouched || !msg.canvas),
              });
            }
          }
          break;
        case 'frameDone':
          if (msg.frameSeq > lastCompletedFrameSeq) {
            lastCompletedFrameSeq = msg.frameSeq;
          }
          for (const [seq, wake] of frameWaiters) {
            if (seq <= lastCompletedFrameSeq) {
              frameWaiters.delete(seq);
              wake();
            }
          }
          break;
        case 'readback': {
          const shadow = mapReadShadows.get(msg.dstBufId);
          const bytes = new Uint8Array(msg.data);
          if (shadow && msg.dstOffset + bytes.byteLength <= shadow.byteLength) {
            shadow.set(bytes, msg.dstOffset);
          }
          completedCallbackIds.push(msg.callbackId);
          break;
        }
        case 'queryPoolData': {
          queryPoolCache.set(msg.poolId, {
            values: new BigInt64Array(msg.values),
            valid: new Uint8Array(msg.valid),
          });
          break;
        }
        case 'stats': {
          const t = msg.stats.triangles;
          if (typeof t === 'number') {
            lastFrameTris = Math.max(0, t - lastTriangles);
            lastTriangles = t;
          }
          host.onStats?.(msg.stats);
          break;
        }
        case 'diagnostics': {
          const g = globalThis as unknown as { __mwWebGpuErrors?: number; __mwWebGpuErrorLogs?: string[] };
          if (msg.diag.webGpuErrors !== undefined) g.__mwWebGpuErrors = msg.diag.webGpuErrors;
          if (msg.diag.webGpuErrorLogs) {
            g.__mwWebGpuErrorLogs = msg.diag.webGpuErrorLogs;
            for (const line of msg.diag.webGpuErrorLogs) {
              if (pendingErrors.length < 30) pendingErrors.push(line);
            }
          }
          host.onDiagnostics?.({ ...msg.diag, renderWorkerActive: true });
          break;
        }
        case 'canvasBufferSize':
          host.inputBridge?.setCanvasBufferSize(msg.width, msg.height);
          break;
        case 'log':
          host.onLog?.(msg.level, msg.msg);
          break;
      }
    };

    worker.onerror = (ev) => {
      if (!settled) {
        settled = true;
        globalThis.clearTimeout(timer);
        resolve({
          ok: false,
          error: ev?.message || 'renderWorker error',
          returnedCanvas: null,
          canvasNeedsReplacement: true,
        });
      }
    };

    postReq({ type: 'init', canvas, allowFallbackAdapter: options?.allowFallbackAdapter }, [canvas]);
  });

  if (!initOutcome.ok) {
    worker.terminate();
    return {
      handle: null,
      returnedCanvas: initOutcome.returnedCanvas,
      canvasNeedsReplacement: initOutcome.canvasNeedsReplacement,
      error: initOutcome.error,
    };
  }
  const caps = initOutcome.caps;

  (globalThis as unknown as { __mwRenderWorkerActive?: boolean }).__mwRenderWorkerActive = true;

  const methods: Record<string, (...args: never[]) => unknown> = {
    isAvailable: () => true,
    getAdapterName: () => caps.adapterName,
    getVendorName: () => caps.vendorName,
    getDriverInfo: () => caps.driverInfo,
    getDeviceType: () => caps.deviceType,
    getMaxTextureSize: () => caps.maxTextureSize,
    getMinUniformOffsetAlignment: () => caps.minUniformOffsetAlignment,
    getMaxMemoryAllocationSize: () => caps.maxMemoryAllocationSize,
    getMaxColorAttachments: () => caps.maxColorAttachments,
    getSurfaceFormatOrdinal: () => caps.surfaceFormatOrdinal,
    pollLastDebugMessages: () => {
      const msgs = [...pendingErrors];
      pendingErrors.length = 0;
      return msgs.join('\n');
    },

    createBuffer(_lib: unknown, usage: number, size: Long): number {
      const id = nextId++;
      const sz = asLongNumber(size);
      if (usage & USAGE_MAP_READ) {
        mapReadShadows.set(id, new Uint8Array(Math.max(4, (sz + 3) & ~3)));
      }
      pushOp({ op: 'createBuffer', id, usage, size: sz });
      return id;
    },

    createBufferFromAddr(_lib: unknown, usage: number, memAddr: Long, length: number): number {
      const id = nextId++;
      const copy = getArenaSliceCopy(memAddr, length);
      if (usage & USAGE_MAP_READ) {
        const shadow = new Uint8Array(Math.max(4, (length + 3) & ~3));
        shadow.set(copy);
        mapReadShadows.set(id, shadow);
      }
      pushOp({ op: 'createBufferBytes', id, usage, data: copy.buffer as ArrayBuffer }, copy.buffer as ArrayBuffer);
      return id;
    },

    createBufferFromBytes(_lib: unknown, usage: number, data: Int8Array, offset: number, length: number): number {
      const id = nextId++;
      const ab = copyInt8Range(data, offset, length);
      if (usage & USAGE_MAP_READ) {
        const shadow = new Uint8Array(Math.max(4, (length + 3) & ~3));
        shadow.set(new Uint8Array(ab));
        mapReadShadows.set(id, shadow);
      }
      pushOp({ op: 'createBufferBytes', id, usage, data: ab }, ab);
      return id;
    },

    writeBufferAddr(_lib: unknown, bufId: number, dstOffset: Long, memAddr: Long, length: number): void {
      if (length <= 0) return;
      const off = asLongNumber(dstOffset);
      const copy = getArenaSliceCopy(memAddr, length);
      const shadow = mapReadShadows.get(bufId);
      if (shadow && off + length <= shadow.byteLength) shadow.set(copy, off);
      pushOp({ op: 'writeBuffer', bufId, dstOffset: off, data: copy.buffer as ArrayBuffer }, copy.buffer as ArrayBuffer);
    },

    writeBufferBytes(
      _lib: unknown,
      bufId: number,
      dstOffset: Long,
      data: Int8Array,
      srcOffset: number,
      length: number,
    ): void {
      if (length <= 0 || !data) return;
      const off = asLongNumber(dstOffset);
      const ab = copyInt8Range(data, srcOffset, length);
      const shadow = mapReadShadows.get(bufId);
      if (shadow && off + length <= shadow.byteLength) shadow.set(new Uint8Array(ab), off);
      pushOp({ op: 'writeBuffer', bufId, dstOffset: off, data: ab }, ab);
    },

    copyBufferToBuffer(_lib: unknown, srcId: number, srcOff: Long, dstId: number, dstOff: Long, size: Long): void {
      const len = asLongNumber(size);
      if (len <= 0) return;
      const so = asLongNumber(srcOff);
      const doff = asLongNumber(dstOff);
      const ss = mapReadShadows.get(srcId);
      const ds = mapReadShadows.get(dstId);
      if (ss && ds && doff + len <= ds.byteLength && so + len <= ss.byteLength) {
        ds.set(ss.subarray(so, so + len), doff);
      }
      pushOp({ op: 'copyBufferToBuffer', srcId, srcOff: so, dstId, dstOff: doff, size: len });
    },

    readBufferToAddr(_lib: unknown, bufId: number, offset: Long, memAddr: Long, length: number): void {
      const shadow = mapReadShadows.get(bufId);
      if (!shadow || length <= 0) return;
      const off = asLongNumber(offset);
      const dst = getArenaTargetView(memAddr, length);
      dst.set(shadow.subarray(off, off + length));
    },

    readBufferToBytes(_lib: unknown, bufId: number, offset: Long, dst: Int8Array, dstOffset: number, length: number): void {
      const shadow = mapReadShadows.get(bufId);
      if (!shadow || !dst || length <= 0) return;
      const off = asLongNumber(offset);
      const out = new Uint8Array(dst.buffer, dst.byteOffset + dstOffset, length);
      out.set(shadow.subarray(off, off + length));
    },

    destroyBuffer(_lib: unknown, bufId: number): void {
      mapReadShadows.delete(bufId);
      pushOp({ op: 'destroyBuffer', bufId });
    },

    createTexture(
      _lib: unknown,
      label: string | null,
      usage: number,
      formatOrd: number,
      width: number,
      height: number,
      depthOrLayers: number,
      mipLevels: number,
    ): number {
      const id = nextId++;
      pushOp({
        op: 'createTexture',
        id,
        label,
        usage,
        formatOrd,
        width,
        height,
        depthOrLayers,
        mipLevels,
      });
      return id;
    },

    destroyTexture(_lib: unknown, texId: number): void {
      pushOp({ op: 'destroyTexture', texId });
    },

    createTextureView(_lib: unknown, texId: number, baseMipLevel: number, mipLevels: number): number {
      const id = nextId++;
      pushOp({ op: 'createTextureView', id, texId, baseMipLevel, mipLevels });
      return id;
    },

    destroyTextureView(_lib: unknown, viewId: number): void {
      pushOp({ op: 'destroyTextureView', viewId });
    },

    createSampler(
      _lib: unknown,
      addrU: number,
      addrV: number,
      minFilter: number,
      magFilter: number,
      maxAnisotropy: number,
      maxLod: number,
    ): number {
      const id = nextId++;
      pushOp({
        op: 'createSampler',
        id,
        addrU,
        addrV,
        minFilter,
        magFilter,
        maxAnisotropy,
        maxLod,
      });
      return id;
    },

    destroySampler(_lib: unknown, samplerId: number): void {
      pushOp({ op: 'destroySampler', samplerId });
    },

    writeTextureAddr(
      _lib: unknown,
      texId: number,
      mipLevel: number,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      srcStride: number,
      formatOrd: number,
      memAddr: Long,
      byteLen: number,
    ): void {
      if (w <= 0 || h <= 0) return;
      const copy = getArenaSliceCopy(memAddr, byteLen);
      pushOp(
        {
          op: 'writeTexture',
          texId,
          mipLevel,
          x,
          y,
          z,
          w,
          h,
          srcStride,
          formatOrd,
          data: copy.buffer as ArrayBuffer,
        },
        copy.buffer as ArrayBuffer,
      );
    },

    writeTextureBytes(
      _lib: unknown,
      texId: number,
      mipLevel: number,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      srcStride: number,
      formatOrd: number,
      data: Int8Array,
      srcOffset: number,
      byteLen: number,
    ): void {
      if (!data || w <= 0 || h <= 0) return;
      const ab = copyInt8Range(data, srcOffset, byteLen);
      pushOp({ op: 'writeTexture', texId, mipLevel, x, y, z, w, h, srcStride, formatOrd, data: ab }, ab);
    },

    copyBufferToTexture(
      _lib: unknown,
      bufId: number,
      offset: Long,
      bufStride: number,
      bufHeight: number,
      texId: number,
      mipLevel: number,
      x: number,
      y: number,
      z: number,
      width: number,
      height: number,
      depth: number,
    ): void {
      if (width <= 0 || height <= 0) return;
      pushOp({
        op: 'copyBufferToTexture',
        bufId,
        offset: asLongNumber(offset),
        bufStride,
        bufHeight,
        texId,
        mipLevel,
        x,
        y,
        z,
        width,
        height,
        depth,
      });
    },

    copyTextureToBuffer(
      _lib: unknown,
      texId: number,
      mipLevel: number,
      x: number,
      y: number,
      z: number,
      w: number,
      h: number,
      d: number,
      dstBufId: number,
      dstOffset: Long,
      callbackId: number,
    ): void {
      pushOp({
        op: 'copyTextureToBuffer',
        texId,
        mipLevel,
        x,
        y,
        z,
        w,
        h,
        d,
        dstBufId,
        dstOffset: asLongNumber(dstOffset),
        callbackId,
      });
    },

    copyTextureToTexture(
      _lib: unknown,
      srcTexId: number,
      srcMip: number,
      srcX: number,
      srcY: number,
      dstTexId: number,
      dstMip: number,
      dstX: number,
      dstY: number,
      w: number,
      h: number,
    ): void {
      if (w <= 0 || h <= 0) return;
      pushOp({ op: 'copyTextureToTexture', srcTexId, srcMip, srcX, srcY, dstTexId, dstMip, dstX, dstY, w, h });
    },

    compilePipeline(
      _lib: unknown,
      name: string | null,
      vertIrBytes: Int8Array,
      fragIrBytes: Int8Array | null,
      uniformNamesJoined: string | null,
      uniformBindings: Int32Array,
      uniformTypes: Int32Array,
      uniformFormats: Int32Array,
      vbSlots: Int32Array,
      vbStrides: Int32Array,
      vbStepRates: Int32Array,
      attrSlots: Int32Array,
      attrLocs: Int32Array,
      attrOffsets: Int32Array,
      attrFormats: Int32Array,
      depthCompareOp: number,
      depthWrite: number,
      depthBiasScale: number,
      depthBiasConst: number,
      stencilParams: Int32Array,
      cull: number,
      topology: number,
      colorCount: number,
      blendParams: Int32Array,
      colorWriteMasks: Int32Array,
    ): number {
      const id = nextId++;
      const vertIr = copyInt8Range(vertIrBytes, 0, vertIrBytes.byteLength);
      const fragIr = fragIrBytes && fragIrBytes.byteLength > 0 ? copyInt8Range(fragIrBytes, 0, fragIrBytes.byteLength) : null;
      const uBindings = copyInt32Range(uniformBindings);
      const uTypes = copyInt32Range(uniformTypes);
      const uFmts = copyInt32Range(uniformFormats);
      const vSlots = copyInt32Range(vbSlots);
      const vStrides = copyInt32Range(vbStrides);
      const vSteps = copyInt32Range(vbStepRates);
      const aSlots = copyInt32Range(attrSlots);
      const aLocs = copyInt32Range(attrLocs);
      const aOffs = copyInt32Range(attrOffsets);
      const aFmts = copyInt32Range(attrFormats);
      const sParams = copyInt32Range(stencilParams);
      const bParams = copyInt32Range(blendParams);
      const cMasks = copyInt32Range(colorWriteMasks);

      pendingOps.push({
        op: 'compilePipeline',
        id,
        name,
        vertIr,
        fragIr,
        uniformNamesJoined,
        uniformBindings: uBindings,
        uniformTypes: uTypes,
        uniformFormats: uFmts,
        vbSlots: vSlots,
        vbStrides: vStrides,
        vbStepRates: vSteps,
        attrSlots: aSlots,
        attrLocs: aLocs,
        attrOffsets: aOffs,
        attrFormats: aFmts,
        depthCompareOp,
        depthWrite,
        depthBiasScale,
        depthBiasConst,
        stencilParams: sParams,
        cull,
        topology,
        colorCount,
        blendParams: bParams,
        colorWriteMasks: cMasks,
      });
      for (const ab of [vertIr, fragIr, uBindings, uTypes, uFmts, vSlots, vStrides, vSteps, aSlots, aLocs, aOffs, aFmts, sParams, bParams, cMasks]) {
        if (ab && ab.byteLength > 0) {
          pendingTransfers.push(ab);
          stagedBytes += ab.byteLength;
        }
      }
      flushBatch();
      return id;
    },

    destroyPipeline(_lib: unknown, pipeId: number): void {
      pushOp({ op: 'destroyPipeline', pipeId });
    },

    clearColorTexture(_lib: unknown, texId: number, r: number, g: number, b: number, a: number): void {
      pushOp({ op: 'clearColorTexture', texId, r, g, b, a });
    },

    clearDepthTexture(_lib: unknown, texId: number, depth: number): void {
      pushOp({ op: 'clearDepthTexture', texId, depth });
    },

    clearStencilTexture(_lib: unknown, texId: number, stencil: number): void {
      pushOp({ op: 'clearStencilTexture', texId, stencil });
    },

    clearColorAndDepth(
      _lib: unknown,
      colorTexId: number,
      r: number,
      g: number,
      b: number,
      a: number,
      depthTexId: number,
      depth: number,
      x: number,
      y: number,
      w: number,
      h: number,
      mipLevel = 0,
    ): void {
      pushOp({ op: 'clearColorAndDepth', colorTexId, r, g, b, a, depthTexId, depth, x, y, w, h, mipLevel });
    },

    beginRenderPass(
      _lib: unknown,
      label: string | null,
      colorCount: number,
      colorViewIds: Int32Array,
      hasColorClear: Int32Array,
      colorClears: Float32Array,
      depthViewId: number,
      hasDepthClear: number,
      depthClear: number,
      hasStencilClear: number,
      stencilClear: number,
      areaX: number,
      areaY: number,
      areaW: number,
      areaH: number,
    ): number {
      const cIds = copyInt32Range(colorViewIds, colorCount);
      const hClr = copyInt32Range(hasColorClear, colorCount);
      const cClrs = copyFloat32Range(colorClears, colorCount * 4);
      pendingOps.push({
        op: 'beginRenderPass',
        label,
        colorCount,
        colorViewIds: cIds,
        hasColorClear: hClr,
        colorClears: cClrs,
        depthViewId,
        hasDepthClear,
        depthClear,
        hasStencilClear,
        stencilClear,
        areaX,
        areaY,
        areaW,
        areaH,
      });
      for (const ab of [cIds, hClr, cClrs]) {
        if (ab.byteLength > 0) {
          pendingTransfers.push(ab);
          stagedBytes += ab.byteLength;
        }
      }
      return 1;
    },

    beginRenderPassFast(
      _lib: unknown,
      colorCount: number,
      colorViewIds: Int32Array,
      hasColorClear: Int32Array,
      colorClears: Float32Array,
      depthViewId: number,
      hasDepthClear: number,
      depthClear: number,
      hasStencilClear: number,
      stencilClear: number,
      areaX: number,
      areaY: number,
      areaW: number,
      areaH: number,
    ): number {
      return (methods.beginRenderPass as (...args: unknown[]) => number)(
        _lib,
        null,
        colorCount,
        colorViewIds,
        hasColorClear,
        colorClears,
        depthViewId,
        hasDepthClear,
        depthClear,
        hasStencilClear,
        stencilClear,
        areaX,
        areaY,
        areaW,
        areaH,
      );
    },

    flushRenderPassCommands(_lib: unknown, cmdBuf: Int32Array, count: number): void {
      if (!cmdBuf || count <= 0) return;
      const ab = copyInt32Range(cmdBuf, count);
      pushOp({ op: 'flushRenderPassCommands', cmdBuf: ab, count }, ab);
    },

    endRenderPass(): void {
      pushOp({ op: 'endRenderPass' });
    },

    submitEncoder(): number {
      pushOp({ op: 'submitEncoder' });
      flushBatch();
      return 1;
    },

    pollCompletedReadbacks(_lib: unknown, outCallbackIds: Int32Array, maxOut: number): number {
      const n = Math.min(maxOut, completedCallbackIds.length);
      for (let i = 0; i < n; i++) {
        outCallbackIds[i] = completedCallbackIds.shift()!;
      }
      return n;
    },

    configureSurface(_lib: unknown, width: number, height: number): void {
      pushOp({ op: 'configureSurface', width, height });
      flushBatch();
    },

    blitSurfaceFromTexture(_lib: unknown, srcViewId: number): void {
      pushOp({ op: 'blitSurfaceFromTexture', srcViewId });
      flushBatch();
    },

    async presentSurface(): Promise<boolean> {
      if (!markedRenderThread) {
        const mark = (globalThis as unknown as { __mwMarkRenderThread?: () => void }).__mwMarkRenderThread;
        if (typeof mark === 'function') {
          mark();
          markedRenderThread = true;
        }
      }
      const setWantRender = (globalThis as unknown as { __mwSetWantRender?: (v: boolean) => void }).__mwSetWantRender;
      setWantRender?.(false);

      host.onFrameSwapped?.();
      flushBatch();

      const worldLoading = Boolean((globalThis as unknown as { __mwIsWorldLoading?: boolean }).__mwIsWorldLoading);
      const visible = host.inputBridge ? host.inputBridge.getMetrics().visible : true;
      const seq = ++frameSeqCounter;
      postReq({ type: 'present', frameSeq: seq, visible, worldLoading });

      const waitSeq = worldLoading ? seq : seq - 1;
      if (waitSeq > 0 && lastCompletedFrameSeq < waitSeq) {
        await new Promise<void>((resolve) => {
          if (lastCompletedFrameSeq >= waitSeq) {
            resolve();
            return;
          }
          frameWaiters.set(waitSeq, resolve);
        });
      } else {
        // Yield cleanly to macrotask queue without triggering 4ms setTimeout timer clamping.
        await fastYieldMacrotask();
      }
      if (worldLoading) {
        // Give worldgen/chunk workers ~90ms per loading-screen frame (~8 FPS progress UI, ~90% CPU to chunkgen).
        await new Promise<void>((resolve) => setTimeout(resolve, 90));
      }

      maybeFinishWorldLoading(lastFrameTris);
      setWantRender?.(true);
      return true;
    },

    createQueryPool(_lib: unknown, size: number): number {
      const count = Math.max(1, size | 0);
      const id = nextId++;
      queryPoolCache.set(id, { values: new BigInt64Array(count), valid: new Uint8Array(count) });
      pushOp({ op: 'createQueryPool', id, size: count });
      return id;
    },

    destroyQueryPool(_lib: unknown, poolId: number): void {
      queryPoolCache.delete(poolId);
      pushOp({ op: 'destroyQueryPool', poolId });
    },

    writeTimestamp(_lib: unknown, poolId: number, index: number): void {
      pushOp({ op: 'writeTimestamp', poolId, index });
    },

    readQueryPool(
      _lib: unknown,
      poolId: number,
      start: number,
      count: number,
      outLo: Int32Array,
      outHi: Int32Array,
      outValid: Int32Array,
    ): void {
      const rec = queryPoolCache.get(poolId);
      if (!rec || !outLo || !outHi || !outValid) return;
      const n = Math.min(count, rec.values.length - start, outLo.length, outHi.length, outValid.length);
      for (let i = 0; i < n; i++) {
        const idx = start + i;
        if (idx >= 0 && rec.valid[idx]) {
          const v = rec.values[idx];
          outLo[i] = Number(BigInt.asIntN(32, v));
          outHi[i] = Number(BigInt.asIntN(32, v >> 32n));
          outValid[i] = 1;
        } else {
          outLo[i] = 0;
          outHi[i] = 0;
          outValid[i] = 0;
        }
      }
    },
  };

  const natives = Object.fromEntries(
    Object.entries(methods).map(([name, fn]) => [`Java_org_lwjgl_webgpu_WebGpuBridge_${name}`, fn]),
  ) as NativeRegistry;

  return {
    handle: {
      natives,
      caps,
      terminate() {
        (globalThis as unknown as { __mwRenderWorkerActive?: boolean }).__mwRenderWorkerActive = false;
        for (const wake of frameWaiters.values()) wake();
        frameWaiters.clear();
        try {
          postReq({ type: 'dispose' });
        } catch {}
        worker.terminate();
      },
    },
    returnedCanvas: null,
    canvasNeedsReplacement: false,
  };
}
