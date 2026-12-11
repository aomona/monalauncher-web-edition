import {
  asLongNumber,
  maybeFinishWorldLoading,
  type MineWebCanvasHost,
  type NativeRegistry,
  type WebGpuSession,
} from './contracts';
import { hash64, unpackShaderIr } from './shader';
import { translateIrToWgsl, type WgslTranslationResult } from './wgsl';

type Long = bigint | number;

// packed RenderPass command opcodes (must match WebGpuRenderPass.java)
const OP_SET_PIPELINE = 1;
const OP_SET_UNIFORM_BUF = 2;
const OP_SET_UNIFORM_TEX = 3;
const OP_SET_UNIFORM_NULL = 4;
const OP_SET_VERTEX_BUF = 5;
const OP_SET_INDEX_BUF = 6;
const OP_ENABLE_SCISSOR = 7;
const OP_DISABLE_SCISSOR = 8;
const OP_DRAW = 9;
const OP_DRAW_INDEXED = 10;
const OP_SET_VIEWPORT = 11;
const OP_DRAW_INDIRECT = 12;
const OP_DRAW_INDEXED_INDIRECT = 13;
const OP_PUSH_CONSTANTS = 14;
const PUSH_CONST_BINDING = 30;
const PUSH_CONST_RING_SIZE = 262144;
const PUSH_CONST_SLICE_SIZE = 256;
const MAX_UNIFORM_SLOTS = 32;

// GpuBuffer usage constants (from com.mojang.renderpearl.api.buffers.GpuBuffer)
const USAGE_MAP_READ = 1;
const USAGE_COPY_SRC = 16;
const USAGE_VERTEX = 32;
const USAGE_INDEX = 64;
const USAGE_UNIFORM = 128;
const USAGE_UNIFORM_TEXEL_BUFFER = 256;
const USAGE_INDIRECT_PARAMETERS = 512;

// GpuTexture usage constants (from com.mojang.renderpearl.api.textures.GpuTexture)
const TEX_USAGE_COPY_SRC = 2;
const TEX_USAGE_TEXTURE_BINDING = 4;
const TEX_USAGE_RENDER_ATTACHMENT = 8;
const TEX_USAGE_CUBEMAP_COMPATIBLE = 16;

// UniformType codes matching WebGpuBridge.java
const UNI_COMBINED_IMAGE_SAMPLER = 0;
const UNI_UNIFORM_BUFFER = 1;
const UNI_TEXEL_BUFFER = 2;
const UNI_INPUT_ATTACHMENT = 3;

const TBO_WIDTH = 1024;
const SLAB_SHIFT = 30n;
const SLAB_OFFSET_MASK = 0x3fffffffn;

interface FormatSpec {
  gpu: GPUTextureFormat;
  bytesPerBlock: number;
  srcChannels: number;
  expandRgbToRgba: boolean;
  isDepth: boolean;
  hasStencil: boolean;
  vertex?: GPUVertexFormat;
  unfilterableFloat?: boolean;
}

// Indexed strictly by com.mojang.renderpearl.api.GpuFormat.ordinal() (0..55)
const GPU_FORMAT_TABLE: FormatSpec[] = [
  /*  0 R8_UNORM           */ { gpu: 'r8unorm', bytesPerBlock: 1, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm8' },
  /*  1 R8_SNORM           */ { gpu: 'r8snorm', bytesPerBlock: 1, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm8' },
  /*  2 RG8_UNORM          */ { gpu: 'rg8unorm', bytesPerBlock: 2, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm8x2' },
  /*  3 RG8_SNORM          */ { gpu: 'rg8snorm', bytesPerBlock: 2, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm8x2' },
  /*  4 RGB8_UNORM         */ { gpu: 'rgba8unorm', bytesPerBlock: 4, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'unorm8x4' },
  /*  5 RGB8_SNORM         */ { gpu: 'rgba8snorm', bytesPerBlock: 4, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'snorm8x4' },
  /*  6 RGBA8_UNORM        */ { gpu: 'rgba8unorm', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm8x4' },
  /*  7 RGBA8_SNORM        */ { gpu: 'rgba8snorm', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm8x4' },
  /*  8 R16_UNORM          */ { gpu: 'r16float', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm16' },
  /*  9 R16_SNORM          */ { gpu: 'r16float', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm16' },
  /* 10 RG16_UNORM         */ { gpu: 'rg16float', bytesPerBlock: 4, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm16x2' },
  /* 11 RG16_SNORM         */ { gpu: 'rg16float', bytesPerBlock: 4, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm16x2' },
  /* 12 RGB16_UNORM        */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'unorm16x4' },
  /* 13 RGB16_SNORM        */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'snorm16x4' },
  /* 14 RGBA16_UNORM       */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm16x4' },
  /* 15 RGBA16_SNORM       */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'snorm16x4' },
  /* 16 R8_UINT            */ { gpu: 'r8uint', bytesPerBlock: 1, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint8' },
  /* 17 R8_SINT            */ { gpu: 'r8sint', bytesPerBlock: 1, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint8' },
  /* 18 RG8_UINT           */ { gpu: 'rg8uint', bytesPerBlock: 2, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint8x2' },
  /* 19 RG8_SINT           */ { gpu: 'rg8sint', bytesPerBlock: 2, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint8x2' },
  /* 20 RGB8_UINT          */ { gpu: 'rgba8uint', bytesPerBlock: 4, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'uint8x4' },
  /* 21 RGB8_SINT          */ { gpu: 'rgba8sint', bytesPerBlock: 4, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'sint8x4' },
  /* 22 RGBA8_UINT         */ { gpu: 'rgba8uint', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint8x4' },
  /* 23 RGBA8_SINT         */ { gpu: 'rgba8sint', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint8x4' },
  /* 24 R16_UINT           */ { gpu: 'r16uint', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint16' },
  /* 25 R16_SINT           */ { gpu: 'r16sint', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint16' },
  /* 26 RG16_UINT          */ { gpu: 'rg16uint', bytesPerBlock: 4, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint16x2' },
  /* 27 RG16_SINT          */ { gpu: 'rg16sint', bytesPerBlock: 4, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint16x2' },
  /* 28 RGB16_UINT         */ { gpu: 'rgba16uint', bytesPerBlock: 8, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'uint16x4' },
  /* 29 RGB16_SINT         */ { gpu: 'rgba16sint', bytesPerBlock: 8, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'sint16x4' },
  /* 30 RGBA16_UINT        */ { gpu: 'rgba16uint', bytesPerBlock: 8, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint16x4' },
  /* 31 RGBA16_SINT        */ { gpu: 'rgba16sint', bytesPerBlock: 8, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint16x4' },
  /* 32 R32_UINT           */ { gpu: 'r32uint', bytesPerBlock: 4, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint32' },
  /* 33 R32_SINT           */ { gpu: 'r32sint', bytesPerBlock: 4, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint32' },
  /* 34 RG32_UINT          */ { gpu: 'rg32uint', bytesPerBlock: 8, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint32x2' },
  /* 35 RG32_SINT          */ { gpu: 'rg32sint', bytesPerBlock: 8, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint32x2' },
  /* 36 RGB32_UINT         */ { gpu: 'rgba32uint', bytesPerBlock: 16, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'uint32x3' },
  /* 37 RGB32_SINT         */ { gpu: 'rgba32sint', bytesPerBlock: 16, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'sint32x3' },
  /* 38 RGBA32_UINT        */ { gpu: 'rgba32uint', bytesPerBlock: 16, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'uint32x4' },
  /* 39 RGBA32_SINT        */ { gpu: 'rgba32sint', bytesPerBlock: 16, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'sint32x4' },
  /* 40 R16_FLOAT          */ { gpu: 'r16float', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float16' },
  /* 41 RG16_FLOAT         */ { gpu: 'rg16float', bytesPerBlock: 4, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float16x2' },
  /* 42 RGB16_FLOAT        */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'float16x4' },
  /* 43 RGBA16_FLOAT       */ { gpu: 'rgba16float', bytesPerBlock: 8, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float16x4' },
  /* 44 R32_FLOAT          */ { gpu: 'r32float', bytesPerBlock: 4, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float32', unfilterableFloat: true },
  /* 45 RG32_FLOAT         */ { gpu: 'rg32float', bytesPerBlock: 8, srcChannels: 2, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float32x2', unfilterableFloat: true },
  /* 46 RGB32_FLOAT        */ { gpu: 'rgba32float', bytesPerBlock: 16, srcChannels: 3, expandRgbToRgba: true, isDepth: false, hasStencil: false, vertex: 'float32x3', unfilterableFloat: true },
  /* 47 RGBA32_FLOAT       */ { gpu: 'rgba32float', bytesPerBlock: 16, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float32x4', unfilterableFloat: true },
  /* 48 RGB10A2_UNORM      */ { gpu: 'rgb10a2unorm', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm10-10-10-2' },
  /* 49 RGB10A2_UINT       */ { gpu: 'rgb10a2uint', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'unorm10-10-10-2' },
  /* 50 RG11B10_FLOAT      */ { gpu: 'rg11b10ufloat', bytesPerBlock: 4, srcChannels: 4, expandRgbToRgba: false, isDepth: false, hasStencil: false, vertex: 'float32' },
  /* 51 D32_FLOAT          */ { gpu: 'depth32float', bytesPerBlock: 4, srcChannels: 1, expandRgbToRgba: false, isDepth: true, hasStencil: false },
  /* 52 D32_FLOAT_S8_UINT  */ { gpu: 'depth32float-stencil8', bytesPerBlock: 8, srcChannels: 1, expandRgbToRgba: false, isDepth: true, hasStencil: true },
  /* 53 D24_UNORM_S8_UINT  */ { gpu: 'depth24plus-stencil8', bytesPerBlock: 4, srcChannels: 1, expandRgbToRgba: false, isDepth: true, hasStencil: true },
  /* 54 D16_UNORM          */ { gpu: 'depth16unorm', bytesPerBlock: 2, srcChannels: 1, expandRgbToRgba: false, isDepth: true, hasStencil: false },
  /* 55 S8_UINT            */ { gpu: 'stencil8', bytesPerBlock: 1, srcChannels: 1, expandRgbToRgba: false, isDepth: false, hasStencil: true },
];

const BLEND_FACTORS: GPUBlendFactor[] = [
  'constant',            // 0 CONSTANT_ALPHA
  'constant',            // 1 CONSTANT_COLOR (alpha component handled best-effort)
  'dst-alpha',           // 2 DST_ALPHA
  'dst',                 // 3 DST_COLOR
  'one',                 // 4 ONE
  'one-minus-constant',  // 5 ONE_MINUS_CONSTANT_ALPHA
  'one-minus-constant',  // 6 ONE_MINUS_CONSTANT_COLOR
  'one-minus-dst-alpha', // 7 ONE_MINUS_DST_ALPHA
  'one-minus-dst',       // 8 ONE_MINUS_DST_COLOR
  'one-minus-src-alpha', // 9 ONE_MINUS_SRC_ALPHA
  'one-minus-src',       // 10 ONE_MINUS_SRC_COLOR
  'src-alpha',           // 11 SRC_ALPHA
  'src-alpha-saturated', // 12 SRC_ALPHA_SATURATE
  'src',                 // 13 SRC_COLOR
  'zero',                // 14 ZERO
];

const BLEND_OPS: GPUBlendOperation[] = [
  'add',              // 0 ADD
  'subtract',         // 1 SUBTRACT
  'reverse-subtract', // 2 REVERSE_SUBTRACT
  'min',              // 3 MIN
  'max',              // 4 MAX
];

const COMPARE_FUNCS: GPUCompareFunction[] = [
  'always',        // 0 ALWAYS_PASS
  'less',          // 1 LESS_THAN
  'less-equal',    // 2 LESS_THAN_OR_EQUAL
  'equal',         // 3 EQUAL
  'not-equal',     // 4 NOT_EQUAL
  'greater-equal', // 5 GREATER_THAN_OR_EQUAL
  'greater',       // 6 GREATER_THAN
  'never',         // 7 NEVER_PASS
];

const STENCIL_OPS: GPUStencilOperation[] = [
  'keep',            // 0 KEEP
  'zero',            // 1 ZERO
  'replace',         // 2 REPLACE
  'increment-clamp', // 3 INCREMENT_CLAMP
  'decrement-clamp', // 4 DECREEMENT_CLAMP
  'invert',          // 5 INVERT
  'increment-wrap',  // 6 INCREMENT_WRAP
  'decrement-wrap',  // 7 DECREMENT_WRAP
];

// Matches explicit codes from WebGpuBridge.java (TOPO_LINES = 0 is quad-expanded triangle-list)
const TOPO_DEBUG_LINES = 1;
const TOPO_DEBUG_LINE_STRIP = 2;
const TOPO_POINTS = 3;
const TOPO_TRIANGLE_STRIP = 5;
const TOPO_TRIANGLE_FAN = 6;
const TOPO_QUADS = 7;

interface BufferRec {
  id: number;
  gpuBuffer: GPUBuffer;
  size: number;
  usage: number;
  shadow: Uint8Array | null;
  lazyGpuSync: boolean;
  gpuDirty: boolean;
  revision: number;
  tboTex: GPUTexture | null;
  tboView: GPUTextureView | null;
  tboFormatOrd: number;
  tboRevision: number;
}

interface TextureRec {
  id: number;
  gpuTexture: GPUTexture;
  format: GPUTextureFormat;
  formatOrd: number;
  width: number;
  height: number;
  depthOrLayers: number;
  mipLevels: number;
  usage: number;
  isCubemap: boolean;
  destroyed: boolean;
  liveViews: number;
  attachViews?: Map<number, GPUTextureView>;
}

interface TextureViewRec {
  id: number;
  texId: number;
  gpuView: GPUTextureView;
  format: GPUTextureFormat;
  formatOrd: number;
  width: number;
  height: number;
  baseMip: number;
  mipLevels: number;
  dimension: '2d' | '2d-array' | 'cube';
}

interface SamplerRec {
  id: number;
  gpuSampler: GPUSampler;
  isFiltering: boolean;
}

interface UniformSlotMeta {
  slot: number;
  name: string;
  type: number; // UNI_*
  formatOrd: number;
}

interface ShaderModuleEntry {
  mod: GPUShaderModule;
  res: WgslTranslationResult;
  invalid?: boolean;
}

interface SpecializedPipelineRec {
  bgl: GPUBindGroupLayout;
  pipeline: GPURenderPipeline;
  uboSlots: number[];
  unfiltMask: number;
  nonFiltSamplerMask: number;
  cubeMask: number;
  intTexMask: number;
  uintTexMask: number;
  stripIndexFormat?: GPUIndexFormat;
  invalid?: boolean;
}

interface PipelineRec {
  id: number;
  name: string;
  vertModule: GPUShaderModule;
  fragModule: GPUShaderModule | null;
  vertEntry?: ShaderModuleEntry;
  fragEntry?: ShaderModuleEntry | null;
  vertWgsl: WgslTranslationResult;
  fragWgsl: WgslTranslationResult | null;
  invalid?: boolean;
  uniforms: UniformSlotMeta[];
  vertexBuffers: GPUVertexBufferLayout[];
  depthCompare: GPUCompareFunction;
  depthWrite: boolean;
  depthBiasScale: number;
  depthBiasConst: number;
  stencilEnabled: boolean;
  stencilFront?: GPUStencilFaceState;
  stencilBack?: GPUStencilFaceState;
  stencilReadMask: number;
  stencilWriteMask: number;
  stencilRef: number;
  cullMode: GPUCullMode;
  topology: number;
  colorTargets: (Omit<GPUColorTargetState, 'format'> | null)[];
  specialized: Map<string, SpecializedPipelineRec>;
  bindGroups: Map<string, GPUBindGroup>;
  bindGroupsEpoch: number;
  hasTextureUniforms: boolean;
  hasPushConstants: boolean;
  lastSpecPassSig?: string;
  lastSpec?: SpecializedPipelineRec;
  lastBg?: GPUBindGroup;
  lastBgBgl?: GPUBindGroupLayout;
  lastBgPassSig?: string;
  lastBgEpoch?: number;
  lastBgIds?: Int32Array;
  lastBgExtra?: Int32Array;
}

function getArenaMemorySlice(memAddr: Long, byteLength: number): Uint8Array {
  if (byteLength <= 0) return new Uint8Array(0);
  const slabs = (globalThis as unknown as { __mwSlabs?: Int8Array[] }).__mwSlabs;
  const big = typeof memAddr === 'bigint' ? memAddr : BigInt(memAddr);
  const slabIdx = Number(big >> SLAB_SHIFT) - 1;
  const offset = Number(big & SLAB_OFFSET_MASK);
  const slab = slabs?.[slabIdx];
  if (!slab) {
    throw new Error(`Invalid MemoryArena address in WebGPU bridge: ${big.toString()}`);
  }
  return new Uint8Array(slab.buffer, slab.byteOffset + offset, byteLength);
}

function expandRgbBytes(src: Uint8Array, spec: FormatSpec, width: number, height: number, srcStride: number): { bytes: Uint8Array; bytesPerRow: number } {
  const bpc = spec.bytesPerBlock / 4; // 1 for 8-bit, 2 for 16-bit, 4 for 32-bit
  const srcPixelBytes = 3 * bpc;
  const rowStride = srcStride > 0 ? srcStride * bpc : width * srcPixelBytes;
  const dstRowBytes = width * spec.bytesPerBlock;
  const out = new Uint8Array(dstRowBytes * height);
  for (let y = 0; y < height; y++) {
    const sRow = y * rowStride;
    const dRow = y * dstRowBytes;
    for (let x = 0; x < width; x++) {
      const si = sRow + x * srcPixelBytes;
      const di = dRow + x * spec.bytesPerBlock;
      for (let k = 0; k < srcPixelBytes; k++) {
        out[di + k] = src[si + k];
      }
      if (bpc === 1) {
        out[di + 3] = 255;
      } else if (bpc === 4) {
        // IEEE 754 float 1.0f for RGBA32F, 1 for uint/sint
        out[di + 12] = 0x00;
        out[di + 13] = 0x00;
        out[di + 14] = 0x80;
        out[di + 15] = 0x3f;
      }
    }
  }
  return { bytes: out, bytesPerRow: dstRowBytes };
}

function formatSpecFor(formatOrd: number, device: GPUDevice, forRenderAttachment = false): FormatSpec {
  const spec = GPU_FORMAT_TABLE[formatOrd] ?? GPU_FORMAT_TABLE[6];
  if (spec.gpu === 'depth32float-stencil8' && !device.features.has('depth32float-stencil8')) {
    return { ...spec, gpu: 'depth24plus-stencil8' };
  }
  // OIT depth-bounds passes blend into 32-bit float attachments; fall back to 16-bit float if adapter lacks float32-blendable.
  if (forRenderAttachment && !device.features.has('float32-blendable')) {
    if (spec.gpu === 'rgba32float') return GPU_FORMAT_TABLE[43];
    if (spec.gpu === 'rg32float') return GPU_FORMAT_TABLE[41];
    if (spec.gpu === 'r32float') return GPU_FORMAT_TABLE[40];
  }
  return spec;
}

function tboGpuFormat(formatOrd: number): GPUTextureFormat {
  const spec = GPU_FORMAT_TABLE[formatOrd];
  if (!spec) return 'rgba8unorm';
  if (spec.gpu === 'rgba32sint' || spec.gpu === 'r32sint' || spec.gpu === 'rg32sint' ||
      spec.gpu === 'rgba16sint' || spec.gpu === 'r16sint' || spec.gpu === 'rg16sint' ||
      spec.gpu === 'rgba8sint' || spec.gpu === 'r8sint' || spec.gpu === 'rg8sint') {
    return spec.gpu;
  }
  if (spec.gpu === 'rgba32uint' || spec.gpu === 'r32uint' || spec.gpu === 'rg32uint' ||
      spec.gpu === 'rgba16uint' || spec.gpu === 'r16uint' || spec.gpu === 'rg16uint' ||
      spec.gpu === 'rgba8uint' || spec.gpu === 'r8uint' || spec.gpu === 'rg8uint') {
    return spec.gpu;
  }
  return spec.gpu;
}

export interface WebGpuInitOptions {
  /** When false (default in 'auto' mode), skip CPU software fallback adapters so hardware WebGL2 can take over. */
  allowFallbackAdapter?: boolean;
  /** Optional callback invoked if the canvas was already bound to 'webgpu' before failing. */
  onCanvasTouched?: () => void;
}

export function isSoftwareFallbackAdapter(adapter: GPUAdapter, info?: GPUAdapterInfo): boolean {
  if (adapter.isFallbackAdapter === true || info?.isFallbackAdapter === true) {
    return true;
  }
  const desc = `${info?.vendor ?? ''} ${info?.architecture ?? ''} ${info?.device ?? ''} ${info?.description ?? ''}`.toLowerCase();
  return /\b(?:swiftshader|llvmpipe|lavapipe|softpipe|microsoft basic render)\b/.test(desc);
}

/**
 * Request a WebGPU adapter robustly across platforms.
 * Linux Chromium (Mesa/Vulkan/hybrid GPUs) can return null for { powerPreference: 'high-performance' }
 * while succeeding with default requestAdapter() options.
 */
export async function requestBestWebGpuAdapter(options?: {
  allowFallbackAdapter?: boolean;
}): Promise<{ adapter: GPUAdapter; info?: GPUAdapterInfo } | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return null;
  }
  let adapter: GPUAdapter | null = null;
  try {
    adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    adapter = null;
  }
  if (!adapter) {
    try {
      adapter = await navigator.gpu.requestAdapter();
    } catch {
      adapter = null;
    }
  }
  if (!adapter) return null;

  const info =
    adapter.info ??
    (typeof adapter.requestAdapterInfo === 'function'
      ? await adapter.requestAdapterInfo().catch(() => undefined)
      : undefined);

  if (options?.allowFallbackAdapter === false && isSoftwareFallbackAdapter(adapter, info)) {
    console.warn(
      'WebGPU adapter is a software fallback (e.g. SwiftShader/llvmpipe); falling back to WebGL2 in Auto mode:',
      info?.description || info?.device || info?.architecture || 'fallback',
    );
    return null;
  }

  return { adapter, info };
}

/**
 * Request a GPUDevice with progressive degradation when Linux Vulkan/Mesa drivers
 * reject optional features or elevated limits.
 */
export async function requestWebGpuDeviceSafe(adapter: GPUAdapter): Promise<GPUDevice | null> {
  const optionalFeatures: string[] = [];
  for (const feat of ['float32-filterable', 'float32-blendable', 'depth32float-stencil8', 'indirect-first-instance', 'timestamp-query']) {
    if (adapter.features.has(feat)) optionalFeatures.push(feat);
  }

  const requiredLimits: Record<string, number> = {};
  if (adapter.limits.maxTextureDimension2D >= 8192) {
    requiredLimits.maxTextureDimension2D = Math.min(16384, adapter.limits.maxTextureDimension2D);
  }
  if (adapter.limits.maxBufferSize >= 256 * 1024 * 1024) {
    requiredLimits.maxBufferSize = Math.min(512 * 1024 * 1024, adapter.limits.maxBufferSize);
  }
  if (
    typeof adapter.limits.maxInterStageShaderVariables === 'number' &&
    adapter.limits.maxInterStageShaderVariables > 16
  ) {
    requiredLimits.maxInterStageShaderVariables = Math.min(32, adapter.limits.maxInterStageShaderVariables);
  }

  const attempts: Array<{ requiredFeatures?: string[]; requiredLimits?: Record<string, number> } | undefined> = [];
  if (optionalFeatures.length || Object.keys(requiredLimits).length) {
    attempts.push({
      requiredFeatures: optionalFeatures.length ? optionalFeatures : undefined,
      requiredLimits: Object.keys(requiredLimits).length ? requiredLimits : undefined,
    });
  }
  if (optionalFeatures.length && Object.keys(requiredLimits).length) {
    attempts.push({ requiredLimits });
  }
  attempts.push(undefined);

  for (const desc of attempts) {
    try {
      const device = await adapter.requestDevice(desc);
      if (device) return device;
    } catch (err) {
      console.warn('WebGPU requestDevice attempt failed, retrying with reduced requirements:', err);
    }
  }
  return null;
}

/**
 * Acquire a WebGPU adapter, device, and configured canvas context upfront before JVM startup.
 * Acquires adapter & device BEFORE calling canvas.getContext('webgpu') so failed GPU init never
 * locks the canvas away from WebGL2 fallback.
 * Returns null if WebGPU is unavailable on this browser/GPU, allowing fallback to WebGL2.
 */
export async function initWebGpuSession(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  options?: WebGpuInitOptions,
): Promise<WebGpuSession | null> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    return null;
  }
  let device: GPUDevice | null = null;
  try {
    const found = await requestBestWebGpuAdapter({
      allowFallbackAdapter: options?.allowFallbackAdapter,
    });
    if (!found) return null;
    const { adapter, info } = found;

    device = await requestWebGpuDeviceSafe(adapter);
    if (!device) return null;

    const format = navigator.gpu.getPreferredCanvasFormat();
    options?.onCanvasTouched?.();
    const context = canvas.getContext('webgpu') as unknown as GPUCanvasContext | null;
    if (!context) {
      device.destroy();
      return null;
    }

    // Only request RENDER_ATTACHMENT (guaranteed by WebGPU spec on all swapchains).
    // Linux Chromium Vulkan (X11/Wayland) can reject COPY_DST on swapchain surfaces,
    // and blitSurfaceFromTexture exclusively renders to the swapchain via a RenderPass.
    context.configure({
      device,
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
      alphaMode: 'opaque',
    });

    const g = globalThis as unknown as {
      __mwWebGpuErrors?: number;
      __mwWebGpuErrorLogs?: string[];
      __mwOnWebGpuError?: (msg: string) => void;
    };
    g.__mwWebGpuErrors = 0;
    g.__mwWebGpuErrorLogs = [];
    const loggedUniqueErrors = new Set<string>();
    device.onuncapturederror = (ev) => {
      g.__mwWebGpuErrors = (g.__mwWebGpuErrors || 0) + 1;
      const msg = ev.error?.message || String(ev.error);
      if ((g.__mwWebGpuErrorLogs?.length ?? 0) < 30) {
        g.__mwWebGpuErrorLogs!.push(msg);
      }
      if (!loggedUniqueErrors.has(msg) && loggedUniqueErrors.size < 25) {
        loggedUniqueErrors.add(msg);
        g.__mwOnWebGpuError?.(msg);
      }
      console.error('[MineWeb WebGPU uncaptured error]', msg);
    };
    device.lost?.then((lostInfo) => {
      if (lostInfo?.reason === 'destroyed') return;
      const msg = `WebGPU device lost (${lostInfo?.reason ?? 'unknown'}): ${lostInfo?.message ?? ''}`;
      g.__mwWebGpuErrors = (g.__mwWebGpuErrors || 0) + 1;
      if ((g.__mwWebGpuErrorLogs?.length ?? 0) < 30) {
        g.__mwWebGpuErrorLogs!.push(msg);
      }
      g.__mwOnWebGpuError?.(msg);
      console.error('[MineWeb WebGPU device lost]', msg);
    }).catch(() => {});

    const adapterName = info?.device || info?.description || info?.architecture || 'WebGPU Adapter';
    const vendorName = info?.vendor || 'WebGPU';
    const driverInfo = [info?.architecture, info?.description].filter(Boolean).join(' ') || format;

    return {
      adapter,
      device,
      context,
      format,
      adapterName,
      vendorName,
      driverInfo,
    };
  } catch (err) {
    try {
      device?.destroy();
    } catch {}
    console.warn('WebGPU session initialization failed; will fall back to WebGL2:', err);
    return null;
  }
}

export interface WebGpuCoreOptions {
  onReadbackData?: (callbackId: number, dstBufId: number, dstOffset: number, data: Uint8Array) => void;
  onQueryPoolData?: (poolId: number, values: BigInt64Array, valid: Uint8Array) => void;
  isWorldLoading?: () => boolean;
  isVisible?: () => boolean;
  onPresentComplete?: (frameTris: number) => void;
}

export interface WebGpuCoreHandle {
  natives: NativeRegistry;
  setForcedNextId: (id: number | null) => void;
  flushSubmit: () => void;
}

/**
 * Create CheerpJ 5.0 natives backing `org.lwjgl.webgpu.WebGpuBridge`.
 */
export function createWebGpuNatives(host: MineWebCanvasHost): NativeRegistry {
  return createWebGpuCore(host).natives;
}

export function createWebGpuCore(
  host: MineWebCanvasHost,
  options?: WebGpuCoreOptions,
): WebGpuCoreHandle {
  let cachedSession: WebGpuSession | null = null;
  const session = (): WebGpuSession => {
    if (!cachedSession) {
      cachedSession = host.getWebGpu?.() ?? null;
    }
    if (!cachedSession) {
      throw new Error('WebGPU session is not active.');
    }
    return cachedSession;
  };
  const dev = (): GPUDevice => session().device;

  let nextId = 1;
  let forcedNextId: number | null = null;
  const allocId = (): number => {
    if (forcedNextId !== null) {
      const id = forcedNextId;
      forcedNextId = null;
      if (id >= nextId) nextId = id + 1;
      return id;
    }
    return nextId++;
  };
  const buffers = new Map<number, BufferRec>();
  const textures = new Map<number, TextureRec>();
  const textureViews = new Map<number, TextureViewRec>();
  const samplers = new Map<number, SamplerRec>();
  const pipelines = new Map<number, PipelineRec>();
  const shaderModules = new Map<string, ShaderModuleEntry>();

  interface QueryPoolRec {
    id: number;
    size: number;
    querySet: GPUQuerySet | null;
    resolveBuf: GPUBuffer | null;
    readbackBuf: GPUBuffer | null;
    values: BigInt64Array;
    valid: Uint8Array;
    dirtyStart: number;
    dirtyEnd: number;
    mappingInFlight: boolean;
  }
  const queryPools = new Map<number, QueryPoolRec>();
  let pushConstBuf: GPUBuffer | null = null;
  let pushConstCursor = 0;
  let pushConstDirtyEnd = 0;
  let currentPushConstOffset = 0;
  const pushConstStaging = new Uint8Array(PUSH_CONST_RING_SIZE);
  const pushConstStagingU32 = new Uint32Array(pushConstStaging.buffer);
  let tboScratch = new Uint8Array(64 * 1024);

  let pendingDestroyBuffers: GPUBuffer[] = [];
  let pendingDestroyTextures: GPUTexture[] = [];
  const pendingReadbackJobs: Array<() => Promise<void>> = [];
  const completedCallbackIds: number[] = [];

  let activeEncoder: GPUCommandEncoder | null = null;
  let activePass: GPURenderPassEncoder | null = null;
  let rafSupported = false;
  if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
    try {
      const probe = requestAnimationFrame(() => {});
      cancelAnimationFrame(probe);
      rafSupported = true;
    } catch {
      rafSupported = false;
    }
  }
  let activePassColorFormats: (GPUTextureFormat | null)[] = [];
  let activePassDepthFormat: GPUTextureFormat | null = null;
  let activePassFormatSig = '';
  let resourceDestroyEpoch = 0;
  let dynamicOffsetScratch = new Uint32Array(16);
  const blitBgCache = new WeakMap<GPUTextureView, GPUBindGroup>();
  let activePassWidth = 1;
  let activePassHeight = 1;
  let activePassArea = { x: 0, y: 0, w: 1, h: 1 };
  const activeUsedBufferRanges = new Map<number, [number, number]>();
  const activeUsedTextures = new Set<number>();

  const markBufferUsed = (bufId: number, start: number, end: number): void => {
    const s = Math.max(0, start);
    const e = Math.max(s, end);
    const prev = activeUsedBufferRanges.get(bufId);
    if (!prev) {
      activeUsedBufferRanges.set(bufId, [s, e]);
    } else {
      if (s < prev[0]) prev[0] = s;
      if (e > prev[1]) prev[1] = e;
    }
  };

  const getAttachView = (tex: TextureRec, mip: number, allAspect: boolean): GPUTextureView => {
    const key = (mip << 1) | (allAspect ? 1 : 0);
    let cache = tex.attachViews;
    if (!cache) {
      cache = new Map();
      tex.attachViews = cache;
    }
    let view = cache.get(key);
    if (!view) {
      view = tex.gpuTexture.createView(
        allAspect
          ? {
              dimension: '2d',
              aspect: 'all',
              baseMipLevel: mip,
              mipLevelCount: 1,
              baseArrayLayer: 0,
              arrayLayerCount: 1,
            }
          : {
              format: tex.format,
              dimension: '2d',
              baseMipLevel: mip,
              mipLevelCount: 1,
              baseArrayLayer: 0,
              arrayLayerCount: 1,
            },
      );
      cache.set(key, view);
    }
    return view;
  };

  const syncLazyGpuBuffer = (rec: BufferRec): void => {
    if (!rec.gpuDirty || !rec.shadow) return;
    dev().queue.writeBuffer(rec.gpuBuffer, 0, rec.shadow, 0, Math.min(rec.size, rec.shadow.byteLength) & ~3);
    rec.gpuDirty = false;
  };

  // RenderPass cached state (flat typed arrays eliminate per-bind object allocations)
  let currentPipeline: PipelineRec | null = null;
  const boundBufId = new Int32Array(MAX_UNIFORM_SLOTS);
  const boundBufOff = new Float64Array(MAX_UNIFORM_SLOTS);
  const boundBufSize = new Float64Array(MAX_UNIFORM_SLOTS);
  const boundTexViewId = new Int32Array(MAX_UNIFORM_SLOTS);
  const boundTexSampId = new Int32Array(MAX_UNIFORM_SLOTS);
  let currentIndexBufId = 0;
  let currentIndexFormat: GPUIndexFormat = 'uint32';

  // Auto-index buffers for non-indexed QUADS & TRIANGLE_FAN draws
  let quadIndexBuf: GPUBuffer | null = null;
  let quadIndexVertexCap = 0;
  let fanIndexBuf: GPUBuffer | null = null;
  let fanIndexVertexCap = 0;

  // Default fallback resources for unbound uniform slots
  let dummyUniformBuf: GPUBuffer | null = null;
  let dummyTextureView: GPUTextureView | null = null;
  let dummyCubeView: GPUTextureView | null = null;
  let dummySintView: GPUTextureView | null = null;
  let dummyUintView: GPUTextureView | null = null;
  let dummySampler: GPUSampler | null = null;
  let blitSampler: GPUSampler | null = null;
  let blitPipeline: { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline } | null = null;
  let clearRectShaderMod: GPUShaderModule | null = null;
  let clearRectBgl: GPUBindGroupLayout | null = null;
  let clearRectPipelineLayout: GPUPipelineLayout | null = null;
  const clearRectPipelines = new Map<string, GPURenderPipeline>();
  const clearRectParamCache = new Map<string, { buf: GPUBuffer; bg: GPUBindGroup }>();

  // Reusable 4-byte aligned upload scratch
  let writeScratch = new Uint8Array(64 * 1024);

  // Stats
  let drawCalls = 0;
  let triangles = 0;
  let frameCount = 0;
  let lastFpsAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  let lastStatsEmitAt = 0;
  let lastPresentAt = lastFpsAt;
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
      : new Promise<void>((resolve) => setTimeout(resolve, 0));
  let lastPresentTris = 0;
  let lastSubmitAt = lastFpsAt;
  let currentFps = 0;
  let markedRenderThread = false;
  let hasFloat32Filterable: boolean | null = null;

  const errorMessages: string[] = [];
  (globalThis as unknown as { __mwOnWebGpuError?: (msg: string) => void }).__mwOnWebGpuError = (msg: string) => {
    host.onLog?.('error', `[WebGPU] ${msg}`);
  };

  function ensureEncoder(): GPUCommandEncoder {
    if (!activeEncoder) {
      activeEncoder = dev().createCommandEncoder({ label: 'MineWeb Frame' });
    }
    return activeEncoder;
  }

  function flushSubmit(): void {
    if (activePass) {
      activePass.end();
      activePass = null;
    }
    if (activeEncoder) {
      for (const qp of queryPools.values()) {
        if (qp.querySet && qp.resolveBuf && qp.readbackBuf && qp.dirtyEnd > qp.dirtyStart && !qp.mappingInFlight) {
          const first = qp.dirtyStart;
          const count = qp.dirtyEnd - qp.dirtyStart;
          activeEncoder.resolveQuerySet(qp.querySet, first, count, qp.resolveBuf, first * 8);
          activeEncoder.copyBufferToBuffer(qp.resolveBuf, first * 8, qp.readbackBuf, first * 8, count * 8);
          qp.dirtyStart = qp.size;
          qp.dirtyEnd = 0;
          qp.mappingInFlight = true;
          const capturedPool = qp;
          pendingReadbackJobs.push(async () => {
            try {
              if (!capturedPool.readbackBuf) return;
              await capturedPool.readbackBuf.mapAsync(GPUMapMode.READ);
              const mapped = new BigInt64Array(capturedPool.readbackBuf.getMappedRange());
              capturedPool.values.set(mapped);
              capturedPool.valid.fill(1, first, first + count);
              capturedPool.readbackBuf.unmap();
              options?.onQueryPoolData?.(
                capturedPool.id,
                new BigInt64Array(capturedPool.values),
                new Uint8Array(capturedPool.valid),
              );
            } catch {
              // Pool may have been destroyed before mapAsync completed.
            } finally {
              capturedPool.mappingInFlight = false;
            }
          });
        }
      }
      if (pushConstDirtyEnd > 0) {
        dev().queue.writeBuffer(ensurePushConstBuf(), 0, pushConstStaging, 0, pushConstDirtyEnd);
        pushConstDirtyEnd = 0;
      }
      const cmdBuf = activeEncoder.finish();
      activeEncoder = null;
      dev().queue.submit([cmdBuf]);
    }
    pushConstCursor = 0;
    pushConstDirtyEnd = 0;
    activeUsedBufferRanges.clear();
    activeUsedTextures.clear();
    if (pendingReadbackJobs.length > 0) {
      const jobs = pendingReadbackJobs.splice(0, pendingReadbackJobs.length);
      for (const job of jobs) void job();
    }
    if (pendingDestroyBuffers.length > 0 || pendingDestroyTextures.length > 0) {
      const bufs = pendingDestroyBuffers;
      const texs = pendingDestroyTextures;
      pendingDestroyBuffers = [];
      pendingDestroyTextures = [];
      void dev().queue.onSubmittedWorkDone().then(() => {
        for (const b of bufs) b.destroy();
        for (const t of texs) t.destroy();
      });
    }
    lastSubmitAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  function ensureQuadIndexBuffer(vertexCount: number): GPUBuffer {
    if (quadIndexBuf && quadIndexVertexCap >= vertexCount) return quadIndexBuf;
    const newCap = Math.max(4096, Math.ceil(vertexCount / 1024) * 1024);
    const quadCount = Math.floor(newCap / 4);
    const indices = new Uint32Array(quadCount * 6);
    for (let q = 0; q < quadCount; q++) {
      const v = q * 4;
      const i = q * 6;
      indices[i] = v;
      indices[i + 1] = v + 1;
      indices[i + 2] = v + 2;
      indices[i + 3] = v;
      indices[i + 4] = v + 2;
      indices[i + 5] = v + 3;
    }
    if (quadIndexBuf) pendingDestroyBuffers.push(quadIndexBuf);
    quadIndexBuf = dev().createBuffer({
      label: 'MineWeb AutoQuadIndices',
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    new Uint32Array(quadIndexBuf.getMappedRange()).set(indices);
    quadIndexBuf.unmap();
    quadIndexVertexCap = quadCount * 4;
    return quadIndexBuf;
  }

  function ensureFanIndexBuffer(vertexCount: number): GPUBuffer {
    if (fanIndexBuf && fanIndexVertexCap >= vertexCount) return fanIndexBuf;
    const newCap = Math.max(1024, Math.ceil(vertexCount / 256) * 256);
    const triCount = Math.max(1, newCap - 2);
    const indices = new Uint32Array(triCount * 3);
    for (let t = 0; t < triCount; t++) {
      const i = t * 3;
      indices[i] = 0;
      indices[i + 1] = t + 1;
      indices[i + 2] = t + 2;
    }
    if (fanIndexBuf) pendingDestroyBuffers.push(fanIndexBuf);
    fanIndexBuf = dev().createBuffer({
      label: 'MineWeb AutoFanIndices',
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
      mappedAtCreation: true,
    });
    new Uint32Array(fanIndexBuf.getMappedRange()).set(indices);
    fanIndexBuf.unmap();
    fanIndexVertexCap = newCap;
    return fanIndexBuf;
  }

  function ensureDummyResources(): {
    buf: GPUBuffer;
    view: GPUTextureView;
    cubeView: () => GPUTextureView;
    sintView: () => GPUTextureView;
    uintView: () => GPUTextureView;
    sampler: GPUSampler;
  } {
    const d = dev();
    if (!dummyUniformBuf) {
      dummyUniformBuf = d.createBuffer({
        label: 'MineWeb DummyUBO',
        size: 65536,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    if (!dummyTextureView) {
      const t = d.createTexture({
        label: 'MineWeb DummyTex',
        size: [1, 1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      d.queue.writeTexture({ texture: t }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1, 1]);
      dummyTextureView = t.createView();
    }
    if (!dummySampler) {
      dummySampler = d.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
    }
    return {
      buf: dummyUniformBuf,
      view: dummyTextureView,
      cubeView: () => {
        if (!dummyCubeView) {
          const t = d.createTexture({
            label: 'MineWeb DummyCubeTex',
            size: [1, 1, 6],
            format: 'rgba8unorm',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          dummyCubeView = t.createView({ dimension: 'cube', arrayLayerCount: 6 });
        }
        return dummyCubeView;
      },
      sintView: () => {
        if (!dummySintView) {
          const t = d.createTexture({
            label: 'MineWeb DummySintTex',
            size: [1, 1, 1],
            format: 'rgba8sint',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          dummySintView = t.createView();
        }
        return dummySintView;
      },
      uintView: () => {
        if (!dummyUintView) {
          const t = d.createTexture({
            label: 'MineWeb DummyUintTex',
            size: [1, 1, 1],
            format: 'rgba8uint',
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          });
          dummyUintView = t.createView();
        }
        return dummyUintView;
      },
      sampler: dummySampler,
    };
  }

  function ensurePushConstBuf(): GPUBuffer {
    if (!pushConstBuf) {
      pushConstBuf = dev().createBuffer({
        label: 'MineWeb PushConstRing',
        size: PUSH_CONST_RING_SIZE,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    }
    return pushConstBuf;
  }

  function ensureBlitPipeline(): { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline; sampler: GPUSampler } {
    const s = session();
    if (!blitSampler) {
      blitSampler = s.device.createSampler({
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
    }
    if (!blitPipeline) {
      const code = `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var srcSamp: sampler;
struct _BlitVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};
@vertex fn vsMain(@builtin(vertex_index) vid: u32) -> _BlitVsOut {
  var out: _BlitVsOut;
  let x = f32((vid << 1u) & 2u);
  let y = f32(vid & 2u);
  out.pos = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(x, 1.0 - y);
  return out;
}
@fragment fn fsMain(in: _BlitVsOut) -> @location(0) vec4<f32> {
  return textureSample(srcTex, srcSamp, in.uv);
}`;
      const mod = s.device.createShaderModule({ label: 'MineWeb SurfaceBlit', code });
      const bgl = s.device.createBindGroupLayout({
        label: 'MineWeb BlitBGL',
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      const pipeline = s.device.createRenderPipeline({
        label: 'MineWeb SurfaceBlitPipeline',
        layout: s.device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
        vertex: { module: mod, entryPoint: 'vsMain' },
        primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
        fragment: { module: mod, entryPoint: 'fsMain', targets: [{ format: s.format }] },
      });
      blitPipeline = { layout: bgl, pipeline };
    }
    return { ...blitPipeline, sampler: blitSampler };
  }

  function ensureClearRectLayout(): { mod: GPUShaderModule; bgl: GPUBindGroupLayout; layout: GPUPipelineLayout } {
    const d = dev();
    if (!clearRectShaderMod) {
      const code = `
struct _ClearParams {
  color: vec4<f32>,
  depth: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
};
@group(0) @binding(0) var<uniform> _cp: _ClearParams;
@vertex fn vsMain(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u);
  let y = f32(vid & 2u);
  return vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, _cp.depth, 1.0);
}
@fragment fn fsMain() -> @location(0) vec4<f32> {
  return _cp.color;
}`;
      clearRectShaderMod = d.createShaderModule({ label: 'MineWeb ClearRect', code });
    }
    if (!clearRectBgl) {
      clearRectBgl = d.createBindGroupLayout({
        label: 'MineWeb ClearRectBGL',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
    }
    if (!clearRectPipelineLayout) {
      clearRectPipelineLayout = d.createPipelineLayout({
        label: 'MineWeb ClearRectPL',
        bindGroupLayouts: [clearRectBgl],
      });
    }
    return { mod: clearRectShaderMod, bgl: clearRectBgl, layout: clearRectPipelineLayout };
  }

  function ensureClearRectPipeline(
    colorFormat: GPUTextureFormat | null,
    depthFormat: GPUTextureFormat | null,
    hasStencil: boolean,
    writeColor = true,
    writeDepth = true,
    writeStencil = hasStencil,
  ): GPURenderPipeline {
    const key = `${colorFormat ?? 'none'}|${depthFormat ?? 'none'}|${hasStencil ? 1 : 0}|${writeColor ? 1 : 0}${writeDepth ? 1 : 0}${writeStencil ? 1 : 0}`;
    const existing = clearRectPipelines.get(key);
    if (existing) return existing;

    const { mod, layout } = ensureClearRectLayout();
    const desc: GPURenderPipelineDescriptor = {
      label: `MineWeb ClearRectPipeline [${key}]`,
      layout,
      vertex: { module: mod, entryPoint: 'vsMain' },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      ...(colorFormat
        ? {
            fragment: {
              module: mod,
              entryPoint: 'fsMain',
              targets: [{ format: colorFormat, writeMask: writeColor ? GPUColorWrite.ALL : 0 }],
            },
          }
        : {}),
      ...(depthFormat
        ? {
            depthStencil: {
              format: depthFormat,
              depthWriteEnabled: writeDepth,
              depthCompare: 'always',
              ...(hasStencil
                ? {
                    stencilFront: { compare: 'always', passOp: writeStencil ? 'replace' : 'keep' },
                    stencilBack: { compare: 'always', passOp: writeStencil ? 'replace' : 'keep' },
                    stencilWriteMask: writeStencil ? 0xff : 0,
                  }
                : {}),
            },
          }
        : {}),
    };
    const pipe = dev().createRenderPipeline(desc);
    clearRectPipelines.set(key, pipe);
    return pipe;
  }

  function getOrCreateClearRectBindGroup(
    r: number,
    g: number,
    b: number,
    a: number,
    clampedDepth: number,
  ): GPUBindGroup {
    const fr = Math.fround(r);
    const fg = Math.fround(g);
    const fb = Math.fround(b);
    const fa = Math.fround(a);
    const fd = Math.fround(clampedDepth);
    const key = `${fr},${fg},${fb},${fa},${fd}`;
    const existing = clearRectParamCache.get(key);
    if (existing) return existing.bg;

    if (clearRectParamCache.size >= 64) {
      for (const entry of clearRectParamCache.values()) {
        pendingDestroyBuffers.push(entry.buf);
      }
      clearRectParamCache.clear();
    }

    const d = dev();
    const { bgl } = ensureClearRectLayout();
    const buf = d.createBuffer({
      label: 'MineWeb ClearRectParams',
      size: 32,
      usage: GPUBufferUsage.UNIFORM,
      mappedAtCreation: true,
    });
    new Float32Array(buf.getMappedRange()).set([fr, fg, fb, fa, fd, 0, 0, 0]);
    buf.unmap();
    const bg = d.createBindGroup({
      label: 'MineWeb ClearRectBG',
      layout: bgl,
      entries: [{ binding: 0, resource: { buffer: buf } }],
    });
    clearRectParamCache.set(key, { buf, bg });
    return bg;
  }

  function writeBufferTyped(bufId: number, dstOffset: number, src: Uint8Array): void {
    const rec = buffers.get(bufId);
    if (!rec) return;
    if (activeEncoder && !activePass) {
      const used = activeUsedBufferRanges.get(bufId);
      if (used && dstOffset < used[1] && dstOffset + src.byteLength > used[0]) {
        flushSubmit();
      }
    }
    if (rec.shadow && dstOffset + src.byteLength <= rec.shadow.byteLength) {
      rec.shadow.set(src, dstOffset);
    }
    rec.revision++;

    // Pure staging buffers backed by a CPU shadow are consumed directly via queue.writeTexture
    // in copyBufferToTexture; defer GPU buffer upload until a GPU-side copy actually needs it.
    if (rec.lazyGpuSync && rec.shadow) {
      rec.gpuDirty = true;
      return;
    }

    const alignedOffset = dstOffset & ~3;
    if (alignedOffset < 0 || alignedOffset >= rec.size) return;
    const prefix = dstOffset - alignedOffset;
    const maxBytes = rec.size - alignedOffset;
    const clampedSrcLen = Math.min(src.byteLength, Math.max(0, maxBytes - prefix));
    if (clampedSrcLen <= 0) return;
    const totalLen = prefix + clampedSrcLen;
    const alignedLen = Math.min((totalLen + 3) & ~3, maxBytes & ~3);
    if (alignedLen <= 0) return;
    if (prefix === 0 && alignedLen === src.byteLength) {
      dev().queue.writeBuffer(rec.gpuBuffer, dstOffset, src);
      return;
    }
    if (writeScratch.byteLength < alignedLen) {
      writeScratch = new Uint8Array(Math.max(alignedLen, writeScratch.byteLength * 2));
    }
    writeScratch.fill(0, 0, alignedLen);
    if (rec.shadow) {
      for (let i = 0; i < prefix; i++) writeScratch[i] = rec.shadow[alignedOffset + i];
      for (let i = totalLen; i < alignedLen && alignedOffset + i < rec.shadow.byteLength; i++) {
        writeScratch[i] = rec.shadow[alignedOffset + i];
      }
    }
    writeScratch.set(clampedSrcLen === src.byteLength ? src : src.subarray(0, clampedSrcLen), prefix);
    dev().queue.writeBuffer(rec.gpuBuffer, alignedOffset, writeScratch, 0, alignedLen);
  }

  function ensureTboView(rec: BufferRec, formatOrd: number): GPUTextureView {
    const fmt = tboGpuFormat(formatOrd);
    const spec = GPU_FORMAT_TABLE[formatOrd] ?? GPU_FORMAT_TABLE[6];
    const texels = Math.max(1, Math.floor(rec.size / Math.max(1, spec.bytesPerBlock)));
    const width = TBO_WIDTH;
    const height = Math.max(1, Math.ceil(texels / TBO_WIDTH));
    if (!rec.tboTex || rec.tboFormatOrd !== formatOrd || rec.tboTex.height < height) {
      if (rec.tboTex) pendingDestroyTextures.push(rec.tboTex);
      rec.tboTex = dev().createTexture({
        label: `MineWeb TBO #${rec.id}`,
        size: [width, height, 1],
        format: fmt,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      rec.tboView = rec.tboTex.createView();
      rec.tboFormatOrd = formatOrd;
      rec.tboRevision = -1;
    }
    if (rec.tboRevision !== rec.revision && rec.shadow) {
      const needed = width * height * spec.bytesPerBlock;
      let uploadBytes: Uint8Array = rec.shadow;
      let uploadLen = needed;
      if (uploadBytes.byteLength < needed) {
        if (tboScratch.byteLength < needed) {
          tboScratch = new Uint8Array(Math.max(needed, tboScratch.byteLength * 2));
        }
        tboScratch.fill(0, uploadBytes.byteLength, needed);
        tboScratch.set(uploadBytes);
        uploadBytes = tboScratch;
      } else {
        uploadLen = uploadBytes.byteLength;
      }
      dev().queue.writeTexture(
        { texture: rec.tboTex },
        uploadBytes.subarray(0, Math.min(uploadLen, needed)),
        { bytesPerRow: width * spec.bytesPerBlock, rowsPerImage: height },
        [width, height, 1],
      );
      rec.tboRevision = rec.revision;
    }
    return rec.tboView!;
  }

  function getOrCreateSpecializedPipeline(pipe: PipelineRec): SpecializedPipelineRec {
    const d = dev();
    if (hasFloat32Filterable === null) {
      hasFloat32Filterable = d.features.has('float32-filterable');
    }
    const isStripTopo = pipe.topology === TOPO_TRIANGLE_STRIP || pipe.topology === TOPO_DEBUG_LINE_STRIP;
    const stripFmt: GPUIndexFormat | undefined = isStripTopo ? (currentIndexBufId > 0 ? currentIndexFormat : 'uint32') : undefined;
    if (!pipe.hasTextureUniforms && !isStripTopo && pipe.lastSpecPassSig === activePassFormatSig && pipe.lastSpec) {
      return pipe.lastSpec;
    }
    let unfiltMask = 0;
    if (pipe.hasTextureUniforms) {
      for (const u of pipe.uniforms) {
        if (u.type === UNI_COMBINED_IMAGE_SAMPLER) {
          const vid = u.slot < MAX_UNIFORM_SLOTS ? boundTexViewId[u.slot] : 0;
          const viewRec = vid ? textureViews.get(vid) : undefined;
          const spec = viewRec ? GPU_FORMAT_TABLE[viewRec.formatOrd] : undefined;
          if (spec && (spec.isDepth || (!hasFloat32Filterable && spec.unfilterableFloat))) {
            unfiltMask |= 1 << u.slot;
          }
        }
      }
    }
    if (unfiltMask === 0 && !isStripTopo && pipe.lastSpecPassSig === activePassFormatSig && pipe.lastSpec) {
      return pipe.lastSpec;
    }
    const key = stripFmt ? `${activePassFormatSig}|${unfiltMask}|${stripFmt}` : `${activePassFormatSig}|${unfiltMask}`;
    const existing = pipe.specialized.get(key);
    if (existing) {
      if (unfiltMask === 0 && !isStripTopo) {
        pipe.lastSpecPassSig = activePassFormatSig;
        pipe.lastSpec = existing;
      }
      return existing;
    }

    const entries: GPUBindGroupLayoutEntry[] = [];
    const uboSlots: number[] = [];
    let nonFiltSamplerMask = unfiltMask;
    let cubeMask = 0;
    let intTexMask = 0;
    let uintTexMask = 0;

    for (const u of pipe.uniforms) {
      if (u.type === UNI_UNIFORM_BUFFER) {
        entries.push({
          binding: u.slot * 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true },
        });
        uboSlots.push(u.slot);
      } else if (u.type === UNI_TEXEL_BUFFER) {
        const isInt = pipe.vertWgsl.wgsl.includes(`var ${u.name}: texture_2d<i32>`) ||
          Boolean(pipe.fragWgsl?.wgsl.includes(`var ${u.name}: texture_2d<i32>`));
        const isUint = pipe.vertWgsl.wgsl.includes(`var ${u.name}: texture_2d<u32>`) ||
          Boolean(pipe.fragWgsl?.wgsl.includes(`var ${u.name}: texture_2d<u32>`));
        if (isInt) intTexMask |= 1 << u.slot;
        if (isUint) uintTexMask |= 1 << u.slot;
        entries.push({
          binding: u.slot * 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: { sampleType: isInt ? 'sint' : isUint ? 'uint' : 'float', viewDimension: '2d' },
        });
      } else if (u.type === UNI_INPUT_ATTACHMENT) {
        const texBinding = pipe.fragWgsl?.bindings.find((b) => b.slot === u.slot && b.kind === 'texture') ??
          pipe.vertWgsl.bindings.find((b) => b.slot === u.slot && b.kind === 'texture');
        const texName = texBinding?.name ?? u.name;
        const hasWgslDecl = (needle: string): boolean => Boolean(
          pipe.fragWgsl?.wgsl.includes(needle) || pipe.vertWgsl.wgsl.includes(needle),
        );
        const isIntTex = hasWgslDecl(`var ${texName}: texture_2d<i32>`);
        const isUintTex = hasWgslDecl(`var ${texName}: texture_2d<u32>`);
        if (isIntTex) intTexMask |= 1 << u.slot;
        if (isUintTex) uintTexMask |= 1 << u.slot;
        entries.push({
          binding: u.slot * 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: isIntTex ? 'sint' : isUintTex ? 'uint' : 'unfilterable-float',
            viewDimension: '2d',
          },
        });
      } else {
        const texBinding = pipe.fragWgsl?.bindings.find((b) => b.slot === u.slot && b.kind === 'texture') ??
          pipe.vertWgsl.bindings.find((b) => b.slot === u.slot && b.kind === 'texture');
        const texName = texBinding?.name ?? u.name;
        const hasWgslDecl = (needle: string): boolean => Boolean(
          pipe.fragWgsl?.wgsl.includes(needle) || pipe.vertWgsl.wgsl.includes(needle),
        );
        const isCube = hasWgslDecl(`var ${texName}: texture_cube`);
        const isIntTex = hasWgslDecl(`var ${texName}: texture_2d<i32>`) || hasWgslDecl(`var ${texName}: texture_cube<i32>`);
        const isUintTex = hasWgslDecl(`var ${texName}: texture_2d<u32>`) || hasWgslDecl(`var ${texName}: texture_cube<u32>`);
        const needsUnfilterable = isIntTex || isUintTex || Boolean(unfiltMask & (1 << u.slot));
        if (needsUnfilterable) nonFiltSamplerMask |= 1 << u.slot;
        if (isCube) cubeMask |= 1 << u.slot;
        if (isIntTex) intTexMask |= 1 << u.slot;
        if (isUintTex) uintTexMask |= 1 << u.slot;
        entries.push({
          binding: u.slot * 2,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: isIntTex ? 'sint' : isUintTex ? 'uint' : (needsUnfilterable ? 'unfilterable-float' : 'float'),
            viewDimension: isCube ? 'cube' : '2d',
          },
        });
        entries.push({
          binding: u.slot * 2 + 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          sampler: { type: needsUnfilterable ? 'non-filtering' : 'filtering' },
        });
      }
    }
    if (pipe.hasPushConstants) {
      entries.push({
        binding: PUSH_CONST_BINDING,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true },
      });
    }

    const bgl = d.createBindGroupLayout({
      label: `BGL:${pipe.name}`,
      entries,
    });
    const layout = d.createPipelineLayout({ label: `PL:${pipe.name}`, bindGroupLayouts: [bgl] });

    // Matches VulkanConst.toVk(PrimitiveTopology): LINES is quad-expanded triangle-list; only DEBUG_LINES is line-list.
    let gpuTopo: GPUPrimitiveTopology = 'triangle-list';
    if (pipe.topology === TOPO_DEBUG_LINES) gpuTopo = 'line-list';
    else if (pipe.topology === TOPO_DEBUG_LINE_STRIP) gpuTopo = 'line-strip';
    else if (pipe.topology === TOPO_POINTS) gpuTopo = 'point-list';
    else if (pipe.topology === TOPO_TRIANGLE_STRIP) gpuTopo = 'triangle-strip';

    const targets: (GPUColorTargetState | null)[] = activePassColorFormats.map((fmt, idx) => {
      if (fmt === null) return null;
      const cfg = pipe.colorTargets[idx] ?? pipe.colorTargets[0];
      if (!cfg) return { format: fmt };
      if (/(?:uint|sint)$/.test(fmt) && cfg.blend) {
        return { writeMask: cfg.writeMask, format: fmt };
      }
      return { ...cfg, format: fmt };
    });

    const desc: GPURenderPipelineDescriptor = {
      label: `${pipe.name} [${key}]`,
      layout,
      vertex: {
        module: pipe.vertModule,
        entryPoint: 'main',
        buffers: pipe.vertexBuffers.length > 0 ? pipe.vertexBuffers : undefined,
      },
      primitive: {
        topology: gpuTopo,
        ...(stripFmt ? { stripIndexFormat: stripFmt } : {}),
        frontFace: 'cw', // Inverted from OpenGL 'ccw' due to Y-clip flip
        cullMode: pipe.cullMode,
      },
    };

    if (activePassDepthFormat) {
      const hasBias = pipe.depthBiasConst !== 0 || pipe.depthBiasScale !== 0;
      const isStencilOnly = activePassDepthFormat === 'stencil8';
      const hasStencilFmt = isStencilOnly || activePassDepthFormat === 'depth24plus-stencil8' || activePassDepthFormat === 'depth32float-stencil8';
      desc.depthStencil = {
        format: activePassDepthFormat,
        ...(isStencilOnly ? {} : {
          depthWriteEnabled: pipe.depthWrite,
          depthCompare: pipe.depthCompare,
        }),
        ...(hasBias && !isStencilOnly && gpuTopo === 'triangle-list'
          ? { depthBias: Math.round(pipe.depthBiasConst), depthBiasSlopeScale: pipe.depthBiasScale }
          : {}),
        ...(hasStencilFmt && pipe.stencilEnabled
          ? {
              stencilFront: pipe.stencilFront,
              stencilBack: pipe.stencilBack,
              stencilReadMask: pipe.stencilReadMask,
              stencilWriteMask: pipe.stencilWriteMask,
            }
          : {}),
      };
    }

    if (pipe.fragModule) {
      desc.fragment = {
        module: pipe.fragModule,
        entryPoint: 'main',
        targets,
      };
    }

    const dScope = d as GPUDevice & {
      pushErrorScope?: (filter: string) => void;
      popErrorScope?: () => Promise<{ message: string } | null>;
    };
    dScope.pushErrorScope?.('validation');
    const pipeline = d.createRenderPipeline(desc);
    const specPipe: SpecializedPipelineRec = {
      bgl,
      pipeline,
      uboSlots,
      unfiltMask,
      nonFiltSamplerMask,
      cubeMask,
      intTexMask,
      uintTexMask,
      stripIndexFormat: stripFmt,
    };
    void dScope.popErrorScope?.().then((err: { message: string } | null) => {
      if (err) {
        specPipe.invalid = true;
        host.onLog?.('warn', `[WebGPU] Quarantined invalid pipeline ${pipe.name}: ${err.message}`);
      }
    }).catch(() => {});
    pipe.specialized.set(key, specPipe);
    if (unfiltMask === 0 && !isStripTopo) {
      pipe.lastSpecPassSig = activePassFormatSig;
      pipe.lastSpec = specPipe;
    }
    return specPipe;
  }

  function computeUboBindSize(reqSize: number, bufRec: BufferRec | undefined): number {
    if (!bufRec) return 65536;
    const requested = reqSize > 0 ? ((reqSize + 15) & ~15) : Math.min(bufRec.size, 65536);
    return Math.min(bufRec.size, Math.max(16, requested), 65536);
  }

  function resolveFallbackTexView(specPipe: SpecializedPipelineRec, slot: number): GPUTextureView {
    const dummy = ensureDummyResources();
    const bit = 1 << slot;
    if (specPipe.cubeMask & bit) return dummy.cubeView();
    if (specPipe.intTexMask & bit) return dummy.sintView();
    if (specPipe.uintTexMask & bit) return dummy.uintView();
    return dummy.view;
  }

  function bindCurrentUniformGroup(pipe: PipelineRec, specPipe: SpecializedPipelineRec): void {
    if (!activePass || (pipe.uniforms.length === 0 && !pipe.hasPushConstants)) return;

    const uLen = pipe.uniforms.length;
    let dynCount = 0;
    let cacheMatch =
      pipe.lastBg !== undefined &&
      pipe.lastBgEpoch === resourceDestroyEpoch &&
      pipe.lastBgPassSig === activePassFormatSig &&
      pipe.lastBgBgl === specPipe.bgl &&
      pipe.lastBgIds !== undefined &&
      pipe.lastBgExtra !== undefined;
    const cachedIds = pipe.lastBgIds;
    const cachedExtra = pipe.lastBgExtra;

    for (let i = 0; i < uLen; i++) {
      const u = pipe.uniforms[i];
      const slot = u.slot;
      if (u.type === UNI_UNIFORM_BUFFER) {
        const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
        const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
        const bufId = bufRec ? bufRec.id : 0;
        const reqSize = slot < MAX_UNIFORM_SLOTS ? boundBufSize[slot] : 0;
        const bindSize = computeUboBindSize(reqSize, bufRec);
        if (cacheMatch && (cachedIds![i] !== bufId || cachedExtra![i] !== bindSize)) {
          cacheMatch = false;
        }
        if (dynCount >= dynamicOffsetScratch.length) {
          const grown = new Uint32Array(dynamicOffsetScratch.length * 2);
          grown.set(dynamicOffsetScratch);
          dynamicOffsetScratch = grown;
        }
        const rawOff = slot < MAX_UNIFORM_SLOTS ? boundBufOff[slot] : 0;
        dynamicOffsetScratch[dynCount++] = bufRec
          ? Math.min((rawOff & ~255) >>> 0, Math.max(0, (bufRec.size - bindSize) & ~255))
          : 0;
      } else if (u.type === UNI_TEXEL_BUFFER) {
        const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
        const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
        const bufId = bufRec ? bufRec.id : 0;
        const fmtOrd = u.formatOrd >= 0 ? u.formatOrd : 25;
        if (bufRec) ensureTboView(bufRec, fmtOrd);
        const rev = bufRec ? bufRec.tboRevision : 0;
        if (cacheMatch && (cachedIds![i] !== bufId || cachedExtra![i] !== rev)) {
          cacheMatch = false;
        }
      } else {
        const viewId = slot < MAX_UNIFORM_SLOTS ? boundTexViewId[slot] : 0;
        const sampId = slot < MAX_UNIFORM_SLOTS ? boundTexSampId[slot] : 0;
        if (cacheMatch && (cachedIds![i] !== viewId || cachedExtra![i] !== sampId)) {
          cacheMatch = false;
        }
      }
    }

    if (pipe.hasPushConstants) {
      if (dynCount >= dynamicOffsetScratch.length) {
        const grown = new Uint32Array(dynamicOffsetScratch.length * 2);
        grown.set(dynamicOffsetScratch);
        dynamicOffsetScratch = grown;
      }
      dynamicOffsetScratch[dynCount++] = currentPushConstOffset;
    }

    if (cacheMatch) {
      activePass.setBindGroup(0, pipe.lastBg!, dynamicOffsetScratch, 0, dynCount);
      return;
    }

    if (pipe.bindGroupsEpoch !== resourceDestroyEpoch) {
      pipe.bindGroups.clear();
      pipe.bindGroupsEpoch = resourceDestroyEpoch;
    }

    const dummy = ensureDummyResources();
    const ids = pipe.lastBgIds ?? new Int32Array(uLen);
    const extra = pipe.lastBgExtra ?? new Int32Array(uLen);
    pipe.lastBgIds = ids;
    pipe.lastBgExtra = extra;

    let bgKey = `${activePassFormatSig}|UF${specPipe.unfiltMask}|NF${specPipe.nonFiltSamplerMask}`;
    for (let i = 0; i < uLen; i++) {
      const u = pipe.uniforms[i];
      const slot = u.slot;
      if (u.type === UNI_UNIFORM_BUFFER) {
        const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
        const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
        const bufId = bufRec ? bufRec.id : 0;
        const bindSize = computeUboBindSize(slot < MAX_UNIFORM_SLOTS ? boundBufSize[slot] : 0, bufRec);
        ids[i] = bufId;
        extra[i] = bindSize;
        bgKey += `|U${slot}:${bufId}:${bindSize}`;
      } else if (u.type === UNI_TEXEL_BUFFER) {
        const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
        const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
        const bufId = bufRec ? bufRec.id : 0;
        const rev = bufRec ? bufRec.tboRevision : 0;
        ids[i] = bufId;
        extra[i] = rev;
        bgKey += `|TBO${slot}:${bufId}:${rev}`;
      } else {
        const viewId = slot < MAX_UNIFORM_SLOTS ? boundTexViewId[slot] : 0;
        const sampId = slot < MAX_UNIFORM_SLOTS ? boundTexSampId[slot] : 0;
        ids[i] = viewId;
        extra[i] = sampId;
        bgKey += `|T${slot}:${viewId}:${sampId}`;
      }
    }

    let bg = pipe.bindGroups.get(bgKey);
    if (!bg) {
      const entries: GPUBindGroupEntry[] = [];
      for (const u of pipe.uniforms) {
        const slot = u.slot;
        if (u.type === UNI_UNIFORM_BUFFER) {
          const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
          const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
          const size = computeUboBindSize(slot < MAX_UNIFORM_SLOTS ? boundBufSize[slot] : 0, bufRec);
          entries.push({
            binding: slot * 2,
            resource: {
              buffer: bufRec ? bufRec.gpuBuffer : dummy.buf,
              offset: 0,
              size,
            },
          });
        } else if (u.type === UNI_TEXEL_BUFFER) {
          const rawBufId = slot < MAX_UNIFORM_SLOTS ? boundBufId[slot] : 0;
          const bufRec = rawBufId > 0 ? buffers.get(rawBufId) : undefined;
          const fmtOrd = u.formatOrd >= 0 ? u.formatOrd : 25;
          const tView = bufRec ? ensureTboView(bufRec, fmtOrd) : resolveFallbackTexView(specPipe, slot);
          entries.push({ binding: slot * 2, resource: tView });
        } else if (u.type === UNI_INPUT_ATTACHMENT) {
          const vid = slot < MAX_UNIFORM_SLOTS ? boundTexViewId[slot] : 0;
          const viewRec = vid ? textureViews.get(vid) : undefined;
          entries.push({ binding: slot * 2, resource: viewRec ? viewRec.gpuView : resolveFallbackTexView(specPipe, slot) });
        } else {
          const vid = slot < MAX_UNIFORM_SLOTS ? boundTexViewId[slot] : 0;
          const sid = slot < MAX_UNIFORM_SLOTS ? boundTexSampId[slot] : 0;
          const viewRec = vid ? textureViews.get(vid) : undefined;
          const sampRec = sid ? samplers.get(sid) : undefined;
          const bit = 1 << slot;
          const wantsCube = Boolean(specPipe.cubeMask & bit);
          const dimMatches = viewRec ? (wantsCube ? viewRec.dimension === 'cube' : viewRec.dimension === '2d') : false;
          const slotNeedsNonFiltering = Boolean(specPipe.nonFiltSamplerMask & bit);
          const gpuSamp =
            slotNeedsNonFiltering && sampRec?.isFiltering
              ? dummy.sampler
              : sampRec
                ? sampRec.gpuSampler
                : dummy.sampler;
          entries.push({
            binding: slot * 2,
            resource: viewRec && dimMatches ? viewRec.gpuView : resolveFallbackTexView(specPipe, slot),
          });
          entries.push({ binding: slot * 2 + 1, resource: gpuSamp });
        }
      }
      if (pipe.hasPushConstants) {
        entries.push({
          binding: PUSH_CONST_BINDING,
          resource: {
            buffer: ensurePushConstBuf(),
            offset: 0,
            size: PUSH_CONST_SLICE_SIZE,
          },
        });
      }
      if (pipe.bindGroups.size > 128) pipe.bindGroups.clear();
      bg = dev().createBindGroup({ label: `BG:${pipe.name}`, layout: specPipe.bgl, entries });
      pipe.bindGroups.set(bgKey, bg);
    }

    pipe.lastBg = bg;
    pipe.lastBgBgl = specPipe.bgl;
    pipe.lastBgPassSig = activePassFormatSig;
    pipe.lastBgEpoch = resourceDestroyEpoch;
    activePass.setBindGroup(0, bg, dynamicOffsetScratch, 0, dynCount);
  }

  let lastReportedErrors = -1;

  function maybeReportDiagnostics(): void {
    const g = globalThis as unknown as { __mwWebGpuErrors?: number; __mwWebGpuErrorLogs?: string[] };
    const errs = g.__mwWebGpuErrors ?? 0;
    if (errs !== lastReportedErrors) {
      lastReportedErrors = errs;
      host.onDiagnostics?.({
        webGpuErrors: errs,
        webGpuErrorLogs: g.__mwWebGpuErrorLogs ? [...g.__mwWebGpuErrorLogs] : [],
      });
    }
  }

  function recordDrawStats(drawsAdded: number, trisAdded: number): void {
    const first = drawCalls === 0;
    drawCalls += drawsAdded;
    triangles += trisAdded;
    if (first || (drawCalls & 63) === 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!first && now - lastStatsEmitAt < 250) return;
      lastStatsEmitAt = now;
      const g = globalThis as unknown as { __mwWebGpuErrors?: number };
      host.onStats?.({
        drawCalls,
        triangles,
        shaderCount: shaderModules.size,
        textureCount: textures.size,
        bufferCount: buffers.size,
        lastGlError: g.__mwWebGpuErrors ?? 0,
      });
      maybeReportDiagnostics();
    }
  }

  function createBufferImpl(usage: number, size: number): number {
    const rawSize = Math.max(4, size);
    const alignedSize = (usage & USAGE_UNIFORM)
      ? Math.max(256, (rawSize + 255) & ~255)
      : ((rawSize + 3) & ~3);
    let gpuUsage = GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
    if (usage & USAGE_VERTEX) gpuUsage |= GPUBufferUsage.VERTEX;
    if (usage & USAGE_INDEX) gpuUsage |= GPUBufferUsage.INDEX;
    if (usage & USAGE_UNIFORM) gpuUsage |= GPUBufferUsage.UNIFORM;
    if (usage & USAGE_INDIRECT_PARAMETERS) gpuUsage |= GPUBufferUsage.INDIRECT;
    if (usage & USAGE_COPY_SRC) gpuUsage |= GPUBufferUsage.COPY_SRC;

    const id = allocId();
    const gpuBuffer = dev().createBuffer({
      label: `Buf#${id}`,
      size: alignedSize,
      usage: gpuUsage,
    });
    const isPureCopyStaging =
      (usage & USAGE_COPY_SRC) !== 0 &&
      (usage & (USAGE_VERTEX | USAGE_INDEX | USAGE_UNIFORM)) === 0 &&
      alignedSize <= 16 * 1024 * 1024;
    const keepShadow = Boolean(usage & (USAGE_UNIFORM_TEXEL_BUFFER | USAGE_MAP_READ)) || isPureCopyStaging;
    buffers.set(id, {
      id,
      gpuBuffer,
      size: alignedSize,
      usage,
      shadow: keepShadow ? new Uint8Array(alignedSize) : null,
      lazyGpuSync: isPureCopyStaging,
      gpuDirty: false,
      revision: 0,
      tboTex: null,
      tboView: null,
      tboFormatOrd: -1,
      tboRevision: -1,
    });
    return id;
  }

  const methods: NativeRegistry = {
    isAvailable: () => Boolean(host.getWebGpu?.()),
    getAdapterName: () => session().adapterName,
    getVendorName: () => session().vendorName,
    getDriverInfo: () => session().driverInfo,
    getDeviceType: () => {
      const desc = `${session().adapterName} ${session().vendorName}`.toLowerCase();
      if (/apple m|intel|radeon graphics|integrated/.test(desc)) return 1; // INTEGRATED
      if (/nvidia|geforce|radeon rx|arc /.test(desc)) return 2; // DISCRETE
      return 1;
    },
    getMaxTextureSize: () => Math.min(16384, dev().limits.maxTextureDimension2D),
    getMinUniformOffsetAlignment: () => Math.max(256, dev().limits.minUniformBufferOffsetAlignment),
    getMaxMemoryAllocationSize: () => Math.min(0x7fffffff, dev().limits.maxBufferSize),
    getMaxColorAttachments: () => Math.min(8, dev().limits.maxColorAttachments),
    getSurfaceFormatOrdinal: () => 6, // RGBA8_UNORM for offscreen RenderPearl color targets
    pollLastDebugMessages: () => {
      const g = globalThis as unknown as { __mwWebGpuErrorLogs?: string[] };
      const msgs = [...errorMessages, ...(g.__mwWebGpuErrorLogs ?? [])];
      errorMessages.length = 0;
      if (g.__mwWebGpuErrorLogs) g.__mwWebGpuErrorLogs.length = 0;
      return msgs.join('\n');
    },

    createBuffer(_lib, usage: number, size: Long): number {
      return createBufferImpl(usage, asLongNumber(size));
    },

    createBufferFromAddr(_lib, usage: number, memAddr: Long, length: number): number {
      const id = createBufferImpl(usage, length);
      if (length > 0) {
        writeBufferTyped(id, 0, getArenaMemorySlice(memAddr, length));
      }
      return id;
    },

    createBufferFromBytes(_lib, usage: number, data: Int8Array, offset: number, length: number): number {
      const id = createBufferImpl(usage, length);
      if (length > 0 && data) {
        writeBufferTyped(id, 0, new Uint8Array(data.buffer, data.byteOffset + offset, length));
      }
      return id;
    },

    writeBufferAddr(_lib, bufId: number, dstOffset: Long, memAddr: Long, length: number) {
      if (length <= 0) return;
      writeBufferTyped(bufId, asLongNumber(dstOffset), getArenaMemorySlice(memAddr, length));
    },

    writeBufferBytes(_lib, bufId: number, dstOffset: Long, data: Int8Array, srcOffset: number, length: number) {
      if (length <= 0 || !data) return;
      writeBufferTyped(bufId, asLongNumber(dstOffset), new Uint8Array(data.buffer, data.byteOffset + srcOffset, length));
    },

    copyBufferToBuffer(_lib, srcId: number, srcOff: Long, dstId: number, dstOff: Long, size: Long) {
      const s = buffers.get(srcId);
      const d = buffers.get(dstId);
      const len = asLongNumber(size);
      if (!s || !d || len <= 0) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      const so = asLongNumber(srcOff);
      const doff = asLongNumber(dstOff);
      if (d.shadow && s.shadow && doff >= 0 && so >= 0 && doff + len <= d.shadow.byteLength && so + len <= s.shadow.byteLength) {
        d.shadow.set(s.shadow.subarray(so, so + len), doff);
      }
      d.revision++;
      const aSo = so & ~3;
      const aDo = doff & ~3;
      const maxCopy = Math.min(s.size - aSo, d.size - aDo);
      const copyLen = Math.min((len + 3) & ~3, maxCopy & ~3);
      if (aSo >= 0 && aDo >= 0 && copyLen > 0) {
        syncLazyGpuBuffer(s);
        syncLazyGpuBuffer(d);
        markBufferUsed(srcId, aSo, aSo + copyLen);
        markBufferUsed(dstId, aDo, aDo + copyLen);
        ensureEncoder().copyBufferToBuffer(s.gpuBuffer, aSo, d.gpuBuffer, aDo, copyLen);
      }
    },

    readBufferToAddr(_lib, bufId: number, offset: Long, memAddr: Long, length: number) {
      const rec = buffers.get(bufId);
      if (!rec?.shadow || length <= 0) return;
      const off = asLongNumber(offset);
      const dst = getArenaMemorySlice(memAddr, length);
      dst.set(rec.shadow.subarray(off, off + length));
    },

    readBufferToBytes(_lib, bufId: number, offset: Long, dst: Int8Array, dstOffset: number, length: number) {
      const rec = buffers.get(bufId);
      if (!rec?.shadow || !dst || length <= 0) return;
      const off = asLongNumber(offset);
      const out = new Uint8Array(dst.buffer, dst.byteOffset + dstOffset, length);
      out.set(rec.shadow.subarray(off, off + length));
    },

    destroyBuffer(_lib, bufId: number) {
      const rec = buffers.get(bufId);
      if (!rec) return;
      buffers.delete(bufId);
      if ((rec.usage & (USAGE_UNIFORM | USAGE_UNIFORM_TEXEL_BUFFER)) !== 0) {
        resourceDestroyEpoch++;
      }
      pendingDestroyBuffers.push(rec.gpuBuffer);
      if (rec.tboTex) pendingDestroyTextures.push(rec.tboTex);
    },

    createTexture(_lib, label: string | null, usage: number, formatOrd: number, width: number, height: number, depthOrLayers: number, mipLevels: number): number {
      const d = dev();
      const spec = formatSpecFor(formatOrd, d, Boolean(usage & TEX_USAGE_RENDER_ATTACHMENT));
      const isCubemap = Boolean(usage & TEX_USAGE_CUBEMAP_COMPATIBLE) || depthOrLayers === 6;
      const layers = Math.max(1, depthOrLayers);
      let gpuUsage = GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC;
      if (usage & TEX_USAGE_COPY_SRC) gpuUsage |= GPUTextureUsage.COPY_SRC;
      if (usage & TEX_USAGE_TEXTURE_BINDING) gpuUsage |= GPUTextureUsage.TEXTURE_BINDING;
      if ((usage & TEX_USAGE_RENDER_ATTACHMENT) || spec.isDepth || spec.hasStencil) gpuUsage |= GPUTextureUsage.RENDER_ATTACHMENT;

      const id = allocId();
      const tex = d.createTexture({
        label: label ?? `Tex#${id}`,
        size: [Math.max(1, width), Math.max(1, height), layers],
        mipLevelCount: Math.max(1, mipLevels),
        dimension: '2d',
        format: spec.gpu,
        usage: gpuUsage,
      });
      textures.set(id, {
        id,
        gpuTexture: tex,
        format: spec.gpu,
        formatOrd,
        width: Math.max(1, width),
        height: Math.max(1, height),
        depthOrLayers: layers,
        mipLevels: Math.max(1, mipLevels),
        usage,
        isCubemap,
        destroyed: false,
        liveViews: 0,
      });
      return id;
    },

    destroyTexture(_lib, texId: number) {
      const rec = textures.get(texId);
      if (!rec || rec.destroyed) return;
      rec.destroyed = true;
      if (rec.liveViews <= 0) {
        textures.delete(texId);
        resourceDestroyEpoch++;
        pendingDestroyTextures.push(rec.gpuTexture);
      }
    },

    createTextureView(_lib, texId: number, baseMipLevel: number, mipLevels: number): number {
      const tex = textures.get(texId);
      if (!tex) return 0;
      const spec = formatSpecFor(tex.formatOrd, dev());
      const dimension: '2d' | '2d-array' | 'cube' =
        tex.isCubemap && tex.depthOrLayers === 6 ? 'cube' : tex.depthOrLayers > 1 ? '2d-array' : '2d';
      const safeBaseMip = Math.max(0, Math.min(tex.mipLevels - 1, baseMipLevel | 0));
      const safeMips = Math.max(1, Math.min(tex.mipLevels - safeBaseMip, mipLevels | 0));
      const gpuView = tex.gpuTexture.createView({
        format: tex.format,
        dimension,
        aspect: spec.isDepth && spec.hasStencil ? 'depth-only' : 'all',
        baseMipLevel: safeBaseMip,
        mipLevelCount: safeMips,
        baseArrayLayer: 0,
        arrayLayerCount: tex.depthOrLayers,
      });
      tex.liveViews++;
      const id = allocId();
      textureViews.set(id, {
        id,
        texId,
        gpuView,
        format: tex.format,
        formatOrd: tex.formatOrd,
        width: Math.max(1, tex.width >> safeBaseMip),
        height: Math.max(1, tex.height >> safeBaseMip),
        baseMip: safeBaseMip,
        mipLevels: safeMips,
        dimension,
      });
      return id;
    },

    destroyTextureView(_lib, viewId: number) {
      const rec = textureViews.get(viewId);
      if (rec) {
        blitBgCache.delete(rec.gpuView);
        resourceDestroyEpoch++;
        const tex = textures.get(rec.texId);
        if (tex) {
          tex.liveViews = Math.max(0, tex.liveViews - 1);
          if (tex.destroyed && tex.liveViews === 0) {
            textures.delete(tex.id);
            pendingDestroyTextures.push(tex.gpuTexture);
          }
        }
      }
      textureViews.delete(viewId);
    },

    createSampler(_lib, addrU: number, addrV: number, minFilter: number, magFilter: number, maxAnisotropy: number, maxLod: number): number {
      const uMode: GPUAddressMode = addrU === 0 ? 'repeat' : 'clamp-to-edge';
      const vMode: GPUAddressMode = addrV === 0 ? 'repeat' : 'clamp-to-edge';
      const minF: GPUFilterMode = minFilter === 0 ? 'nearest' : 'linear';
      const magF: GPUFilterMode = magFilter === 0 ? 'nearest' : 'linear';
      const mipF: GPUFilterMode = minF === 'linear' && magF === 'linear' ? 'linear' : 'nearest';
      const aniso = minF === 'linear' && magF === 'linear' && mipF === 'linear'
        ? Math.max(1, Math.min(16, maxAnisotropy | 0))
        : 1;

      const gpuSampler = dev().createSampler({
        addressModeU: uMode,
        addressModeV: vMode,
        addressModeW: 'clamp-to-edge',
        minFilter: minF,
        magFilter: magF,
        mipmapFilter: mipF,
        lodMinClamp: 0,
        lodMaxClamp: maxLod > 0 ? maxLod : 32,
        maxAnisotropy: aniso,
      });
      const id = allocId();
      samplers.set(id, { id, gpuSampler, isFiltering: minF === 'linear' || magF === 'linear' });
      return id;
    },

    destroySampler(_lib, samplerId: number) {
      if (samplers.delete(samplerId)) {
        resourceDestroyEpoch++;
      }
    },

    writeTextureAddr(_lib, texId: number, mipLevel: number, x: number, y: number, z: number, w: number, h: number, srcStride: number, formatOrd: number, memAddr: Long, byteLen: number) {
      const tex = textures.get(texId);
      if (!tex || w <= 0 || h <= 0 || byteLen <= 0) return;
      const mip = mipLevel | 0;
      if (mip < 0 || mip >= tex.mipLevels) return;
      const mipW = Math.max(1, tex.width >> mip);
      const mipH = Math.max(1, tex.height >> mip);
      if (x < 0 || y < 0 || x >= mipW || y >= mipH) return;
      const cw = Math.min(w, mipW - x);
      const ch = Math.min(h, mipH - y);
      if (cw <= 0 || ch <= 0) return;
      if (activeEncoder && !activePass && activeUsedTextures.has(texId)) {
        flushSubmit();
      }
      const layer = Math.max(0, Math.min(tex.depthOrLayers - 1, z | 0));
      const spec = formatSpecFor(formatOrd, dev());
      const src = getArenaMemorySlice(memAddr, byteLen);
      const d = dev();
      if (spec.expandRgbToRgba) {
        const exp = expandRgbBytes(src, spec, cw, ch, srcStride);
        d.queue.writeTexture({ texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, layer] }, exp.bytes, { bytesPerRow: exp.bytesPerRow, rowsPerImage: ch }, [cw, ch, 1]);
      } else {
        const bpr = Math.max(cw * spec.bytesPerBlock, (srcStride > 0 ? srcStride : w) * spec.bytesPerBlock);
        const needed = bpr * (ch - 1) + cw * spec.bytesPerBlock;
        let upload = src;
        if (upload.byteLength < needed) {
          const padded = new Uint8Array(needed);
          padded.set(upload.subarray(0, Math.min(upload.byteLength, needed)));
          upload = padded;
        }
        d.queue.writeTexture({ texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, layer] }, upload, { bytesPerRow: bpr, rowsPerImage: ch }, [cw, ch, 1]);
      }
    },

    writeTextureBytes(_lib, texId: number, mipLevel: number, x: number, y: number, z: number, w: number, h: number, srcStride: number, formatOrd: number, data: Int8Array, srcOffset: number, byteLen: number) {
      const tex = textures.get(texId);
      if (!tex || !data || w <= 0 || h <= 0 || byteLen <= 0) return;
      const mip = mipLevel | 0;
      if (mip < 0 || mip >= tex.mipLevels) return;
      const mipW = Math.max(1, tex.width >> mip);
      const mipH = Math.max(1, tex.height >> mip);
      if (x < 0 || y < 0 || x >= mipW || y >= mipH) return;
      const cw = Math.min(w, mipW - x);
      const ch = Math.min(h, mipH - y);
      if (cw <= 0 || ch <= 0) return;
      if (activeEncoder && !activePass && activeUsedTextures.has(texId)) {
        flushSubmit();
      }
      const layer = Math.max(0, Math.min(tex.depthOrLayers - 1, z | 0));
      const spec = formatSpecFor(formatOrd, dev());
      const src = new Uint8Array(data.buffer, data.byteOffset + srcOffset, byteLen);
      const d = dev();
      if (spec.expandRgbToRgba) {
        const exp = expandRgbBytes(src, spec, cw, ch, srcStride);
        d.queue.writeTexture({ texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, layer] }, exp.bytes, { bytesPerRow: exp.bytesPerRow, rowsPerImage: ch }, [cw, ch, 1]);
      } else {
        const bpr = Math.max(cw * spec.bytesPerBlock, (srcStride > 0 ? srcStride : w) * spec.bytesPerBlock);
        const needed = bpr * (ch - 1) + cw * spec.bytesPerBlock;
        let upload = src;
        if (upload.byteLength < needed) {
          const padded = new Uint8Array(needed);
          padded.set(upload.subarray(0, Math.min(upload.byteLength, needed)));
          upload = padded;
        }
        d.queue.writeTexture({ texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, layer] }, upload, { bytesPerRow: bpr, rowsPerImage: ch }, [cw, ch, 1]);
      }
    },

    copyBufferToTexture(_lib, bufId: number, offset: Long, bufStride: number, bufHeight: number, texId: number, mipLevel: number, x: number, y: number, z: number, width: number, height: number, depth: number) {
      const buf = buffers.get(bufId);
      const tex = textures.get(texId);
      if (!buf || !tex || width <= 0 || height <= 0 || depth <= 0) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      const mip = mipLevel | 0;
      if (mip < 0 || mip >= tex.mipLevels) return;
      const mipW = Math.max(1, tex.width >> mip);
      const mipH = Math.max(1, tex.height >> mip);
      if (x < 0 || y < 0 || z < 0 || x >= mipW || y >= mipH || z >= tex.depthOrLayers) return;
      const cw = Math.min(width, mipW - x);
      const ch = Math.min(height, mipH - y);
      const cd = Math.min(depth, tex.depthOrLayers - z);
      if (cw <= 0 || ch <= 0 || cd <= 0) return;

      const spec = formatSpecFor(tex.formatOrd, dev());
      const rawRowBytes = (bufStride > 0 ? bufStride : width) * spec.bytesPerBlock;
      const off = asLongNumber(offset);
      if (off < 0 || off >= buf.size) return;
      const rowsImg = bufHeight > 0 ? bufHeight : height;
      const rowDataBytes = cw * spec.bytesPerBlock;
      const requiredBytes = rawRowBytes * Math.max(0, rowsImg * (cd - 1) + (ch - 1)) + rowDataBytes;

      // Prefer CPU shadow via queue.writeTexture when present (no 4-byte or 256-byte alignment restrictions, no temp GPUBuffer)
      if (buf.shadow && off < buf.shadow.byteLength) {
        if (activeEncoder && activeUsedTextures.has(texId)) {
          flushSubmit();
        }
        const sub = buf.shadow.subarray(off);
        if (spec.expandRgbToRgba) {
          const exp = expandRgbBytes(sub, spec, cw, ch, bufStride);
          dev().queue.writeTexture(
            { texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, z] },
            exp.bytes,
            { bytesPerRow: exp.bytesPerRow, rowsPerImage: ch },
            [cw, ch, cd],
          );
        } else {
          let upload = sub;
          if (upload.byteLength < requiredBytes) {
            const padded = new Uint8Array(requiredBytes);
            padded.set(upload.subarray(0, Math.min(upload.byteLength, requiredBytes)));
            upload = padded;
          }
          dev().queue.writeTexture(
            { texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, z] },
            upload,
            { bytesPerRow: rawRowBytes, rowsPerImage: rowsImg },
            [cw, ch, cd],
          );
        }
        return;
      }

      activeUsedTextures.add(texId);
      // WebGPU copyBufferToTexture requires bytesPerRow to be a multiple of 256 and offset a multiple of bytesPerBlock
      if (
        (rawRowBytes & 255) === 0 &&
        !spec.expandRgbToRgba &&
        (off % spec.bytesPerBlock) === 0 &&
        off + requiredBytes <= buf.size
      ) {
        syncLazyGpuBuffer(buf);
        markBufferUsed(bufId, off, off + requiredBytes);
        ensureEncoder().copyBufferToTexture(
          { buffer: buf.gpuBuffer, offset: off, bytesPerRow: rawRowBytes, rowsPerImage: rowsImg },
          { texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, z] },
          [cw, ch, cd],
        );
        return;
      }

      // GPU-side copyBufferToTexture row-by-row when rawRowBytes is not 256-aligned (strictly 4-byte aligned copyBufferToBuffer)
      syncLazyGpuBuffer(buf);
      const alignedRowBytes = Math.max(256, Math.ceil(Math.max(rawRowBytes, rowDataBytes) / 256) * 256);
      const staging = dev().createBuffer({
        label: 'MineWeb CopyB2T Stage',
        size: alignedRowBytes * ch * cd,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      });
      const enc = ensureEncoder();
      markBufferUsed(bufId, off, Math.min(buf.size, off + requiredBytes));
      const rowCopyBytes = Math.min(rawRowBytes, rowDataBytes);
      const copyLenAligned = (rowCopyBytes + 3) & ~3;
      for (let dIdx = 0; dIdx < cd; dIdx++) {
        for (let r = 0; r < ch; r++) {
          const sOff = off + (dIdx * rowsImg + r) * rawRowBytes;
          const alignedSOff = sOff & ~3;
          const dOff = (dIdx * ch + r) * alignedRowBytes;
          const maxLen = (buf.size - alignedSOff) & ~3;
          const cLen = Math.min(copyLenAligned, maxLen);
          if (alignedSOff >= 0 && cLen > 0) {
            enc.copyBufferToBuffer(buf.gpuBuffer, alignedSOff, staging, dOff, cLen);
          }
        }
      }
      enc.copyBufferToTexture(
        { buffer: staging, offset: 0, bytesPerRow: alignedRowBytes, rowsPerImage: ch },
        { texture: tex.gpuTexture, mipLevel: mip, origin: [x, y, z] },
        [cw, ch, cd],
      );
      pendingDestroyBuffers.push(staging);
    },

    copyTextureToBuffer(_lib, texId: number, mipLevel: number, x: number, y: number, z: number, w: number, h: number, d: number, dstBufId: number, dstOffset: Long, callbackId: number) {
      const tex = textures.get(texId);
      const dstBuf = buffers.get(dstBufId);
      if (!tex || !dstBuf || w <= 0 || h <= 0) {
        completedCallbackIds.push(callbackId);
        return;
      }
      const spec = formatSpecFor(tex.formatOrd, dev());
      const tightRow = w * spec.bytesPerBlock;
      const alignedRow = Math.max(256, Math.ceil(tightRow / 256) * 256);
      const byteSize = alignedRow * h * Math.max(1, d);
      const readback = dev().createBuffer({
        label: `Readback#${callbackId}`,
        size: byteSize,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      ensureEncoder().copyTextureToBuffer(
        { texture: tex.gpuTexture, mipLevel, origin: [x, y, z] },
        { buffer: readback, offset: 0, bytesPerRow: alignedRow, rowsPerImage: h },
        [w, h, Math.max(1, d)],
      );
      activeUsedTextures.add(texId);
      const off = asLongNumber(dstOffset);
      markBufferUsed(dstBufId, off, off + tightRow * h);
      pendingReadbackJobs.push(async () => {
        try {
          await readback.mapAsync(GPUMapMode.READ);
          const mapped = new Uint8Array(readback.getMappedRange());
          const tightBytes = options?.onReadbackData ? new Uint8Array(tightRow * h) : null;
          if (dstBuf.shadow || tightBytes) {
            for (let row = 0; row < h; row++) {
              const s = row * alignedRow;
              const slice = mapped.subarray(s, s + tightRow);
              if (dstBuf.shadow) {
                const dPos = off + row * tightRow;
                if (dPos + tightRow <= dstBuf.shadow.byteLength) {
                  dstBuf.shadow.set(slice, dPos);
                }
              }
              if (tightBytes) {
                tightBytes.set(slice, row * tightRow);
              }
            }
          }
          readback.unmap();
          if (tightBytes && options?.onReadbackData) {
            options.onReadbackData(callbackId, dstBufId, off, tightBytes);
          }
        } finally {
          readback.destroy();
          completedCallbackIds.push(callbackId);
        }
      });
    },

    copyTextureToTexture(_lib, srcTexId: number, srcMip: number, srcX: number, srcY: number, dstTexId: number, dstMip: number, dstX: number, dstY: number, w: number, h: number) {
      const src = textures.get(srcTexId);
      const dst = textures.get(dstTexId);
      if (!src || !dst || w <= 0 || h <= 0) return;
      if (src.format !== dst.format) return;
      if (srcTexId === dstTexId && srcMip === dstMip) return;
      if (srcMip < 0 || srcMip >= src.mipLevels || dstMip < 0 || dstMip >= dst.mipLevels) return;
      const srcMipW = Math.max(1, src.width >> srcMip);
      const srcMipH = Math.max(1, src.height >> srcMip);
      const dstMipW = Math.max(1, dst.width >> dstMip);
      const dstMipH = Math.max(1, dst.height >> dstMip);
      if (srcX < 0 || srcY < 0 || dstX < 0 || dstY < 0) return;
      const cw = Math.min(w, srcMipW - srcX, dstMipW - dstX);
      const ch = Math.min(h, srcMipH - srcY, dstMipH - dstY);
      if (cw <= 0 || ch <= 0) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      activeUsedTextures.add(srcTexId);
      activeUsedTextures.add(dstTexId);
      ensureEncoder().copyTextureToTexture(
        { texture: src.gpuTexture, mipLevel: srcMip, origin: [srcX, srcY, 0] },
        { texture: dst.gpuTexture, mipLevel: dstMip, origin: [dstX, dstY, 0] },
        [cw, ch, 1],
      );
    },

    compilePipeline(
      _lib,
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
      const uniforms: UniformSlotMeta[] = [];
      const uniformBindingMap = new Map<string, number>();
      const splitNames = uniformNamesJoined ? uniformNamesJoined.split('\n') : [];
      const uLen = uniformTypes?.length ?? splitNames.length;
      for (let i = 0; i < uLen; i++) {
        const uName = splitNames[i] || `u_${i}`;
        const slot = uniformBindings && i < uniformBindings.length ? uniformBindings[i] : i;
        const uType = uniformTypes?.[i] ?? UNI_UNIFORM_BUFFER;
        const formatOrd = uniformFormats?.[i] ?? -1;
        uniforms.push({ slot, name: uName, type: uType, formatOrd });
        uniformBindingMap.set(uName, slot);
      }
      // WebGPU setBindGroup dynamicOffsets must be ordered by ascending @binding(N)
      uniforms.sort((a, b) => a.slot - b.slot);

      const d = dev();
      const mapSig = Array.from(uniformBindingMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => `${k}=${v}`)
        .join(',');

      const compileIr = (bytes: Int8Array, stageLabel: string): ShaderModuleEntry => {
        const ir = unpackShaderIr(bytes, 0, bytes.byteLength);
        const res = translateIrToWgsl(ir, { flipClipY: true, uniformBindingMap });
        const cacheKey = `${stageLabel}|${mapSig}|${hash64(res.wgsl)}`;
        const cached = shaderModules.get(cacheKey);
        if (cached && cached.res.wgsl === res.wgsl) {
          return cached;
        }
        const label = `${name ?? 'pipe'}.${stageLabel}`;
        const mod = d.createShaderModule({ label, code: res.wgsl });
        const entry: ShaderModuleEntry = { mod, res };
        if (typeof mod.getCompilationInfo === 'function') {
          void mod.getCompilationInfo().then((info) => {
            const errs = info.messages.filter((m) => m.type === 'error');
            if (errs.length > 0) {
              entry.invalid = true;
              host.onLog?.('warn', `[WebGPU] Shader compilation failed for ${label}: ${errs[0].message}`);
            }
          }).catch(() => {});
        }
        shaderModules.set(cacheKey, entry);
        return entry;
      };

      const vert = compileIr(vertIrBytes, 'vert');
      const frag = fragIrBytes && fragIrBytes.byteLength > 0 ? compileIr(fragIrBytes, 'frag') : null;

      // Assemble vertex buffer layouts (slot indices may be sparse; WebGPU array matches slots)
      const maxSlot = vbSlots.length > 0 ? Math.max(...Array.from(vbSlots)) : -1;
      const vertexBuffers: GPUVertexBufferLayout[] = [];
      for (let i = 0; i < vbSlots.length; i++) {
        const slot = vbSlots[i];
        const attributes: GPUVertexAttribute[] = [];
        for (let a = 0; a < attrSlots.length; a++) {
          if (attrSlots[a] !== slot) continue;
          const fmt = GPU_FORMAT_TABLE[attrFormats[a]]?.vertex ?? 'float32x3';
          attributes.push({
            shaderLocation: attrLocs[a],
            offset: attrOffsets[a],
            format: fmt,
          });
        }
        vertexBuffers[slot] = {
          arrayStride: vbStrides[i],
          stepMode: vbStepRates[i] === 1 ? 'instance' : 'vertex',
          attributes,
        };
      }
      for (let s = 0; s <= maxSlot; s++) {
        if (!vertexBuffers[s]) {
          vertexBuffers[s] = { arrayStride: 0, attributes: [] };
        }
      }

      const colorTargets: (Omit<GPUColorTargetState, 'format'> | null)[] = [];
      for (let c = 0; c < Math.max(1, colorCount); c++) {
        const maskBits = colorWriteMasks?.[c] ?? 15;
        let writeMask = 0;
        if (maskBits & 1) writeMask |= GPUColorWrite.RED;
        if (maskBits & 2) writeMask |= GPUColorWrite.GREEN;
        if (maskBits & 4) writeMask |= GPUColorWrite.BLUE;
        if (maskBits & 8) writeMask |= GPUColorWrite.ALPHA;

        const base = c * 7;
        const hasBlend = blendParams && blendParams[base] === 1;
        const colorOp = BLEND_OPS[blendParams?.[base + 3]] ?? 'add';
        const alphaOp = BLEND_OPS[blendParams?.[base + 6]] ?? 'add';
        const colorMinMax = colorOp === 'min' || colorOp === 'max';
        const alphaMinMax = alphaOp === 'min' || alphaOp === 'max';
        colorTargets.push({
          writeMask,
          ...(hasBlend
            ? {
                blend: {
                  color: {
                    srcFactor: colorMinMax ? 'one' : (BLEND_FACTORS[blendParams[base + 1]] ?? 'one'),
                    dstFactor: colorMinMax ? 'one' : (BLEND_FACTORS[blendParams[base + 2]] ?? 'zero'),
                    operation: colorOp,
                  },
                  alpha: {
                    srcFactor: alphaMinMax ? 'one' : (BLEND_FACTORS[blendParams[base + 4]] ?? 'one'),
                    dstFactor: alphaMinMax ? 'one' : (BLEND_FACTORS[blendParams[base + 5]] ?? 'zero'),
                    operation: alphaOp,
                  },
                },
              }
            : {}),
        });
      }

      const stencilEnabled = Boolean(stencilParams && stencilParams.length >= 15 && stencilParams[0] === 1);
      const stencilFront: GPUStencilFaceState | undefined = stencilEnabled
        ? {
            failOp: STENCIL_OPS[stencilParams[1]] ?? 'keep',
            passOp: STENCIL_OPS[stencilParams[2]] ?? 'keep',
            depthFailOp: STENCIL_OPS[stencilParams[3]] ?? 'keep',
            compare: COMPARE_FUNCS[stencilParams[4]] ?? 'always',
          }
        : undefined;
      const stencilBack: GPUStencilFaceState | undefined = stencilEnabled
        ? {
            failOp: STENCIL_OPS[stencilParams[8]] ?? 'keep',
            passOp: STENCIL_OPS[stencilParams[9]] ?? 'keep',
            depthFailOp: STENCIL_OPS[stencilParams[10]] ?? 'keep',
            compare: COMPARE_FUNCS[stencilParams[11]] ?? 'always',
          }
        : undefined;
      const stencilReadMask = stencilEnabled ? (stencilParams[5] & 0xff) : 0xff;
      const stencilWriteMask = stencilEnabled ? (stencilParams[6] & 0xff) : 0xff;
      const stencilRef = stencilEnabled ? (stencilParams[7] & 0xff) : 0;

      const id = allocId();
      pipelines.set(id, {
        id,
        name: name ?? `Pipe#${id}`,
        vertModule: vert.mod,
        fragModule: frag ? frag.mod : null,
        vertEntry: vert,
        fragEntry: frag,
        vertWgsl: vert.res,
        fragWgsl: frag ? frag.res : null,
        uniforms,
        vertexBuffers,
        depthCompare: COMPARE_FUNCS[depthCompareOp] ?? 'always',
        depthWrite: depthWrite !== 0,
        depthBiasScale,
        depthBiasConst,
        stencilEnabled,
        stencilFront,
        stencilBack,
        stencilReadMask,
        stencilWriteMask,
        stencilRef,
        cullMode: cull ? 'back' : 'none',
        topology,
        colorTargets,
        specialized: new Map(),
        bindGroups: new Map(),
        bindGroupsEpoch: resourceDestroyEpoch,
        hasTextureUniforms: uniforms.some((u) => u.type === UNI_COMBINED_IMAGE_SAMPLER),
        hasPushConstants:
          vert.res.bindings.some((b) => b.kind === 'push_constant') ||
          Boolean(frag?.res.bindings.some((b) => b.kind === 'push_constant')),
      });
      return id;
    },

    destroyPipeline(_lib, pipeId: number) {
      pipelines.delete(pipeId);
    },

    clearColorTexture(_lib, texId: number, r: number, g: number, b: number, a: number) {
      const tex = textures.get(texId);
      if (!tex) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      activeUsedTextures.add(texId);
      const view = getAttachView(tex, 0, false);
      const pass = ensureEncoder().beginRenderPass({
        label: 'ClearColor',
        colorAttachments: [{ view, clearValue: [r, g, b, a], loadOp: 'clear', storeOp: 'store' }],
      });
      pass.end();
    },

    clearDepthTexture(_lib, texId: number, depth: number) {
      const tex = textures.get(texId);
      if (!tex) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      activeUsedTextures.add(texId);
      const spec = formatSpecFor(tex.formatOrd, dev());
      const clampedDepth = Math.max(0, Math.min(1, Number.isFinite(depth) ? depth : 0));
      const view = getAttachView(tex, 0, true);
      const pass = ensureEncoder().beginRenderPass({
        label: 'ClearDepth',
        colorAttachments: [],
        depthStencilAttachment: {
          view,
          depthClearValue: clampedDepth,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          ...(spec.hasStencil ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
        },
      });
      pass.end();
    },

    clearStencilTexture(_lib, texId: number, stencil: number) {
      const tex = textures.get(texId);
      if (!tex) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      activeUsedTextures.add(texId);
      const spec = formatSpecFor(tex.formatOrd, dev());
      if (!spec.hasStencil) return;
      const view = getAttachView(tex, 0, true);
      const pass = ensureEncoder().beginRenderPass({
        label: 'ClearStencil',
        colorAttachments: [],
        depthStencilAttachment: {
          view,
          ...(spec.isDepth ? { depthLoadOp: 'load', depthStoreOp: 'store' } : {}),
          stencilClearValue: stencil & 0xff,
          stencilLoadOp: 'clear',
          stencilStoreOp: 'store',
        },
      });
      pass.end();
    },

    clearColorAndDepth(
      _lib,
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
    ) {
      const cTex = colorTexId ? textures.get(colorTexId) : undefined;
      const dTex = depthTexId ? textures.get(depthTexId) : undefined;
      if (!cTex && !dTex) return;
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      if (cTex) activeUsedTextures.add(cTex.id);
      if (dTex) activeUsedTextures.add(dTex.id);

      const clampedDepth = Math.max(0, Math.min(1, Number.isFinite(depth) ? depth : 0));
      const dSpec = dTex ? formatSpecFor(dTex.formatOrd, dev()) : undefined;
      const maxMips =
        cTex && dTex ? Math.min(cTex.mipLevels, dTex.mipLevels) : (cTex?.mipLevels ?? dTex!.mipLevels);

      const runFullClearMip = (mip: number) => {
        const colorAttachments: GPURenderPassColorAttachment[] = cTex
          ? [
              {
                view: getAttachView(cTex, mip, false),
                clearValue: [r, g, b, a],
                loadOp: 'clear',
                storeOp: 'store',
              },
            ]
          : [];
        const depthStencilAttachment: GPURenderPassDepthStencilAttachment | undefined = dTex
          ? {
              view: getAttachView(dTex, mip, true),
              depthClearValue: clampedDepth,
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
              ...(dSpec?.hasStencil
                ? { stencilClearValue: 0, stencilLoadOp: 'clear', stencilStoreOp: 'store' }
                : {}),
            }
          : undefined;
        const pass = ensureEncoder().beginRenderPass({
          label: 'ClearColorAndDepth',
          colorAttachments,
          depthStencilAttachment,
        });
        pass.end();
      };

      if (mipLevel < 0) {
        for (let m = 0; m < maxMips; m++) {
          runFullClearMip(m);
        }
        return;
      }

      const mip = Math.max(0, Math.min(maxMips - 1, mipLevel | 0));
      const refTex = cTex ?? dTex!;
      const texW = Math.max(1, refTex.width >> mip);
      const texH = Math.max(1, refTex.height >> mip);
      const ix = x | 0;
      const iy = y | 0;
      const iw = w | 0;
      const ih = h | 0;
      const cx = Math.max(0, Math.min(texW, ix));
      const cy = Math.max(0, Math.min(texH, iy));
      const cw = Math.max(0, Math.min(texW - cx, ix < 0 ? iw + ix : iw));
      const ch = Math.max(0, Math.min(texH - cy, iy < 0 ? ih + iy : ih));
      if (cw <= 0 || ch <= 0) return;

      const isFullRect = cx === 0 && cy === 0 && cw === texW && ch === texH;
      const isIntColor = Boolean(cTex && /(?:uint|sint)$/.test(cTex.format));
      if (isFullRect || isIntColor) {
        runFullClearMip(mip);
        return;
      }

      const colorAttachments: GPURenderPassColorAttachment[] = cTex
        ? [
            {
              view: getAttachView(cTex, mip, false),
              loadOp: 'load',
              storeOp: 'store',
            },
          ]
        : [];
      const depthStencilAttachment: GPURenderPassDepthStencilAttachment | undefined = dTex
        ? {
            view: getAttachView(dTex, mip, true),
            depthLoadOp: 'load',
            depthStoreOp: 'store',
            ...(dSpec?.hasStencil ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
          }
        : undefined;

      const clearPipe = ensureClearRectPipeline(
        cTex ? cTex.format : null,
        dTex ? dTex.format : null,
        Boolean(dSpec?.hasStencil),
      );
      const clearBg = getOrCreateClearRectBindGroup(r, g, b, a, clampedDepth);
      const pass = ensureEncoder().beginRenderPass({
        label: 'ClearColorAndDepthRect',
        colorAttachments,
        depthStencilAttachment,
      });
      pass.setViewport(0, 0, texW, texH, 0, 1);
      pass.setScissorRect(cx, cy, cw, ch);
      pass.setPipeline(clearPipe);
      pass.setBindGroup(0, clearBg);
      pass.draw(3, 1, 0, 0);
      pass.end();
    },

    beginRenderPass(
      _lib,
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
      if (activePass) {
        activePass.end();
        activePass = null;
      }

      const colorAttachments: (GPURenderPassColorAttachment | null)[] = [];
      const colorFormats: (GPUTextureFormat | null)[] = [];
      let targetW = 1;
      let targetH = 1;
      let anyColorClear = false;
      let firstClearColor: [number, number, number, number] = [0, 0, 0, 0];

      for (let i = 0; i < colorCount; i++) {
        const vid = colorViewIds[i];
        const vRec = vid ? textureViews.get(vid) : undefined;
        if (!vRec) {
          colorAttachments.push(null);
          colorFormats.push(null);
          continue;
        }
        activeUsedTextures.add(vRec.texId);
        targetW = vRec.width;
        targetH = vRec.height;
        colorFormats.push(vRec.format);
        const clear = Boolean(hasColorClear?.[i]);
        const cBase = i * 4;
        if (clear) {
          anyColorClear = true;
          if (i === 0 && colorClears) {
            firstClearColor = [colorClears[cBase], colorClears[cBase + 1], colorClears[cBase + 2], colorClears[cBase + 3]];
          }
        }
        const cTex = textures.get(vRec.texId);
        const passColorView = cTex && (vRec.mipLevels > 1 || vRec.dimension !== '2d')
          ? getAttachView(cTex, vRec.baseMip, false)
          : vRec.gpuView;
        colorAttachments.push({
          view: passColorView,
          loadOp: clear ? 'clear' : 'load',
          storeOp: 'store',
          ...(clear && colorClears ? { clearValue: [colorClears[cBase], colorClears[cBase + 1], colorClears[cBase + 2], colorClears[cBase + 3]] } : {}),
        });
      }

      let depthStencilAttachment: GPURenderPassDepthStencilAttachment | undefined;
      let depthFormat: GPUTextureFormat | null = null;
      let depthHasStencil = false;
      const dClear = hasDepthClear !== 0;
      const sClear = hasStencilClear !== 0;
      if (depthViewId) {
        const dvRec = textureViews.get(depthViewId);
        if (dvRec) {
          activeUsedTextures.add(dvRec.texId);
          if (!colorFormats.some(Boolean)) {
            targetW = dvRec.width;
            targetH = dvRec.height;
          }
          const dTex = textures.get(dvRec.texId);
          const spec = dTex ? formatSpecFor(dTex.formatOrd, dev()) : undefined;
          depthFormat = dvRec.format;
          depthHasStencil = Boolean(spec?.hasStencil);
          const clampedDepthClear = Math.max(0, Math.min(1, Number.isFinite(depthClear) ? depthClear : 0));
          // For depth+stencil attachments in WebGPU, use a single-mip full-aspect texture view for RenderPass
          const passDepthView = dTex && (spec?.hasStencil || dvRec.mipLevels > 1 || dvRec.dimension !== '2d')
            ? getAttachView(dTex, dvRec.baseMip, true)
            : dvRec.gpuView;
          depthStencilAttachment = {
            view: passDepthView,
            ...(spec?.isDepth !== false
              ? {
                  depthLoadOp: dClear ? 'clear' : 'load',
                  depthStoreOp: 'store',
                  ...(dClear ? { depthClearValue: clampedDepthClear } : {}),
                }
              : {}),
            ...(spec?.hasStencil
              ? {
                  stencilLoadOp: sClear ? 'clear' : 'load',
                  stencilStoreOp: 'store',
                  ...(sClear ? { stencilClearValue: stencilClear & 0xff } : {}),
                }
              : {}),
          };
        }
      }

      const rawW = areaW > 0 ? areaW : targetW;
      const rawH = areaH > 0 ? areaH : targetH;
      const sx = Math.max(0, Math.min(targetW, areaX));
      const sy = Math.max(0, Math.min(targetH, areaY));
      const sw = Math.max(0, Math.min(targetW - sx, areaX < 0 ? rawW + areaX : rawW));
      const sh = Math.max(0, Math.min(targetH - sy, areaY < 0 ? rawH + areaY : rawH));
      const isPartialArea = sx !== 0 || sy !== 0 || sw !== targetW || sh !== targetH;

      // In Vulkan, RenderPass loadOp=CLEAR only clears inside renderArea (e.g. a single slot of GuiItemAtlas).
      // In WebGPU, loadOp='clear' clears the entire attachment, so emulate partial-area clears with a scissored quad.
      const firstColorFmt = colorFormats.length === 1 ? colorFormats[0] : null;
      const canEmulatePartialClear =
        isPartialArea &&
        (anyColorClear || dClear || sClear) &&
        colorAttachments.length <= 1 &&
        (!firstColorFmt || !/(?:uint|sint)$/.test(firstColorFmt));

      if (canEmulatePartialClear) {
        if (colorAttachments[0]) {
          colorAttachments[0].loadOp = 'load';
          delete colorAttachments[0].clearValue;
        }
        if (depthStencilAttachment) {
          if (depthStencilAttachment.depthLoadOp === 'clear') {
            depthStencilAttachment.depthLoadOp = 'load';
            delete depthStencilAttachment.depthClearValue;
          }
          if (depthStencilAttachment.stencilLoadOp === 'clear') {
            depthStencilAttachment.stencilLoadOp = 'load';
            delete depthStencilAttachment.stencilClearValue;
          }
        }
      }

      activePassColorFormats = colorFormats;
      activePassDepthFormat = depthFormat;
      activePassFormatSig = `${colorFormats.join(',')}|${depthFormat ?? 'none'}`;
      activePassWidth = targetW;
      activePassHeight = targetH;
      currentPipeline = null;
      boundBufId.fill(0);
      boundBufOff.fill(0);
      boundBufSize.fill(0);
      boundTexViewId.fill(0);
      boundTexSampId.fill(0);
      currentIndexBufId = 0;
      currentIndexFormat = 'uint32';

      activePass = ensureEncoder().beginRenderPass({
        label: label ?? 'MineWeb Pass',
        colorAttachments,
        depthStencilAttachment,
      });

      // Matches VulkanRenderPass.<init>: viewport is always full attachment size; renderArea restricts scissor/clear.
      activePass.setViewport(0, 0, targetW, targetH, 0, 1);
      activePassArea = { x: sx, y: sy, w: sw, h: sh };
      if (sw > 0 && sh > 0) {
        activePass.setScissorRect(sx, sy, sw, sh);
        if (canEmulatePartialClear) {
          const clampedDepth = Math.max(0, Math.min(1, Number.isFinite(depthClear) ? depthClear : 0));
          const clearPipe = ensureClearRectPipeline(
            firstColorFmt,
            depthFormat,
            depthHasStencil,
            anyColorClear,
            dClear,
            sClear && depthHasStencil,
          );
          const clearBg = getOrCreateClearRectBindGroup(
            firstClearColor[0],
            firstClearColor[1],
            firstClearColor[2],
            firstClearColor[3],
            clampedDepth,
          );
          activePass.setPipeline(clearPipe);
          if (sClear && depthHasStencil) {
            activePass.setStencilReference(stencilClear & 0xff);
          }
          activePass.setBindGroup(0, clearBg);
          activePass.draw(3, 1, 0, 0);
        }
      }
      return 1;
    },

    beginRenderPassFast(
      _lib,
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
      return methods.beginRenderPass(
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
      ) as number;
    },

    flushRenderPassCommands(_lib, cmdBuf: Int32Array, count: number) {
      if (!activePass || !cmdBuf) return;
      const pass = activePass;
      let idx = 0;
      let specPipe: SpecializedPipelineRec | null = null;
      let uniformDirty = true;
      let texUniformDirty = true;
      let quadIndexOverride = false;
      let scissorActive = false;

      const ensureBound = () => {
        if (
          !currentPipeline ||
          currentPipeline.invalid ||
          currentPipeline.vertEntry?.invalid ||
          currentPipeline.fragEntry?.invalid
        ) {
          return false;
        }
        const isStripTopo =
          currentPipeline.topology === TOPO_TRIANGLE_STRIP ||
          currentPipeline.topology === TOPO_DEBUG_LINE_STRIP;
        const curIdxFmt = currentIndexBufId > 0 ? currentIndexFormat : 'uint32';
        const stripMismatch =
          isStripTopo &&
          specPipe !== null &&
          specPipe.stripIndexFormat !== curIdxFmt;
        if (!specPipe || stripMismatch || (texUniformDirty && currentPipeline.hasTextureUniforms)) {
          const nextSpec = getOrCreateSpecializedPipeline(currentPipeline);
          texUniformDirty = false;
          if (nextSpec.invalid) {
            return false;
          }
          if (nextSpec !== specPipe) {
            specPipe = nextSpec;
            pass.setPipeline(specPipe.pipeline);
            if (currentPipeline.stencilEnabled) {
              pass.setStencilReference(currentPipeline.stencilRef);
            }
            uniformDirty = true;
          }
        }
        if (specPipe?.invalid) {
          return false;
        }
        if (uniformDirty && specPipe) {
          bindCurrentUniformGroup(currentPipeline, specPipe);
          uniformDirty = false;
        }
        return true;
      };

      while (idx < count) {
        const op = cmdBuf[idx++];
        switch (op) {
          case OP_SET_PIPELINE: {
            const pipeId = cmdBuf[idx++];
            if (currentPipeline?.id === pipeId && specPipe !== null) break;
            currentPipeline = pipelines.get(pipeId) ?? null;
            specPipe = null;
            uniformDirty = true;
            texUniformDirty = true;
            break;
          }
          case OP_SET_UNIFORM_BUF: {
            const slot = cmdBuf[idx++];
            const bufId = cmdBuf[idx++];
            const offLo = cmdBuf[idx++] >>> 0;
            const offHi = cmdBuf[idx++];
            const lenLo = cmdBuf[idx++] >>> 0;
            const lenHi = cmdBuf[idx++];
            const off = offLo + offHi * 4294967296;
            const len = lenLo + lenHi * 4294967296;
            if (bufId > 0) {
              const alignedOff = off & ~255;
              const bRec = buffers.get(bufId);
              const span = len > 0 ? Math.max(256, len) : (bRec ? bRec.size - alignedOff : 65536);
              markBufferUsed(bufId, alignedOff, alignedOff + span);
            }
            if (slot >= 0 && slot < MAX_UNIFORM_SLOTS) {
              if (boundBufId[slot] !== bufId || boundBufOff[slot] !== off || boundBufSize[slot] !== len) {
                boundBufId[slot] = bufId;
                boundBufOff[slot] = off;
                boundBufSize[slot] = len;
                uniformDirty = true;
              }
            }
            break;
          }
          case OP_SET_UNIFORM_TEX: {
            const slot = cmdBuf[idx++];
            const viewId = cmdBuf[idx++];
            const samplerId = cmdBuf[idx++];
            const viewRec = viewId ? textureViews.get(viewId) : undefined;
            if (viewRec) activeUsedTextures.add(viewRec.texId);
            if (slot >= 0 && slot < MAX_UNIFORM_SLOTS) {
              if (boundTexViewId[slot] !== viewId || boundTexSampId[slot] !== samplerId) {
                if (boundTexViewId[slot] !== viewId) texUniformDirty = true;
                boundTexViewId[slot] = viewId;
                boundTexSampId[slot] = samplerId;
                uniformDirty = true;
              }
            }
            break;
          }
          case OP_SET_UNIFORM_NULL: {
            const slot = cmdBuf[idx++];
            if (slot >= 0 && slot < MAX_UNIFORM_SLOTS) {
              if (boundBufId[slot] !== 0 || boundTexViewId[slot] !== 0 || boundTexSampId[slot] !== 0) {
                if (boundTexViewId[slot] !== 0) texUniformDirty = true;
                boundBufId[slot] = 0;
                boundBufOff[slot] = 0;
                boundBufSize[slot] = 0;
                boundTexViewId[slot] = 0;
                boundTexSampId[slot] = 0;
                uniformDirty = true;
              }
            }
            break;
          }
          case OP_SET_VERTEX_BUF: {
            const slot = cmdBuf[idx++];
            const bufId = cmdBuf[idx++];
            const offLo = cmdBuf[idx++] >>> 0;
            const offHi = cmdBuf[idx++];
            const lenLo = cmdBuf[idx++] >>> 0;
            const lenHi = cmdBuf[idx++];
            const bRec = buffers.get(bufId);
            if (bRec) {
              const rawOff = offLo + offHi * 4294967296;
              const offset = rawOff & ~3;
              const rawSize = lenLo + lenHi * 4294967296;
              if (offset >= 0 && offset < bRec.size) {
                const clampedSize = rawSize > 0 ? Math.min(rawSize, bRec.size - offset) : undefined;
                markBufferUsed(bufId, offset, offset + (clampedSize ?? (bRec.size - offset)));
                pass.setVertexBuffer(slot, bRec.gpuBuffer, offset, clampedSize);
              }
            }
            break;
          }
          case OP_SET_INDEX_BUF: {
            const bufId = cmdBuf[idx++];
            const idxTypeOrd = cmdBuf[idx++];
            const format: GPUIndexFormat = idxTypeOrd === 0 ? 'uint16' : 'uint32';
            if (currentIndexBufId === bufId && currentIndexFormat === format && !quadIndexOverride) {
              break;
            }
            const bRec = buffers.get(bufId);
            if (bRec) {
              markBufferUsed(bufId, 0, bRec.size);
              if (
                currentIndexFormat !== format &&
                currentPipeline &&
                (currentPipeline.topology === TOPO_TRIANGLE_STRIP || currentPipeline.topology === TOPO_DEBUG_LINE_STRIP)
              ) {
                specPipe = null;
              }
              currentIndexBufId = bufId;
              currentIndexFormat = format;
              quadIndexOverride = false;
              pass.setIndexBuffer(bRec.gpuBuffer, format);
            }
            break;
          }
          case OP_SET_VIEWPORT: {
            const x = cmdBuf[idx++];
            const y = cmdBuf[idx++];
            const w = cmdBuf[idx++];
            const h = cmdBuf[idx++];
            const vx = Math.max(0, Math.min(activePassWidth, x));
            const vy = Math.max(0, Math.min(activePassHeight, y));
            const vw = Math.max(0, Math.min(activePassWidth - vx, w));
            const vh = Math.max(0, Math.min(activePassHeight - vy, h));
            if (vw > 0 && vh > 0) {
              pass.setViewport(vx, vy, vw, vh, 0, 1);
            }
            break;
          }
          case OP_ENABLE_SCISSOR: {
            const x = cmdBuf[idx++];
            const y = cmdBuf[idx++];
            const w = cmdBuf[idx++];
            const h = cmdBuf[idx++];
            const x0 = Math.max(activePassArea.x, x);
            const y0 = Math.max(activePassArea.y, y);
            const x1 = Math.min(activePassArea.x + activePassArea.w, x + w);
            const y1 = Math.min(activePassArea.y + activePassArea.h, y + h);
            const cx = Math.max(0, Math.min(activePassWidth, x0));
            const cy = Math.max(0, Math.min(activePassHeight, y0));
            const cw = Math.max(0, Math.min(activePassWidth - cx, x1 - cx));
            const ch = Math.max(0, Math.min(activePassHeight - cy, y1 - cy));
            scissorActive = true;
            pass.setScissorRect(cx, cy, cw, ch);
            break;
          }
          case OP_DISABLE_SCISSOR: {
            if (scissorActive) {
              scissorActive = false;
              pass.setScissorRect(activePassArea.x, activePassArea.y, activePassArea.w, activePassArea.h);
            }
            break;
          }
          case OP_DRAW: {
            const vertexCount = cmdBuf[idx++];
            const instanceCount = cmdBuf[idx++];
            const firstVertex = cmdBuf[idx++];
            const firstInstance = cmdBuf[idx++];
            if (!ensureBound() || vertexCount <= 0 || instanceCount <= 0) break;
            if (currentPipeline!.topology === TOPO_QUADS) {
              const idxCount = Math.floor(vertexCount / 4) * 6;
              if (idxCount > 0) {
                pass.setIndexBuffer(ensureQuadIndexBuffer(firstVertex + vertexCount), 'uint32');
                quadIndexOverride = true;
                pass.drawIndexed(idxCount, instanceCount, 0, firstVertex, firstInstance);
                recordDrawStats(1, Math.floor(idxCount / 3) * instanceCount);
              }
            } else if (currentPipeline!.topology === TOPO_TRIANGLE_FAN) {
              const idxCount = Math.max(0, vertexCount - 2) * 3;
              if (idxCount > 0) {
                pass.setIndexBuffer(ensureFanIndexBuffer(vertexCount), 'uint32');
                quadIndexOverride = true;
                pass.drawIndexed(idxCount, instanceCount, 0, firstVertex, firstInstance);
                recordDrawStats(1, Math.floor(idxCount / 3) * instanceCount);
              }
            } else {
              pass.draw(vertexCount, instanceCount, firstVertex, firstInstance);
              recordDrawStats(1, Math.floor(vertexCount / 3) * instanceCount);
            }
            break;
          }
          case OP_DRAW_INDEXED: {
            const indexCount = cmdBuf[idx++];
            const instanceCount = cmdBuf[idx++];
            const firstIndex = cmdBuf[idx++];
            const baseVertex = cmdBuf[idx++];
            const firstInstance = cmdBuf[idx++];
            if (!ensureBound() || currentIndexBufId === 0 || indexCount <= 0 || instanceCount <= 0) break;
            if (quadIndexOverride) {
              const ib = buffers.get(currentIndexBufId);
              if (ib) pass.setIndexBuffer(ib.gpuBuffer, currentIndexFormat);
              quadIndexOverride = false;
            }
            pass.drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
            recordDrawStats(1, Math.floor(indexCount / 3) * instanceCount);
            break;
          }
          case OP_DRAW_INDIRECT: {
            const bufId = cmdBuf[idx++];
            const offLo = cmdBuf[idx++] >>> 0;
            const offHi = cmdBuf[idx++];
            const drawCount = cmdBuf[idx++];
            const bRec = buffers.get(bufId);
            if (!ensureBound() || !bRec || drawCount <= 0) break;
            const baseOff = offLo + offHi * 4294967296;
            markBufferUsed(bufId, baseOff, baseOff + drawCount * 16);
            for (let di = 0; di < drawCount; di++) {
              pass.drawIndirect(bRec.gpuBuffer, baseOff + di * 16);
            }
            recordDrawStats(drawCount, 0);
            break;
          }
          case OP_DRAW_INDEXED_INDIRECT: {
            const bufId = cmdBuf[idx++];
            const offLo = cmdBuf[idx++] >>> 0;
            const offHi = cmdBuf[idx++];
            const drawCount = cmdBuf[idx++];
            const bRec = buffers.get(bufId);
            if (!ensureBound() || currentIndexBufId === 0 || !bRec || drawCount <= 0) break;
            if (quadIndexOverride) {
              const ib = buffers.get(currentIndexBufId);
              if (ib) pass.setIndexBuffer(ib.gpuBuffer, currentIndexFormat);
              quadIndexOverride = false;
            }
            const baseOff = offLo + offHi * 4294967296;
            markBufferUsed(bufId, baseOff, baseOff + drawCount * 20);
            for (let di = 0; di < drawCount; di++) {
              pass.drawIndexedIndirect(bRec.gpuBuffer, baseOff + di * 20);
            }
            recordDrawStats(drawCount, 0);
            break;
          }
          case OP_PUSH_CONSTANTS: {
            const byteLen = cmdBuf[idx++];
            const words = cmdBuf[idx++];
            const clampedWords = Math.min(words, PUSH_CONST_SLICE_SIZE / 4);
            if (byteLen > 0) {
              if (pushConstCursor + PUSH_CONST_SLICE_SIZE > PUSH_CONST_RING_SIZE) {
                pushConstCursor = 0;
              }
              currentPushConstOffset = pushConstCursor;
              const wordBase = currentPushConstOffset >>> 2;
              for (let wi = 0; wi < clampedWords; wi++) {
                pushConstStagingU32[wordBase + wi] = cmdBuf[idx + wi] >>> 0;
              }
              pushConstCursor += PUSH_CONST_SLICE_SIZE;
              if (pushConstCursor > pushConstDirtyEnd) pushConstDirtyEnd = pushConstCursor;
              uniformDirty = true;
            }
            idx += words;
            break;
          }
          default:
            idx = count;
            break;
        }
      }
    },

    endRenderPass() {
      if (activePass) {
        activePass.end();
        activePass = null;
      }
    },

    submitEncoder(): number {
      flushSubmit();
      return 1;
    },

    pollCompletedReadbacks(_lib, outCallbackIds: Int32Array, maxOut: number): number {
      const n = Math.min(maxOut, completedCallbackIds.length);
      for (let i = 0; i < n; i++) {
        outCallbackIds[i] = completedCallbackIds.shift()!;
      }
      return n;
    },

    configureSurface(_lib, width: number, height: number) {
      const canvas = host.canvas;
      if (width > 0 && height > 0 && (canvas.width !== width || canvas.height !== height)) {
        canvas.width = width;
        canvas.height = height;
        host.inputBridge?.setCanvasBufferSize(width, height);
      }
      const s = session();
      s.context.configure({
        device: s.device,
        format: s.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
        alphaMode: 'opaque',
      });
    },

    blitSurfaceFromTexture(_lib, srcViewId: number) {
      const srcView = textureViews.get(srcViewId);
      if (!srcView) return;
      activeUsedTextures.add(srcView.texId);
      if (activePass) {
        activePass.end();
        activePass = null;
      }
      const s = session();
      const swapView = s.context.getCurrentTexture().createView();
      const { layout, pipeline, sampler } = ensureBlitPipeline();
      let bg = blitBgCache.get(srcView.gpuView);
      if (!bg) {
        bg = s.device.createBindGroup({
          label: 'MineWeb BlitBG',
          layout,
          entries: [
            { binding: 0, resource: srcView.gpuView },
            { binding: 1, resource: sampler },
          ],
        });
        blitBgCache.set(srcView.gpuView, bg);
      }
      const pass = ensureEncoder().beginRenderPass({
        label: 'MineWeb SurfaceBlit',
        colorAttachments: [{ view: swapView, loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bg);
      pass.draw(3, 1, 0, 0);
      pass.end();
      flushSubmit();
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
      frameCount++;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsed = now - lastFpsAt;
      const g = globalThis as unknown as { __mwWebGpuErrors?: number };
      if (elapsed >= 500) {
        currentFps = Math.max(1, Math.round((frameCount * 1000) / elapsed));
        frameCount = 0;
        lastFpsAt = now;
        host.onStats?.({
          fps: currentFps,
          drawCalls,
          triangles,
          shaderCount: shaderModules.size,
          textureCount: textures.size,
          bufferCount: buffers.size,
          lastGlError: g.__mwWebGpuErrors ?? 0,
        });
        maybeReportDiagnostics();
      }

      const frameTris = Math.max(0, triangles - lastPresentTris);
      lastPresentTris = triangles;
      maybeFinishWorldLoading(frameTris);

      const worldLoading = options?.isWorldLoading
        ? options.isWorldLoading()
        : Boolean((globalThis as unknown as { __mwIsWorldLoading?: boolean }).__mwIsWorldLoading);
      const pageVisible = options?.isVisible
        ? options.isVisible()
        : host.inputBridge
          ? host.inputBridge.getMetrics().visible
          : typeof document !== 'undefined' && document.visibilityState === 'visible';

      if (worldLoading) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 65);
        });
      } else if (pageVisible && now - lastPresentAt < 13) {
        if (rafSupported) {
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(fallbackTimer);
              resolve();
            };
            const fallbackTimer = setTimeout(finish, 20);
            try {
              requestAnimationFrame(() => finish());
            } catch {
              rafSupported = false;
              finish();
            }
          });
        } else {
          const waitMs = Math.max(1, Math.round(16 - (now - lastPresentAt)));
          await new Promise<void>((resolve) => {
            setTimeout(resolve, waitMs);
          });
        }
      } else if (pageVisible) {
        await fastYieldMacrotask();
      } else {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 16);
        });
      }
      setWantRender?.(true);
      lastPresentAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      options?.onPresentComplete?.(frameTris);
      void lastSubmitAt;
      return true;
    },

    createQueryPool(_lib, size: number): number {
      const count = Math.max(1, size | 0);
      const id = allocId();
      const d = dev();
      let querySet: GPUQuerySet | null = null;
      let resolveBuf: GPUBuffer | null = null;
      let readbackBuf: GPUBuffer | null = null;
      if (d.features.has('timestamp-query') && typeof d.createQuerySet === 'function') {
        try {
          querySet = d.createQuerySet({ label: `MineWeb QP#${id}`, type: 'timestamp', count });
          resolveBuf = d.createBuffer({
            label: `MineWeb QPResolve#${id}`,
            size: count * 8,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
          });
          readbackBuf = d.createBuffer({
            label: `MineWeb QPReadback#${id}`,
            size: count * 8,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
          });
        } catch {
          querySet?.destroy();
          resolveBuf?.destroy();
          readbackBuf?.destroy();
          querySet = null;
          resolveBuf = null;
          readbackBuf = null;
        }
      }
      queryPools.set(id, {
        id,
        size: count,
        querySet,
        resolveBuf,
        readbackBuf,
        values: new BigInt64Array(count),
        valid: new Uint8Array(count),
        dirtyStart: count,
        dirtyEnd: 0,
        mappingInFlight: false,
      });
      return id;
    },

    destroyQueryPool(_lib, poolId: number) {
      const qp = queryPools.get(poolId);
      if (!qp) return;
      queryPools.delete(poolId);
      if (qp.querySet) qp.querySet.destroy();
      if (qp.resolveBuf) pendingDestroyBuffers.push(qp.resolveBuf);
      if (qp.readbackBuf) pendingDestroyBuffers.push(qp.readbackBuf);
      qp.readbackBuf = null;
    },

    writeTimestamp(_lib, poolId: number, index: number) {
      const qp = queryPools.get(poolId);
      if (!qp || index < 0 || index >= qp.size) return;
      const enc = ensureEncoder();
      if (qp.querySet && !activePass && typeof enc.writeTimestamp === 'function') {
        try {
          enc.writeTimestamp(qp.querySet, index);
          if (index < qp.dirtyStart) qp.dirtyStart = index;
          if (index + 1 > qp.dirtyEnd) qp.dirtyEnd = index + 1;
          return;
        } catch {
          // Fall back to high-res monotonic clock below.
        }
      }
      const ns = BigInt(Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) * 1_000_000));
      qp.values[index] = ns;
      qp.valid[index] = 1;
      options?.onQueryPoolData?.(qp.id, new BigInt64Array(qp.values), new Uint8Array(qp.valid));
    },

    readQueryPool(_lib, poolId: number, start: number, count: number, outLo: Int32Array, outHi: Int32Array, outValid: Int32Array) {
      const qp = queryPools.get(poolId);
      if (!qp || !outLo || !outHi || !outValid) return;
      const n = Math.min(count, qp.size - start, outLo.length, outHi.length, outValid.length);
      for (let i = 0; i < n; i++) {
        const idx = start + i;
        if (idx >= 0 && qp.valid[idx]) {
          const v = qp.values[idx];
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
  );

  return {
    natives,
    setForcedNextId(id: number | null) {
      forcedNextId = id;
    },
    flushSubmit,
  };
}
