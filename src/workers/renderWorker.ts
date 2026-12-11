import type { MineWebCanvasHost, MineWebRuntimeStats, WebGpuSession, WorkerDiagnostics } from '../natives/contracts';
import {
  createWebGpuCore,
  initWebGpuSession,
  SAB_HDR_CLOSED,
  SAB_HDR_CMD_READ,
  SAB_HDR_CMD_WRITE,
  SAB_HDR_PRODUCER_WAITING,
  SAB_HDR_WAKE_PENDING,
  WEBGPU_SAB_DATA_OFFSET,
  WebGpuSabReader,
  type WebGpuCoreHandle,
} from '../natives/webgpu';
import { preloadShaderCache } from '../natives/shader';

export type RenderWorkerOp =
  | { op: 'createBuffer'; id: number; usage: number; size: number }
  | { op: 'createBufferBytes'; id: number; usage: number; data: ArrayBuffer }
  | { op: 'writeBuffer'; bufId: number; dstOffset: number; data: ArrayBuffer }
  | { op: 'copyBufferToBuffer'; srcId: number; srcOff: number; dstId: number; dstOff: number; size: number }
  | { op: 'destroyBuffer'; bufId: number }
  | {
      op: 'createTexture';
      id: number;
      label: string | null;
      usage: number;
      formatOrd: number;
      width: number;
      height: number;
      depthOrLayers: number;
      mipLevels: number;
    }
  | { op: 'destroyTexture'; texId: number }
  | { op: 'createTextureView'; id: number; texId: number; baseMipLevel: number; mipLevels: number }
  | { op: 'destroyTextureView'; viewId: number }
  | {
      op: 'createSampler';
      id: number;
      addrU: number;
      addrV: number;
      minFilter: number;
      magFilter: number;
      maxAnisotropy: number;
      maxLod: number;
    }
  | { op: 'destroySampler'; samplerId: number }
  | {
      op: 'writeTexture';
      texId: number;
      mipLevel: number;
      x: number;
      y: number;
      z: number;
      w: number;
      h: number;
      srcStride: number;
      formatOrd: number;
      data: ArrayBuffer;
    }
  | {
      op: 'copyBufferToTexture';
      bufId: number;
      offset: number;
      bufStride: number;
      bufHeight: number;
      texId: number;
      mipLevel: number;
      x: number;
      y: number;
      z: number;
      width: number;
      height: number;
      depth: number;
    }
  | {
      op: 'copyTextureToBuffer';
      texId: number;
      mipLevel: number;
      x: number;
      y: number;
      z: number;
      w: number;
      h: number;
      d: number;
      dstBufId: number;
      dstOffset: number;
      callbackId: number;
    }
  | {
      op: 'copyTextureToTexture';
      srcTexId: number;
      srcMip: number;
      srcX: number;
      srcY: number;
      dstTexId: number;
      dstMip: number;
      dstX: number;
      dstY: number;
      w: number;
      h: number;
    }
  | {
      op: 'compilePipeline';
      id: number;
      name: string | null;
      vertIr: ArrayBuffer;
      fragIr: ArrayBuffer | null;
      uniformNamesJoined: string | null;
      uniformBindings: ArrayBuffer;
      uniformTypes: ArrayBuffer;
      uniformFormats: ArrayBuffer;
      vbSlots: ArrayBuffer;
      vbStrides: ArrayBuffer;
      vbStepRates: ArrayBuffer;
      attrSlots: ArrayBuffer;
      attrLocs: ArrayBuffer;
      attrOffsets: ArrayBuffer;
      attrFormats: ArrayBuffer;
      depthCompareOp: number;
      depthWrite: number;
      depthBiasScale: number;
      depthBiasConst: number;
      stencilParams: ArrayBuffer;
      cull: number;
      topology: number;
      colorCount: number;
      blendParams: ArrayBuffer;
      colorWriteMasks: ArrayBuffer;
    }
  | { op: 'destroyPipeline'; pipeId: number }
  | { op: 'clearColorTexture'; texId: number; r: number; g: number; b: number; a: number }
  | { op: 'clearDepthTexture'; texId: number; depth: number }
  | { op: 'clearStencilTexture'; texId: number; stencil: number }
  | {
      op: 'clearColorAndDepth';
      colorTexId: number;
      r: number;
      g: number;
      b: number;
      a: number;
      depthTexId: number;
      depth: number;
      x: number;
      y: number;
      w: number;
      h: number;
      mipLevel: number;
    }
  | {
      op: 'beginRenderPass';
      label: string | null;
      colorCount: number;
      colorViewIds: ArrayBuffer;
      hasColorClear: ArrayBuffer;
      colorClears: ArrayBuffer;
      depthViewId: number;
      hasDepthClear: number;
      depthClear: number;
      hasStencilClear: number;
      stencilClear: number;
      areaX: number;
      areaY: number;
      areaW: number;
      areaH: number;
    }
  | { op: 'flushRenderPassCommands'; cmdBuf: ArrayBuffer; count: number }
  | { op: 'endRenderPass' }
  | { op: 'submitEncoder' }
  | { op: 'configureSurface'; width: number; height: number }
  | { op: 'blitSurfaceFromTexture'; srcViewId: number }
  | { op: 'createQueryPool'; id: number; size: number }
  | { op: 'destroyQueryPool'; poolId: number }
  | { op: 'writeTimestamp'; poolId: number; index: number };

export type RenderWorkerReq =
  | { type: 'init'; canvas: OffscreenCanvas; allowFallbackAdapter?: boolean; sab?: SharedArrayBuffer | null }
  | { type: 'sabDrain' }
  | { type: 'batch'; ops: RenderWorkerOp[]; sabBarrier?: boolean }
  | { type: 'present'; frameSeq: number; visible: boolean; worldLoading: boolean; sabBarrier?: boolean }
  | { type: 'dispose' };

export interface WebGpuCapsSnapshot {
  adapterName: string;
  vendorName: string;
  driverInfo: string;
  deviceType: number;
  maxTextureSize: number;
  minUniformOffsetAlignment: number;
  maxMemoryAllocationSize: number;
  maxColorAttachments: number;
  surfaceFormatOrdinal: number;
}

export type RenderWorkerRes =
  | { type: 'initResult'; ok: true; caps: WebGpuCapsSnapshot; sabActive?: boolean }
  | { type: 'initResult'; ok: false; error: string; canvas?: OffscreenCanvas; canvasTouched?: boolean }
  | { type: 'frameDone'; frameSeq: number; frameTris: number }
  | { type: 'readback'; callbackId: number; dstBufId: number; dstOffset: number; data: ArrayBuffer }
  | { type: 'queryPoolData'; poolId: number; values: ArrayBuffer; valid: ArrayBuffer }
  | { type: 'stats'; stats: Partial<MineWebRuntimeStats> }
  | { type: 'diagnostics'; diag: Partial<WorkerDiagnostics> }
  | { type: 'canvasBufferSize'; width: number; height: number }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; msg: string };

let session: WebGpuSession | null = null;
let core: WebGpuCoreHandle | null = null;
let sabReader: WebGpuSabReader | null = null;
let lastVisible = true;
let lastWorldLoading = false;
let lastPresentFrameTris = 0;
let workChain: Promise<void> = Promise.resolve();

function post(msg: RenderWorkerRes, transfer?: Transferable[]): void {
  const g = self as unknown as { postMessage: (v: unknown, t?: Transferable[]) => void };
  if (transfer && transfer.length > 0) {
    g.postMessage(msg, transfer);
  } else {
    g.postMessage(msg);
  }
}

function executeOp(op: RenderWorkerOp): void {
  if (!core) return;
  const n = core.natives;
  switch (op.op) {
    case 'createBuffer':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createBuffer(null, op.usage, op.size);
      break;
    case 'createBufferBytes':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createBufferFromBytes(
        null,
        op.usage,
        new Int8Array(op.data),
        0,
        op.data.byteLength,
      );
      break;
    case 'writeBuffer':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_writeBufferBytes(
        null,
        op.bufId,
        op.dstOffset,
        new Int8Array(op.data),
        0,
        op.data.byteLength,
      );
      break;
    case 'copyBufferToBuffer':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_copyBufferToBuffer(
        null,
        op.srcId,
        op.srcOff,
        op.dstId,
        op.dstOff,
        op.size,
      );
      break;
    case 'destroyBuffer':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroyBuffer(null, op.bufId);
      break;
    case 'createTexture':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createTexture(
        null,
        op.label,
        op.usage,
        op.formatOrd,
        op.width,
        op.height,
        op.depthOrLayers,
        op.mipLevels,
      );
      break;
    case 'destroyTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroyTexture(null, op.texId);
      break;
    case 'createTextureView':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createTextureView(
        null,
        op.texId,
        op.baseMipLevel,
        op.mipLevels,
      );
      break;
    case 'destroyTextureView':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroyTextureView(null, op.viewId);
      break;
    case 'createSampler':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createSampler(
        null,
        op.addrU,
        op.addrV,
        op.minFilter,
        op.magFilter,
        op.maxAnisotropy,
        op.maxLod,
      );
      break;
    case 'destroySampler':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroySampler(null, op.samplerId);
      break;
    case 'writeTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_writeTextureBytes(
        null,
        op.texId,
        op.mipLevel,
        op.x,
        op.y,
        op.z,
        op.w,
        op.h,
        op.srcStride,
        op.formatOrd,
        new Int8Array(op.data),
        0,
        op.data.byteLength,
      );
      break;
    case 'copyBufferToTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_copyBufferToTexture(
        null,
        op.bufId,
        op.offset,
        op.bufStride,
        op.bufHeight,
        op.texId,
        op.mipLevel,
        op.x,
        op.y,
        op.z,
        op.width,
        op.height,
        op.depth,
      );
      break;
    case 'copyTextureToBuffer':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_copyTextureToBuffer(
        null,
        op.texId,
        op.mipLevel,
        op.x,
        op.y,
        op.z,
        op.w,
        op.h,
        op.d,
        op.dstBufId,
        op.dstOffset,
        op.callbackId,
      );
      break;
    case 'copyTextureToTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_copyTextureToTexture(
        null,
        op.srcTexId,
        op.srcMip,
        op.srcX,
        op.srcY,
        op.dstTexId,
        op.dstMip,
        op.dstX,
        op.dstY,
        op.w,
        op.h,
      );
      break;
    case 'compilePipeline':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_compilePipeline(
        null,
        op.name,
        new Int8Array(op.vertIr),
        op.fragIr ? new Int8Array(op.fragIr) : null,
        op.uniformNamesJoined,
        new Int32Array(op.uniformBindings),
        new Int32Array(op.uniformTypes),
        new Int32Array(op.uniformFormats),
        new Int32Array(op.vbSlots),
        new Int32Array(op.vbStrides),
        new Int32Array(op.vbStepRates),
        new Int32Array(op.attrSlots),
        new Int32Array(op.attrLocs),
        new Int32Array(op.attrOffsets),
        new Int32Array(op.attrFormats),
        op.depthCompareOp,
        op.depthWrite,
        op.depthBiasScale,
        op.depthBiasConst,
        new Int32Array(op.stencilParams),
        op.cull,
        op.topology,
        op.colorCount,
        new Int32Array(op.blendParams),
        new Int32Array(op.colorWriteMasks),
      );
      break;
    case 'destroyPipeline':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroyPipeline(null, op.pipeId);
      break;
    case 'clearColorTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_clearColorTexture(null, op.texId, op.r, op.g, op.b, op.a);
      break;
    case 'clearDepthTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_clearDepthTexture(null, op.texId, op.depth);
      break;
    case 'clearStencilTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_clearStencilTexture(null, op.texId, op.stencil);
      break;
    case 'clearColorAndDepth':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_clearColorAndDepth(
        null,
        op.colorTexId,
        op.r,
        op.g,
        op.b,
        op.a,
        op.depthTexId,
        op.depth,
        op.x,
        op.y,
        op.w,
        op.h,
        op.mipLevel,
      );
      break;
    case 'beginRenderPass':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_beginRenderPass(
        null,
        op.label,
        op.colorCount,
        new Int32Array(op.colorViewIds),
        new Int32Array(op.hasColorClear),
        new Float32Array(op.colorClears),
        op.depthViewId,
        op.hasDepthClear,
        op.depthClear,
        op.hasStencilClear,
        op.stencilClear,
        op.areaX,
        op.areaY,
        op.areaW,
        op.areaH,
      );
      break;
    case 'flushRenderPassCommands':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_flushRenderPassCommands(
        null,
        new Int32Array(op.cmdBuf),
        op.count,
      );
      break;
    case 'endRenderPass':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_endRenderPass(null);
      break;
    case 'submitEncoder':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_submitEncoder(null);
      break;
    case 'configureSurface':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_configureSurface(null, op.width, op.height);
      break;
    case 'blitSurfaceFromTexture':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_blitSurfaceFromTexture(null, op.srcViewId);
      break;
    case 'createQueryPool':
      core.setForcedNextId(op.id);
      n.Java_org_lwjgl_webgpu_WebGpuBridge_createQueryPool(null, op.size);
      break;
    case 'destroyQueryPool':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_destroyQueryPool(null, op.poolId);
      break;
    case 'writeTimestamp':
      n.Java_org_lwjgl_webgpu_WebGpuBridge_writeTimestamp(null, op.poolId, op.index);
      break;
  }
}

async function handleMessage(msg: RenderWorkerReq): Promise<void> {
  if (msg.type === 'init') {
    let canvasTouched = false;
    try {
      const [initSess] = await Promise.all([
        initWebGpuSession(msg.canvas, {
          allowFallbackAdapter: msg.allowFallbackAdapter,
          onCanvasTouched: () => {
            canvasTouched = true;
          },
        }),
        preloadShaderCache().catch(() => {}),
      ]);
      session = initSess;
      if (!session) {
        const errText = 'WebGPU adapter/device/context unavailable in renderWorker';
        if (!canvasTouched) {
          post({ type: 'initResult', ok: false, error: errText, canvas: msg.canvas, canvasTouched: false }, [
            msg.canvas,
          ]);
        } else {
          post({ type: 'initResult', ok: false, error: errText, canvasTouched: true });
        }
        return;
      }
      const host: MineWebCanvasHost = {
        canvas: msg.canvas,
        getGl: () => null,
        getWebGpu: () => session,
        inputBridge: {
          getMetrics: () => ({
            rectWidth: msg.canvas.width,
            rectHeight: msg.canvas.height,
            rectLeft: 0,
            rectTop: 0,
            bufferWidth: msg.canvas.width,
            bufferHeight: msg.canvas.height,
            dpr: 1,
            screenWidth: msg.canvas.width,
            screenHeight: msg.canvas.height,
            pointerLocked: false,
            fullscreen: false,
            visible: lastVisible,
          }),
          subscribe: () => () => {},
          requestPointerLock: () => {},
          exitPointerLock: () => {},
          setFullscreen: () => {},
          setClipboardText: () => {},
          setCanvasBufferSize: (width, height) => post({ type: 'canvasBufferSize', width, height }),
          narratorSay: () => {},
          narratorClear: () => {},
        },
        onStats: (stats) => post({ type: 'stats', stats }),
        onLog: (level, logMsg) => post({ type: 'log', level, msg: logMsg }),
        onDiagnostics: (diag) => post({ type: 'diagnostics', diag }),
      };

      core = createWebGpuCore(host, {
        isVisible: () => lastVisible,
        isWorldLoading: () => lastWorldLoading,
        hostedInRenderWorker: true,
        onPresentComplete: (frameTris) => {
          lastPresentFrameTris = frameTris;
        },
        onReadbackData: (callbackId, dstBufId, dstOffset, data) => {
          post({ type: 'readback', callbackId, dstBufId, dstOffset, data: data.buffer as ArrayBuffer }, [
            data.buffer as ArrayBuffer,
          ]);
        },
        onQueryPoolData: (poolId, values, valid) => {
          post(
            {
              type: 'queryPoolData',
              poolId,
              values: values.buffer as ArrayBuffer,
              valid: valid.buffer as ArrayBuffer,
            },
            [values.buffer as ArrayBuffer, valid.buffer as ArrayBuffer],
          );
        },
      });

      sabReader = null;
      if (msg.sab && typeof SharedArrayBuffer !== 'undefined' && msg.sab instanceof SharedArrayBuffer) {
        let gpuAcceptsSharedView = true;
        try {
          const probeBuf = session.device.createBuffer({
            label: 'MineWeb SabProbe',
            size: 4,
            usage: GPUBufferUsage.COPY_DST,
          });
          session.device.queue.writeBuffer(probeBuf, 0, new Uint8Array(msg.sab, WEBGPU_SAB_DATA_OFFSET, 4));
          probeBuf.destroy();
        } catch {
          gpuAcceptsSharedView = false;
        }
        sabReader = new WebGpuSabReader(msg.sab, gpuAcceptsSharedView);
      }

      const n = core.natives;
      post({
        type: 'initResult',
        ok: true,
        sabActive: Boolean(sabReader),
        caps: {
          adapterName: n.Java_org_lwjgl_webgpu_WebGpuBridge_getAdapterName(null) as string,
          vendorName: n.Java_org_lwjgl_webgpu_WebGpuBridge_getVendorName(null) as string,
          driverInfo: n.Java_org_lwjgl_webgpu_WebGpuBridge_getDriverInfo(null) as string,
          deviceType: Number(n.Java_org_lwjgl_webgpu_WebGpuBridge_getDeviceType(null)),
          maxTextureSize: Number(n.Java_org_lwjgl_webgpu_WebGpuBridge_getMaxTextureSize(null)),
          minUniformOffsetAlignment: Number(
            n.Java_org_lwjgl_webgpu_WebGpuBridge_getMinUniformOffsetAlignment(null),
          ),
          maxMemoryAllocationSize: Number(
            n.Java_org_lwjgl_webgpu_WebGpuBridge_getMaxMemoryAllocationSize(null),
          ),
          maxColorAttachments: Number(n.Java_org_lwjgl_webgpu_WebGpuBridge_getMaxColorAttachments(null)),
          surfaceFormatOrdinal: Number(n.Java_org_lwjgl_webgpu_WebGpuBridge_getSurfaceFormatOrdinal(null)),
        },
      });
    } catch (err) {
      const errText = err instanceof Error ? err.message : String(err);
      if (!canvasTouched) {
        try {
          post({ type: 'initResult', ok: false, error: errText, canvas: msg.canvas, canvasTouched: false }, [
            msg.canvas,
          ]);
          return;
        } catch {
          // Fall through without canvas transfer if already detached.
        }
      }
      post({ type: 'initResult', ok: false, error: errText, canvasTouched });
    }
    return;
  }

  if (msg.type === 'sabDrain') {
    if (sabReader && core) {
      const res = sabReader.drain(core, false);
      Atomics.store(sabReader.hdr, SAB_HDR_WAKE_PENDING, 0);
      if (
        !res.stoppedAtBarrier &&
        Atomics.load(sabReader.hdr, SAB_HDR_CMD_WRITE) !== Atomics.load(sabReader.hdr, SAB_HDR_CMD_READ)
      ) {
        sabReader.drain(core, false);
      }
    }
    return;
  }

  if (msg.type === 'batch') {
    if (sabReader && core && msg.sabBarrier) {
      sabReader.drain(core, true);
    }
    for (let i = 0; i < msg.ops.length; i++) {
      executeOp(msg.ops[i]);
    }
    if (sabReader && core) {
      sabReader.drain(core, false);
    }
    return;
  }

  if (msg.type === 'present') {
    if (sabReader && core) {
      sabReader.drain(core, Boolean(msg.sabBarrier));
    }
    lastVisible = msg.visible;
    lastWorldLoading = msg.worldLoading;
    lastPresentFrameTris = 0;
    if (!core) {
      post({ type: 'frameDone', frameSeq: msg.frameSeq, frameTris: 0 });
      return;
    }
    try {
      await (core.natives.Java_org_lwjgl_webgpu_WebGpuBridge_presentSurface as (lib: unknown) => Promise<boolean>)(
        null,
      );
    } catch (err) {
      post({
        type: 'log',
        level: 'error',
        msg: `[WebGPU-Worker] presentSurface failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      post({ type: 'frameDone', frameSeq: msg.frameSeq, frameTris: lastPresentFrameTris });
    }
    if (sabReader && core) {
      sabReader.drain(core, false);
    }
    return;
  }

  if (msg.type === 'dispose') {
    if (sabReader) {
      Atomics.store(sabReader.hdr, SAB_HDR_CLOSED, 1);
      Atomics.notify(sabReader.hdr, SAB_HDR_PRODUCER_WAITING);
      sabReader = null;
    }
    try {
      session?.device.destroy();
    } catch {}
    session = null;
    core = null;
    self.close();
  }
}

self.addEventListener('message', (ev: Event) => {
  const msg = (ev as MessageEvent<RenderWorkerReq>).data;
  if (!msg || typeof msg !== 'object') return;
  workChain = workChain
    .then(() => handleMessage(msg))
    .catch((err) => {
      post({
        type: 'log',
        level: 'error',
        msg: `[WebGPU-Worker] Worker error: ${err instanceof Error ? err.message : String(err)}`,
      });
    });
});
