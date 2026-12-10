import { asLongNumber, type MineWebCanvasHost, type NativeRegistry } from './contracts';

type Long = bigint | number;

const TEXTURE_BUFFER = 0x8c2a;
const PROXY_TEXTURE_2D = 0x8064;
const INFO_LOG_LENGTH = 0x8b84;
const TBO_WIDTH = 1024;
const HOST_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const slabInt32Views = new WeakMap<ArrayBufferLike, Int32Array>();
const BITCAST_I32 = new Int32Array(2);
const BITCAST_F32 = new Float32Array(BITCAST_I32.buffer);
const BITCAST_F64 = new Float64Array(BITCAST_I32.buffer);
const VALID_WEBGL2_CAPS = new Set<number>([
  0x0be2, // BLEND
  0x0b44, // CULL_FACE
  0x0b71, // DEPTH_TEST
  0x0bd0, // DITHER
  0x8037, // POLYGON_OFFSET_FILL
  0x809e, // SAMPLE_ALPHA_TO_COVERAGE
  0x80a0, // SAMPLE_COVERAGE
  0x0c11, // SCISSOR_TEST
  0x0b90, // STENCIL_TEST
  0x8c89, // RASTERIZER_DISCARD
]);

class Handles<T> {
  readonly objects = new Map<number, T>();
  private next = 1;

  add(object: T | null): number {
    if (object === null) return 0;
    const id = this.next++;
    this.objects.set(id, object);
    return id;
  }

  get(id: number): T | null {
    return this.objects.get(id) ?? null;
  }

  delete(id: number, dispose: (object: T) => void): void {
    const object = this.get(id);
    if (object === null) return;
    dispose(object);
    this.objects.delete(id);
  }
}

interface BufferState {
  object: WebGLBuffer;
  shadow: Uint8Array<ArrayBuffer> | null;
  byteLength: number;
  revision: number;
  kind: 'unknown' | 'element' | 'other';
  usedAsTbo: boolean;
  hasGpuData: boolean;
  dirtyStart: number;
  dirtyEnd: number;
  lastTboUploadRev: number;
}

interface AttributePointer {
  buffer: BufferState;
  size: number;
  type: number;
  normalized: boolean;
  stride: number;
  offset: number;
  integer: boolean;
}

interface VertexAttribute {
  enabled: boolean;
  divisor: number;
  pointer?: AttributePointer;
}

interface VertexArrayState {
  object: WebGLVertexArrayObject | null;
  elements: BufferState | null;
  attributes: Map<number, VertexAttribute>;
}

interface TextureLevel {
  width: number;
  height: number;
  internalFormat: number;
}

interface TextureBuffer {
  buffer: BufferState;
  internalFormat: number;
  uploadedRevision: number;
  padded?: Uint8Array<ArrayBuffer>;
  uploadedHeight?: number;
}

interface TextureState {
  object: WebGLTexture;
  levels: Map<string, TextureLevel>;
  buffer?: TextureBuffer;
}

interface ProgramState {
  object: WebGLProgram;
  locations: Map<string, number>;
  deleted: boolean;
}

interface QueryState {
  object: WebGLQuery;
  timestamp?: number;
}

interface TimerQueryExtension {
  queryCounterEXT?: (query: WebGLQuery, target: number) => void;
  TIMESTAMP_EXT: number;
  QUERY_COUNTER_BITS_EXT: number;
}

interface BaseVertexExtension {
  drawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number, count: number, type: number, offset: number,
    instanceCount: number, baseVertex: number, baseInstance: number,
  ): void;
}

interface MultiBaseVertexExtension {
  multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
    mode: number, counts: Int32Array, countsOffset: number, type: number,
    offsets: Int32Array, offsetsOffset: number, instances: Int32Array, instancesOffset: number,
    vertices: Int32Array, verticesOffset: number, baseInstances: Uint32Array,
    baseInstancesOffset: number, drawCount: number,
  ): void;
}

interface MultiDrawExtension {
  multiDrawArraysWEBGL(
    mode: number, firsts: Int32Array, firstsOffset: number,
    counts: Int32Array, countsOffset: number, drawCount: number,
  ): void;
}

interface IndexedDrawBuffersExtension {
  colorMaskiOES(index: number, r: boolean, g: boolean, b: boolean, a: boolean): void;
  enableiOES(cap: number, index: number): void;
  disableiOES(cap: number, index: number): void;
}

function makeVertexArray(object: WebGLVertexArrayObject | null): VertexArrayState {
  return { object, elements: null, attributes: new Map() };
}

interface PixelArrayConstructor {
  readonly BYTES_PER_ELEMENT: number;
  new(buffer: ArrayBufferLike, byteOffset?: number, length?: number): ArrayBufferView<ArrayBufferLike>;
}

function pixelArrayType(type: number): PixelArrayConstructor {
  switch (type) {
    case 0x1400: return Int8Array; // BYTE
    case 0x1402: return Int16Array;
    case 0x1403: // UNSIGNED_SHORT
    case 0x140b: // HALF_FLOAT
    case 0x8033: // UNSIGNED_SHORT_4_4_4_4
    case 0x8034: // UNSIGNED_SHORT_5_5_5_1
    case 0x8363: // UNSIGNED_SHORT_5_6_5
      return Uint16Array;
    case 0x1404: return Int32Array;
    case 0x1406: return Float32Array;
    case 0x1405: // UNSIGNED_INT
    case 0x8368: // UNSIGNED_INT_2_10_10_10_REV
    case 0x84fa: // UNSIGNED_INT_24_8
    case 0x8c3b: // UNSIGNED_INT_10F_11F_11F_REV
    case 0x8c3e: // UNSIGNED_INT_5_9_9_9_REV
      return Uint32Array;
    default: return Uint8Array;
  }
}

function pixelView(slab: Int8Array, offset: number, type: number, length = slab.byteLength - offset) {
  const kind = pixelArrayType(type);
  const bytesPerElement = kind.BYTES_PER_ELEMENT;
  const elements = Math.floor(length / bytesPerElement);
  const start = slab.byteOffset + offset;
  if (start % bytesPerElement === 0) return { view: new kind(slab.buffer, start, elements) };

  // Java may pass a subrange with an offset unaligned for JS's typed array constructors.
  const bytes = new Uint8Array(slab.buffer, start, elements * bytesPerElement);
  const aligned = bytes.slice();
  return { view: new kind(aligned.buffer), copyBack: () => bytes.set(aligned) };
}

function naturalStride(size: number, type: number): number {
  switch (type) {
    case 0x1400:
    case 0x1401: return size;
    case 0x1402:
    case 0x1403:
    case 0x140b: return size * 2;
    case 0x8368:
    case 0x8d9f: return 4; // Packed 2_10_10_10 types.
    default: return size * 4;
  }
}

function statusNumber(value: unknown): number {
  return typeof value === 'number' ? value : value === true ? 1 : 0;
}

function signedIndex(value: number): number {
  return value | 0;
}

export function createGlNatives(host: MineWebCanvasHost): NativeRegistry {
  // SDL can create the context after cheerpjInit has installed the natives.
  let context: WebGL2RenderingContext | undefined;
  let glErrorDirty = true;
  let hasBaseVertexExt: boolean | null = null;
  function gl(): WebGL2RenderingContext {
    if (!context) {
      const ctx = host.getGl();
      if (!ctx) {
        throw new Error('WebGL2 context is unavailable (WebGPU backend active).');
      }
      context = ctx;
      // Floating-point color attachments and blending are used by the OIT passes.
      context.getExtension('EXT_color_buffer_float');
      context.getExtension('EXT_float_blend');
      context.getExtension('KHR_parallel_shader_compile');
    }
    glErrorDirty = true;
    return context;
  }

  const buffers = new Handles<BufferState>();
  const textures = new Handles<TextureState>();
  const vaos = new Handles<VertexArrayState>();
  const fbos = new Handles<WebGLFramebuffer>();
  const samplers = new Handles<WebGLSampler>();
  const programs = new Handles<ProgramState>();
  const shaders = new Handles<WebGLShader>();
  const queries = new Handles<QueryState>();
  const syncs = new Handles<WebGLSync>();
  const uniformLocations = new Handles<WebGLUniformLocation>();

  const defaultVao = makeVertexArray(null);
  let vao = defaultVao;
  const boundBuffers = new Map<number, BufferState | null>();
  const boundTextures = new Map<number, Map<number, TextureState | null>>();
  const boundTextureBuffers = new Map<number, TextureState>();
  const proxyLevels = new Map<number, TextureLevel>();
  let activeTexture = 0x84c0; // TEXTURE0
  let currentProgram: ProgramState | null = null;
  let boundDrawFbo: WebGLFramebuffer | null = null;
  let boundReadFbo: WebGLFramebuffer | null = null;
  const pixelStore = new Map<number, number>([[0x0cf5, 4], [0x0d05, 4]]);
  const extensions = new Map<string, unknown>();
  let rebasedElements: WebGLBuffer | null = null;
  let drawCalls = 0;
  let triangles = 0;
  let lastGlError = 0;
  let lastStatsFlushMs = 0;
  let loggedGlErrorCount = 0;
  let scratchOffsets = new Int32Array(256);
  let scratchCounts = new Int32Array(256);
  let scratchBaseVertices = new Int32Array(256);
  let scratchInstances = new Int32Array(256).fill(1);
  let scratchBaseInstances = new Uint32Array(256);

  function ensureMultiDrawScratch(count: number): void {
    if (count <= scratchOffsets.length) return;
    let cap = scratchOffsets.length;
    while (cap < count) cap *= 2;
    scratchOffsets = new Int32Array(cap);
    scratchCounts = new Int32Array(cap);
    scratchBaseVertices = new Int32Array(cap);
    scratchInstances = new Int32Array(cap).fill(1);
    scratchBaseInstances = new Uint32Array(cap);
  }

  function getAlignedInt32View(slab: Int8Array): Int32Array | null {
    let view = slabInt32Views.get(slab.buffer);
    if (view === undefined) {
      if ((slab.buffer.byteLength & 3) !== 0) return null;
      view = new Int32Array(slab.buffer);
      slabInt32Views.set(slab.buffer, view);
    }
    return view;
  }

  function readInt32Slice(
    slab: Int8Array,
    offset: number,
    count: number,
    littleEndian: boolean,
    fallback: Int32Array,
  ): { array: Int32Array; start: number } {
    const byteStart = slab.byteOffset + offset;
    if (littleEndian === HOST_LITTLE_ENDIAN && (byteStart & 3) === 0) {
      const view = getAlignedInt32View(slab);
      if (view !== null) {
        return { array: view, start: byteStart >>> 2 };
      }
    }
    const dv = new DataView(slab.buffer, byteStart, count * 4);
    for (let i = 0; i < count; i++) {
      fallback[i] = dv.getInt32(i * 4, littleEndian);
    }
    return { array: fallback, start: 0 };
  }

  function shouldKeepShadow(target: number, buffer: BufferState, _byteLength: number): boolean {
    const ctx = gl();
    if (buffer.shadow !== null) return true;
    if (target === ctx.ARRAY_BUFFER && buffer.kind !== 'element' && !buffer.usedAsTbo) {
      return false;
    }
    if (target === ctx.ELEMENT_ARRAY_BUFFER && !buffer.usedAsTbo && supportsBaseVertex()) {
      return false;
    }
    return true;
  }

  function markBufferDirty(buffer: BufferState, start: number, end: number): void {
    const s = Math.max(0, start);
    const e = Math.max(s, end);
    if (buffer.revision === buffer.lastTboUploadRev) {
      buffer.dirtyStart = s;
      buffer.dirtyEnd = e;
    } else {
      buffer.dirtyStart = Math.min(buffer.dirtyStart, s);
      buffer.dirtyEnd = Math.max(buffer.dirtyEnd, e);
    }
  }

  function ensureShadow(buffer: BufferState): Uint8Array<ArrayBuffer> {
    if (!buffer.shadow || buffer.shadow.byteLength !== buffer.byteLength) {
      const next = new Uint8Array(Math.max(0, buffer.byteLength));
      if (buffer.shadow && buffer.shadow.byteLength > 0) {
        next.set(buffer.shadow.subarray(0, Math.min(next.byteLength, buffer.shadow.byteLength)));
      }
      buffer.shadow = next;
    }
    return buffer.shadow;
  }

  function estimateTriangles(mode: number, count: number, instances = 1): number {
    const inst = Math.max(0, instances | 0);
    const verts = Math.max(0, count | 0);
    if (inst === 0 || verts === 0) return 0;
    if (mode === 0x0000 || mode === 0x0001 || mode === 0x0002 || mode === 0x0003) return 0;
    if (mode === 0x0005 || mode === 0x0006) return Math.max(0, verts - 2) * inst;
    return Math.floor(verts / 3) * inst;
  }

  function emitStats(force = false): void {
    if (!host.onStats) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - lastStatsFlushMs < 250) return;
    lastStatsFlushMs = now;
    host.onStats({
      drawCalls,
      triangles,
      shaderCount: programs.objects.size || shaders.objects.size,
      textureCount: textures.objects.size,
      bufferCount: buffers.objects.size,
      lastGlError,
    });
  }

  function addTriangles(delta: number): void {
    triangles += delta;
    (globalThis as unknown as { __mwTotalTris?: number }).__mwTotalTris = triangles;
  }

  function recordDraw(mode: number, count: number, instances = 1, calls = 1): void {
    const first = drawCalls === 0;
    drawCalls += Math.max(0, calls | 0);
    addTriangles(estimateTriangles(mode, count, instances));
    emitStats(first);
  }

  function extension<T>(name: string): T | null {
    if (!extensions.has(name)) extensions.set(name, gl().getExtension(name));
    return extensions.get(name) as T | null;
  }

  function supportsBaseVertex(): boolean {
    if (hasBaseVertexExt === null) {
      hasBaseVertexExt = extension('WEBGL_draw_instanced_base_vertex_base_instance') !== null;
    }
    return hasBaseVertexExt;
  }

  function bufferAt(target: number): BufferState | null {
    return target === gl().ELEMENT_ARRAY_BUFFER ? vao.elements : boundBuffers.get(target) ?? null;
  }

  function promoteBufferToTbo(buffer: BufferState): void {
    buffer.usedAsTbo = true;
    if (!buffer.shadow && buffer.hasGpuData && buffer.byteLength > 0) {
      const ctx = gl();
      const copy = ctx.COPY_READ_BUFFER;
      ctx.bindBuffer(copy, buffer.object);
      try {
        ctx.getBufferSubData(copy, 0, ensureShadow(buffer));
      } finally {
        ctx.bindBuffer(copy, bufferAt(copy)?.object ?? null);
      }
    }
  }

  function tagBufferKind(buffer: BufferState | null, target: number): void {
    if (!buffer) return;
    if (target === TEXTURE_BUFFER) {
      promoteBufferToTbo(buffer);
    }
    if (buffer.kind !== 'unknown') return;
    const ctx = gl();
    if (target === ctx.ELEMENT_ARRAY_BUFFER) {
      buffer.kind = 'element';
    } else if (target !== ctx.COPY_READ_BUFFER && target !== ctx.COPY_WRITE_BUFFER) {
      buffer.kind = 'other';
    }
  }

  function withBufferTarget(target: number, run: (webglTarget: number) => void): void {
    if (target !== TEXTURE_BUFFER) {
      run(target);
      return;
    }
    const copy = gl().COPY_WRITE_BUFFER;
    gl().bindBuffer(copy, bufferAt(target)?.object ?? null);
    try {
      run(copy);
    } finally {
      gl().bindBuffer(copy, bufferAt(copy)?.object ?? null);
    }
  }

  function updateBuffer(target: number, offset: Long, slab: Int8Array, slabOffset: number, length: number) {
    const dst = asLongNumber(offset);
    const data = new Uint8Array(slab.buffer, slab.byteOffset + slabOffset, length);
    withBufferTarget(target, webglTarget => gl().bufferSubData(webglTarget, dst, data));
    const buffer = bufferAt(target);
    if (buffer) {
      buffer.hasGpuData = true;
      if (dst >= 0 && dst + length <= buffer.byteLength) {
        if (shouldKeepShadow(target, buffer, buffer.byteLength)) {
          ensureShadow(buffer).set(data, dst);
        }
        markBufferDirty(buffer, dst, dst + length);
        buffer.revision++;
      }
    }
  }

  function textureBindingTarget(target: number): number {
    return target >= 0x8515 && target <= 0x851a ? gl().TEXTURE_CUBE_MAP : target;
  }

  function textureAt(target: number): TextureState | null {
    return boundTextures.get(activeTexture)?.get(textureBindingTarget(target)) ?? null;
  }

  function tboFormatSpec(
    ctx: WebGL2RenderingContext,
    internalFormat: number,
  ): { format: number; type: number; bytesPerTexel: number } {
    switch (internalFormat) {
      case ctx.R8I: return { format: ctx.RED_INTEGER, type: ctx.BYTE, bytesPerTexel: 1 };
      case ctx.R8UI: return { format: ctx.RED_INTEGER, type: ctx.UNSIGNED_BYTE, bytesPerTexel: 1 };
      case ctx.R16I: return { format: ctx.RED_INTEGER, type: ctx.SHORT, bytesPerTexel: 2 };
      case ctx.R16UI: return { format: ctx.RED_INTEGER, type: ctx.UNSIGNED_SHORT, bytesPerTexel: 2 };
      case ctx.R32I: return { format: ctx.RED_INTEGER, type: ctx.INT, bytesPerTexel: 4 };
      case ctx.R32UI: return { format: ctx.RED_INTEGER, type: ctx.UNSIGNED_INT, bytesPerTexel: 4 };
      case ctx.R32F: return { format: ctx.RED, type: ctx.FLOAT, bytesPerTexel: 4 };
      case ctx.R8: return { format: ctx.RED, type: ctx.UNSIGNED_BYTE, bytesPerTexel: 1 };
      case ctx.RG8: return { format: ctx.RG, type: ctx.UNSIGNED_BYTE, bytesPerTexel: 2 };
      case ctx.RGBA32F: return { format: ctx.RGBA, type: ctx.FLOAT, bytesPerTexel: 16 };
      case ctx.RGBA16F: return { format: ctx.RGBA, type: ctx.HALF_FLOAT, bytesPerTexel: 8 };
      case ctx.RGBA8I: return { format: ctx.RGBA_INTEGER, type: ctx.BYTE, bytesPerTexel: 4 };
      case ctx.RGBA8UI: return { format: ctx.RGBA_INTEGER, type: ctx.UNSIGNED_BYTE, bytesPerTexel: 4 };
      default: return { format: ctx.RGBA, type: ctx.UNSIGNED_BYTE, bytesPerTexel: 4 };
    }
  }

  function withoutUnpackBuffer(ctx: WebGL2RenderingContext, run: () => void): void {
    const unpackBuffer = bufferAt(ctx.PIXEL_UNPACK_BUFFER);
    if (unpackBuffer) ctx.bindBuffer(ctx.PIXEL_UNPACK_BUFFER, null);
    try {
      run();
    } finally {
      if (unpackBuffer) ctx.bindBuffer(ctx.PIXEL_UNPACK_BUFFER, unpackBuffer.object);
    }
  }

  function uploadTextureBuffer(texture: TextureState): void {
    const binding = texture.buffer;
    if (!binding || binding.uploadedRevision === binding.buffer.revision) return;

    const ctx = gl();
    const { internalFormat, buffer } = binding;
    const shadow = ensureShadow(buffer);
    const { format, type, bytesPerTexel } = tboFormatSpec(ctx, internalFormat);
    const rowBytes = TBO_WIDTH * bytesPerTexel;
    const height = Math.max(1, Math.ceil(shadow.length / rowBytes));
    const totalBytes = height * rowBytes;
    const canPartial =
      binding.uploadedHeight === height &&
      binding.uploadedRevision === buffer.lastTboUploadRev &&
      buffer.dirtyStart < buffer.dirtyEnd &&
      binding.padded !== undefined &&
      binding.padded.byteLength === totalBytes;

    // TBO rows have their own packing, independent of the caller's pixel unpack state.
    const unpackStates: [number, number][] = [
      [ctx.UNPACK_ALIGNMENT, 1],
      [ctx.UNPACK_ROW_LENGTH, 0],
      [ctx.UNPACK_SKIP_PIXELS, 0],
      [ctx.UNPACK_SKIP_ROWS, 0],
    ];
    const restoreStates: [number, number][] = [];
    withoutUnpackBuffer(ctx, () => {
      try {
        for (const [pname, desired] of unpackStates) {
          const prev = pixelStore.get(pname) ?? (pname === ctx.UNPACK_ALIGNMENT ? 4 : 0);
          if (prev !== desired) {
            ctx.pixelStorei(pname, desired);
            restoreStates.push([pname, prev]);
          }
        }
        const ArrayCtor = pixelArrayType(type);
        if (canPartial) {
          const padded = binding.padded!;
          const startRow = Math.max(0, Math.floor(buffer.dirtyStart / rowBytes));
          const endRow = Math.min(height, Math.ceil(buffer.dirtyEnd / rowBytes));
          if (endRow > startRow) {
            const byteStart = startRow * rowBytes;
            const byteEnd = Math.min(shadow.length, endRow * rowBytes);
            const paddedEnd = endRow * rowBytes;
            if (byteEnd > byteStart) {
              padded.set(shadow.subarray(byteStart, byteEnd), byteStart);
            }
            if (byteEnd < paddedEnd) {
              padded.fill(0, Math.max(byteStart, byteEnd), paddedEnd);
            }
            const view =
              ArrayCtor === Uint8Array
                ? padded.subarray(byteStart, paddedEnd)
                : new ArrayCtor(padded.buffer, byteStart, (paddedEnd - byteStart) / ArrayCtor.BYTES_PER_ELEMENT);
            ctx.texSubImage2D(ctx.TEXTURE_2D, 0, 0, startRow, TBO_WIDTH, endRow - startRow, format, type, view);
          }
        } else {
          let padded = binding.padded;
          if (!padded || padded.byteLength !== totalBytes) {
            padded = new Uint8Array(totalBytes);
            binding.padded = padded;
          } else if (shadow.length < totalBytes) {
            padded.fill(0, shadow.length, totalBytes);
          }
          padded.set(shadow);
          const data = ArrayCtor === Uint8Array ? padded : new ArrayCtor(padded.buffer);
          if (binding.uploadedHeight === height) {
            ctx.texSubImage2D(ctx.TEXTURE_2D, 0, 0, 0, TBO_WIDTH, height, format, type, data);
          } else {
            ctx.texImage2D(ctx.TEXTURE_2D, 0, internalFormat, TBO_WIDTH, height, 0, format, type, data);
            ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MIN_FILTER, ctx.NEAREST);
            ctx.texParameteri(ctx.TEXTURE_2D, ctx.TEXTURE_MAG_FILTER, ctx.NEAREST);
            binding.uploadedHeight = height;
          }
        }
        texture.levels.set(`${TEXTURE_BUFFER}:0`, { width: TBO_WIDTH, height, internalFormat });
        binding.uploadedRevision = buffer.revision;
        buffer.lastTboUploadRev = buffer.revision;
        buffer.dirtyStart = Number.POSITIVE_INFINITY;
        buffer.dirtyEnd = 0;
      } finally {
        for (const [pname, prev] of restoreStates) {
          ctx.pixelStorei(pname, prev);
        }
      }
    });
  }

  function flushTextureBuffers(): void {
    if (boundTextureBuffers.size === 0) return;
    let switched = false;
    for (const [unit, texture] of boundTextureBuffers) {
      const binding = texture.buffer;
      if (!binding || binding.uploadedRevision === binding.buffer.revision) continue;
      gl().activeTexture(unit);
      gl().bindTexture(gl().TEXTURE_2D, texture.object);
      uploadTextureBuffer(texture);
      switched = true;
    }
    if (switched) gl().activeTexture(activeTexture);
  }

  function getAttribute(index: number): VertexAttribute {
    let attribute = vao.attributes.get(index);
    if (!attribute) {
      attribute = { enabled: false, divisor: 0 };
      vao.attributes.set(index, attribute);
    }
    return attribute;
  }

  function applyPointer(index: number, pointer: AttributePointer, offset: number): void {
    const { size, type, stride, integer, normalized } = pointer;
    if (integer) gl().vertexAttribIPointer(index, size, type, stride, offset);
    else gl().vertexAttribPointer(index, size, type, normalized, stride, offset);
  }

  function recordPointer(
    index: number, size: number, type: number, normalized: boolean, stride: number,
    offset: Long, integer: boolean,
  ): void {
    const buffer = bufferAt(gl().ARRAY_BUFFER);
    const byteOffset = asLongNumber(offset);
    if (!buffer) {
      // Let WebGL report its usual error for a pointer without a bound buffer.
      if (integer) gl().vertexAttribIPointer(index, size, type, stride, byteOffset);
      else gl().vertexAttribPointer(index, size, type, normalized, stride, byteOffset);
      return;
    }
    const pointer = { buffer, size, type, normalized, stride, offset: byteOffset, integer };
    getAttribute(index).pointer = pointer;
    applyPointer(index, pointer, byteOffset);
  }

  function drawElementsBaseVertex(
    mode: number, count: number, type: number, offset: number, instances: number, baseVertex: number,
  ): void {
    const ctx = gl();
    if (baseVertex === 0) {
      ctx.drawElementsInstanced(mode, count, type, offset, instances);
      return;
    }
    const ext = extension<BaseVertexExtension>('WEBGL_draw_instanced_base_vertex_base_instance');
    if (ext) {
      ext.drawElementsInstancedBaseVertexBaseInstanceWEBGL(mode, count, type, offset, instances, baseVertex, 0);
      return;
    }

    const attributes: { index: number; pointer: AttributePointer; offset: number }[] = [];
    for (const [index, { enabled, divisor, pointer }] of vao.attributes) {
      if (!enabled || divisor !== 0 || !pointer) continue;
      const stride = pointer.stride || naturalStride(pointer.size, pointer.type);
      const adjustedOffset = pointer.offset + baseVertex * stride;
      if (adjustedOffset < 0) {
        // WebGL forbids negative attribute byte offsets even if the effective
        // vertex index is valid. Adjust the indices and keep the VAO pointers.
        drawWithRebasedElements(mode, count, type, offset, instances, baseVertex);
        return;
      }
      attributes.push({ index, pointer, offset: adjustedOffset });
    }
    const arrayBuffer = bufferAt(ctx.ARRAY_BUFFER);
    try {
      for (const { index, pointer, offset } of attributes) {
        ctx.bindBuffer(ctx.ARRAY_BUFFER, pointer.buffer.object);
        applyPointer(index, pointer, offset);
      }
      ctx.drawElementsInstanced(mode, count, type, offset, instances);
    } finally {
      for (const { index, pointer } of attributes) {
        ctx.bindBuffer(ctx.ARRAY_BUFFER, pointer.buffer.object);
        applyPointer(index, pointer, pointer.offset);
      }
      ctx.bindBuffer(ctx.ARRAY_BUFFER, arrayBuffer?.object ?? null);
    }
  }

  function drawWithRebasedElements(
    mode: number, count: number, type: number, offset: number, instances: number, baseVertex: number,
  ): void {
    const ctx = gl();
    const elements = vao.elements;
    const kind = type === ctx.UNSIGNED_BYTE ? Uint8Array
      : type === ctx.UNSIGNED_SHORT ? Uint16Array : type === ctx.UNSIGNED_INT ? Uint32Array : null;
    const step = kind?.BYTES_PER_ELEMENT ?? 1;
    if (!elements || !elements.shadow || !kind || count < 0 || offset < 0 || offset % step !== 0 ||
        offset + count * step > elements.shadow.length) {
      ctx.drawElementsInstanced(mode, count, type, offset, instances);
      return;
    }
    const data = new kind(elements.shadow.buffer, offset, count);
    const restart = 2 ** (step * 8) - 1;
    const indices = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const value = data[i];
      indices[i] = value === restart ? 0xffffffff : value + baseVertex;
    }
    rebasedElements ??= ctx.createBuffer();
    if (!rebasedElements) return;
    try {
      ctx.bindBuffer(ctx.ELEMENT_ARRAY_BUFFER, rebasedElements);
      ctx.bufferData(ctx.ELEMENT_ARRAY_BUFFER, indices, ctx.STREAM_DRAW);
      ctx.drawElementsInstanced(mode, count, ctx.UNSIGNED_INT, 0, instances);
    } finally {
      ctx.bindBuffer(ctx.ELEMENT_ARRAY_BUFFER, elements.object);
    }
  }

  function unlinkBufferFromVao(state: VertexArrayState, buffer: BufferState): void {
    if (state.elements === buffer) state.elements = null;
    for (const attribute of state.attributes.values()) {
      if (attribute.pointer?.buffer === buffer) delete attribute.pointer;
    }
  }

  function deleteBuffer(id: number): void {
    buffers.delete(id, buffer => {
      gl().deleteBuffer(buffer.object);
      for (const [target, bound] of boundBuffers) {
        if (bound === buffer) boundBuffers.delete(target);
      }
      unlinkBufferFromVao(defaultVao, buffer);
      for (const state of vaos.objects.values()) {
        unlinkBufferFromVao(state, buffer);
      }
    });
  }

  function clearLocations(program: ProgramState): void {
    for (const location of program.locations.values()) uniformLocations.objects.delete(location);
    program.locations.clear();
  }

  function logString(log: string | null, maxLength: number): string {
    return (log ?? '').slice(0, Math.max(0, maxLength - 1));
  }

  function queryValue(id: number, pname: number): number {
    const query = queries.get(id);
    if (!query) return 0;
    if (query.timestamp !== undefined) return pname === gl().QUERY_RESULT_AVAILABLE ? 1 : query.timestamp;
    return statusNumber(gl().getQueryParameter(query.object, pname));
  }

  const singleDrawBuf = [0];
  const drawBufScratch: number[][] = [];
  let cachedTimerQueryBits: number | null = null;

  function doActiveTexture(texture: number): void {
    if (activeTexture === texture) return;
    gl().activeTexture(texture);
    activeTexture = texture;
  }

  function doBindBuffer(target: number, id: number): void {
    const buffer = buffers.get(id);
    tagBufferKind(buffer, target);
    if (target !== TEXTURE_BUFFER) gl().bindBuffer(target, buffer?.object ?? null);
    if (target === gl().ELEMENT_ARRAY_BUFFER) vao.elements = buffer;
    else boundBuffers.set(target, buffer);
  }

  function doBindBufferRange(target: number, index: number, id: number, offset: Long, size: Long): void {
    const buffer = buffers.get(id);
    tagBufferKind(buffer, target);
    gl().bindBufferRange(target, index, buffer?.object ?? null, asLongNumber(offset), asLongNumber(size));
    boundBuffers.set(target, buffer);
  }

  function doBindFramebuffer(target: number, id: number): void {
    const ctx = gl();
    const fbo = fbos.get(id);
    ctx.bindFramebuffer(target, fbo);
    if (target === ctx.FRAMEBUFFER || target === ctx.DRAW_FRAMEBUFFER) boundDrawFbo = fbo;
    if (target === ctx.FRAMEBUFFER || target === ctx.READ_FRAMEBUFFER) boundReadFbo = fbo;
  }

  function doBindSampler(unit: number, id: number): void {
    gl().bindSampler(unit, samplers.get(id));
  }

  function doBindTexture(target: number, id: number): void {
    const texture = textures.get(id);
    let bindings = boundTextures.get(activeTexture);
    if (!bindings) {
      bindings = new Map();
      boundTextures.set(activeTexture, bindings);
    }
    bindings.set(target, texture);
    if (target === TEXTURE_BUFFER) {
      if (texture) boundTextureBuffers.set(activeTexture, texture);
      else boundTextureBuffers.delete(activeTexture);
      gl().bindTexture(gl().TEXTURE_2D, texture?.object ?? bindings.get(gl().TEXTURE_2D)?.object ?? null);
      if (texture) uploadTextureBuffer(texture);
    } else {
      if (target === gl().TEXTURE_2D) boundTextureBuffers.delete(activeTexture);
      gl().bindTexture(target, texture?.object ?? null);
    }
  }

  function doBindVertexArray(id: number): void {
    const next = vaos.get(id) ?? defaultVao;
    if (vao === next) return;
    vao = next;
    gl().bindVertexArray(vao.object);
  }

  function doColorMaski(index: number, r: boolean, g: boolean, b: boolean, a: boolean): void {
    const ext = extension<IndexedDrawBuffersExtension>('OES_draw_buffers_indexed');
    if (ext) ext.colorMaskiOES(index, r, g, b, a);
    else if (index === 0) gl().colorMask(r, g, b, a);
  }

  function doDisableCap(cap: number): void {
    if (VALID_WEBGL2_CAPS.has(cap)) gl().disable(cap);
  }

  function doDisableCapi(cap: number, index: number): void {
    if (cap !== 0x0be2) return;
    const ext = extension<IndexedDrawBuffersExtension>('OES_draw_buffers_indexed');
    if (ext) ext.disableiOES(cap, index);
    else if (index === 0) gl().disable(cap);
  }

  function doEnableCap(cap: number): void {
    if (VALID_WEBGL2_CAPS.has(cap)) gl().enable(cap);
  }

  function doEnableCapi(cap: number, index: number): void {
    if (cap !== 0x0be2) return;
    const ext = extension<IndexedDrawBuffersExtension>('OES_draw_buffers_indexed');
    if (ext) ext.enableiOES(cap, index);
    else if (index === 0) gl().enable(cap);
  }

  function doDrawArrays(mode: number, first: number, count: number): void {
    flushTextureBuffers();
    gl().drawArrays(mode, first, count);
    recordDraw(mode, count, 1, 1);
  }

  function doDrawArraysInstanced(mode: number, first: number, count: number, instances: number): void {
    flushTextureBuffers();
    gl().drawArraysInstanced(mode, first, count, instances);
    recordDraw(mode, count, instances, 1);
  }

  function doDrawBuffer(buf: number): void {
    const ctx = gl();
    if (boundDrawFbo === null) {
      singleDrawBuf[0] = buf === 0 || buf === ctx.NONE ? ctx.NONE : ctx.BACK;
    } else {
      singleDrawBuf[0] = buf === 0 ? ctx.NONE : buf;
    }
    ctx.drawBuffers(singleDrawBuf);
  }

  function doDrawElements(mode: number, count: number, type: number, indices: number): void {
    flushTextureBuffers();
    gl().drawElements(mode, count, type, indices);
    recordDraw(mode, count, 1, 1);
  }

  function doDrawElementsInstancedBV(
    mode: number, count: number, type: number, indices: number, instances: number, baseVertex: number,
  ): void {
    flushTextureBuffers();
    drawElementsBaseVertex(mode, count, type, indices, instances, baseVertex);
    recordDraw(mode, count, instances, 1);
  }

  function doPixelStorei(pname: number, value: number): void {
    const ctx = gl();
    switch (pname) {
      case ctx.PACK_ALIGNMENT:
      case ctx.UNPACK_ALIGNMENT:
      case ctx.PACK_ROW_LENGTH:
      case ctx.PACK_SKIP_PIXELS:
      case ctx.PACK_SKIP_ROWS:
      case ctx.UNPACK_ROW_LENGTH:
      case ctx.UNPACK_SKIP_PIXELS:
      case ctx.UNPACK_SKIP_ROWS:
      case ctx.UNPACK_IMAGE_HEIGHT:
      case ctx.UNPACK_SKIP_IMAGES:
      case ctx.UNPACK_FLIP_Y_WEBGL:
      case ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL:
      case ctx.UNPACK_COLORSPACE_CONVERSION_WEBGL:
        ctx.pixelStorei(pname, value);
        pixelStore.set(pname, value);
    }
  }

  function doTexParameteri(target: number, pname: number, value: number): void {
    gl().texParameteri(target === TEXTURE_BUFFER ? gl().TEXTURE_2D : target, pname, value);
  }

  function doUseProgram(id: number): void {
    const program = programs.get(id);
    if (currentProgram === program && !program?.deleted) return;
    gl().useProgram(program?.object ?? null);
    if (currentProgram?.deleted && currentProgram !== program) {
      clearLocations(currentProgram);
    }
    currentProgram = program;
  }

  const methods: NativeRegistry = {
    glActiveTexture(_lib, texture: number) {
      doActiveTexture(texture);
    },
    glAttachShader(_lib, program: number, shader: number) {
      const p = programs.get(program), s = shaders.get(shader);
      if (p && s) gl().attachShader(p.object, s);
    },
    glBindAttribLocation(_lib, program: number, index: number, name: string | null) {
      const p = programs.get(program);
      if (p && name !== null && index >= 0) gl().bindAttribLocation(p.object, index, name);
    },
    glBindBuffer(_lib, target: number, id: number) {
      doBindBuffer(target, id);
    },
    glBindBufferRange(_lib, target: number, index: number, id: number, offset: Long, size: Long) {
      doBindBufferRange(target, index, id, offset, size);
    },
    glBindFramebuffer(_lib, target: number, id: number) {
      doBindFramebuffer(target, id);
    },
    glBindSampler: (_lib, unit: number, id: number) => doBindSampler(unit, id),
    glBindTexture(_lib, target: number, id: number) {
      doBindTexture(target, id);
    },
    glBindVertexArray(_lib, id: number) {
      doBindVertexArray(id);
    },
    glBlendEquationSeparate: (_lib, rgb: number, alpha: number) => gl().blendEquationSeparate(rgb, alpha),
    glBlendFuncSeparate: (_lib, src: number, dst: number, srcAlpha: number, dstAlpha: number) =>
      gl().blendFuncSeparate(src, dst, srcAlpha, dstAlpha),
    glBlitFramebuffer: (_lib, ...args: Parameters<WebGL2RenderingContext['blitFramebuffer']>) =>
      gl().blitFramebuffer(...args),
    glBufferDataAlloc(_lib, target: number, size: Long, usage: number) {
      const length = asLongNumber(size);
      withBufferTarget(target, webglTarget => gl().bufferData(webglTarget, length, usage));
      const buffer = bufferAt(target);
      if (buffer && length >= 0) {
        buffer.byteLength = length;
        buffer.shadow = null;
        buffer.hasGpuData = false;
        buffer.dirtyStart = 0;
        buffer.dirtyEnd = length;
        buffer.lastTboUploadRev = -1;
        buffer.revision++;
      }
    },
    glBufferDataBytes(_lib, target: number, slab: Int8Array, offset: number, length: number, usage: number) {
      const data = new Uint8Array(slab.buffer, slab.byteOffset + offset, length);
      withBufferTarget(target, webglTarget => gl().bufferData(webglTarget, data, usage));
      const buffer = bufferAt(target);
      if (buffer) {
        buffer.byteLength = length;
        buffer.shadow = null;
        buffer.shadow = shouldKeepShadow(target, buffer, length) ? data.slice() : null;
        buffer.hasGpuData = true;
        buffer.dirtyStart = 0;
        buffer.dirtyEnd = length;
        buffer.lastTboUploadRev = -1;
        buffer.revision++;
      }
    },
    glBufferSubDataBytes: (_lib, target: number, offset: Long, slab: Int8Array, source: number, length: number) =>
      updateBuffer(target, offset, slab, source, length),
    glClear: (_lib, mask: number) => gl().clear(mask),
    glClearBufferfv: (_lib, buffer: number, index: number, values: Float32Array) =>
      gl().clearBufferfv(buffer, index, values),
    glClearColor: (_lib, r: number, g: number, b: number, a: number) => gl().clearColor(r, g, b, a),
    glClearDepth: (_lib, depth: number) => gl().clearDepth(depth),
    glClearStencil: (_lib, s: number) => gl().clearStencil(s),
    glClientWaitSync(_lib, sync: Long, flags: number, timeout: Long): number | Promise<number> {
      const ctx = gl();
      const id = asLongNumber(sync);
      const object = syncs.get(id);
      if (!object) return ctx.WAIT_FAILED;
      const initial = ctx.clientWaitSync(object, flags, 0);
      const timeoutNs = asLongNumber(timeout);
      if (initial !== ctx.TIMEOUT_EXPIRED || timeoutNs === 0) {
        return initial;
      }
      if ((flags & ctx.SYNC_FLUSH_COMMANDS_BIT) === 0) {
        ctx.flush();
      }
      const maxWaitMs = timeoutNs < 0 ? 2000 : Math.min(Math.max(10, timeoutNs / 1e6), 2000);
      const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + maxWaitMs;
      return new Promise<number>(resolve => {
        const poll = () => {
          const cur = syncs.get(id);
          if (!cur) {
            resolve(ctx.CONDITION_SATISFIED);
            return;
          }
          const st = ctx.clientWaitSync(cur, 0, 0);
          if (st !== ctx.TIMEOUT_EXPIRED) {
            resolve(st);
            return;
          }
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (now >= deadline) {
            resolve(ctx.CONDITION_SATISFIED);
            return;
          }
          setTimeout(poll, 1);
        };
        setTimeout(poll, 1);
      });
    },
    glColorMaski(_lib, index: number, r: boolean, g: boolean, b: boolean, a: boolean) {
      doColorMaski(index, r, g, b, a);
    },
    glCompileShader(_lib, id: number) {
      const shader = shaders.get(id);
      if (shader) {
        gl().compileShader(shader);
      }
    },
    glCopyBufferSubData(_lib, readTarget: number, writeTarget: number, read: Long, write: Long, size: Long) {
      const ctx = gl();
      const src = bufferAt(readTarget), dst = bufferAt(writeTarget);
      const srcOffset = asLongNumber(read), dstOffset = asLongNumber(write), length = asLongNumber(size);
      if (!src || !dst || length <= 0) return;

      const crossElementCopy = (src.kind === 'element') !== (dst.kind === 'element');
      const canShadowCopy =
        src.shadow !== null && srcOffset >= 0 && dstOffset >= 0 && srcOffset + length <= src.shadow.length;
      let copiedSlice: Uint8Array | null = canShadowCopy
        ? src.shadow!.subarray(srcOffset, srcOffset + length)
        : null;

      if (crossElementCopy) {
        if (!copiedSlice) {
          const tmp = new Uint8Array(length);
          const readTargetKind = src.kind === 'element' ? ctx.ELEMENT_ARRAY_BUFFER : ctx.COPY_READ_BUFFER;
          const prevRead = src.kind === 'element'
            ? vao.elements?.object ?? null
            : bufferAt(ctx.COPY_READ_BUFFER)?.object ?? null;
          ctx.bindBuffer(readTargetKind, src.object);
          try {
            ctx.getBufferSubData(readTargetKind, srcOffset, tmp);
          } finally {
            ctx.bindBuffer(readTargetKind, prevRead);
          }
          copiedSlice = tmp;
        }
        const writeTargetKind = dst.kind === 'element' ? ctx.ELEMENT_ARRAY_BUFFER : ctx.COPY_WRITE_BUFFER;
        const prevWrite = dst.kind === 'element'
          ? vao.elements?.object ?? null
          : bufferAt(ctx.COPY_WRITE_BUFFER)?.object ?? null;
        ctx.bindBuffer(writeTargetKind, dst.object);
        try {
          ctx.bufferSubData(writeTargetKind, dstOffset, copiedSlice);
        } finally {
          ctx.bindBuffer(writeTargetKind, prevWrite);
        }
      } else {
        // Copy through WebGL's dedicated bindings, including virtual TEXTURE_BUFFER bindings.
        ctx.bindBuffer(ctx.COPY_READ_BUFFER, src.object);
        ctx.bindBuffer(ctx.COPY_WRITE_BUFFER, dst.object);
        try {
          ctx.copyBufferSubData(ctx.COPY_READ_BUFFER, ctx.COPY_WRITE_BUFFER, srcOffset, dstOffset, length);
        } finally {
          ctx.bindBuffer(ctx.COPY_READ_BUFFER, bufferAt(ctx.COPY_READ_BUFFER)?.object ?? null);
          ctx.bindBuffer(ctx.COPY_WRITE_BUFFER, bufferAt(ctx.COPY_WRITE_BUFFER)?.object ?? null);
        }
      }

      if (
        copiedSlice &&
        dstOffset >= 0 &&
        dstOffset + length <= dst.byteLength &&
        (dst.shadow !== null || (dst.kind === 'element' && !supportsBaseVertex()) || dst.usedAsTbo)
      ) {
        ensureShadow(dst).set(copiedSlice, dstOffset);
      }
      dst.hasGpuData = true;
      markBufferDirty(dst, dstOffset, dstOffset + length);
      dst.revision++;
    },
    glCreateProgram(_lib) {
      const object = gl().createProgram();
      return object ? programs.add({ object, locations: new Map(), deleted: false }) : 0;
    },
    glCreateShader(_lib, type: number) {
      const id = shaders.add(gl().createShader(type));
      if (id > 0) emitStats(shaders.objects.size === 1);
      return id;
    },
    glDeleteBuffers: (_lib, id: number) => {
      deleteBuffer(id);
      emitStats(false);
    },
    glDeleteFramebuffers: (_lib, id: number) =>
      fbos.delete(id, object => {
        if (boundDrawFbo === object) boundDrawFbo = null;
        if (boundReadFbo === object) boundReadFbo = null;
        gl().deleteFramebuffer(object);
      }),
    glDeleteProgram(_lib, id: number) {
      programs.delete(id, program => {
        program.deleted = true;
        if (currentProgram !== program) clearLocations(program);
        gl().deleteProgram(program.object);
      });
    },
    glDeleteQueries(_lib, ids: Int32Array) {
      for (const id of ids) queries.delete(id, query => gl().deleteQuery(query.object));
    },
    glDeleteSamplers: (_lib, id: number) => samplers.delete(id, object => gl().deleteSampler(object)),
    glDeleteShader(_lib, id: number) {
      shaders.delete(id, object => gl().deleteShader(object));
      emitStats(false);
    },
    glDeleteSync: (_lib, id: Long) => syncs.delete(asLongNumber(id), object => gl().deleteSync(object)),
    glDeleteTextures(_lib, id: number) {
      textures.delete(id, texture => {
        for (const [unit, bindings] of boundTextures) {
          for (const [target, bound] of bindings) {
            if (bound === texture) bindings.delete(target);
          }
          if (boundTextureBuffers.get(unit) === texture) {
            boundTextureBuffers.delete(unit);
            gl().activeTexture(unit);
            gl().bindTexture(gl().TEXTURE_2D, bindings.get(gl().TEXTURE_2D)?.object ?? null);
          }
        }
        gl().activeTexture(activeTexture);
        gl().deleteTexture(texture.object);
      });
      emitStats(false);
    },
    glDeleteVertexArrays(_lib, id: number) {
      vaos.delete(id, state => {
        gl().deleteVertexArray(state.object);
        if (vao === state) vao = defaultVao;
      });
    },
    glDepthFunc: (_lib, func: number) => gl().depthFunc(func),
    glDepthMask: (_lib, flag: boolean) => gl().depthMask(flag),
    glDisable: (_lib, cap: number) => doDisableCap(cap),
    glDisablei(_lib, cap: number, index: number) {
      doDisableCapi(cap, index);
    },
    glDrawArrays(_lib, mode: number, first: number, count: number) {
      doDrawArrays(mode, first, count);
    },
    glDrawArraysInstanced(_lib, mode: number, first: number, count: number, instances: number) {
      doDrawArraysInstanced(mode, first, count, instances);
    },
    glDrawBuffer(_lib, buf: number) {
      doDrawBuffer(buf);
    },
    glDrawBuffers(_lib, bufs: Int32Array) {
      const ctx = gl();
      if (boundDrawFbo === null) {
        if (bufs.length === 0) {
          singleDrawBuf[0] = ctx.NONE;
        } else {
          const first = bufs[0];
          singleDrawBuf[0] = first === 0 || first === ctx.NONE ? ctx.NONE : ctx.BACK;
        }
        ctx.drawBuffers(singleDrawBuf);
        return;
      }
      let arr = drawBufScratch[bufs.length];
      if (!arr) {
        arr = drawBufScratch[bufs.length] = new Array<number>(bufs.length);
      }
      for (let i = 0; i < bufs.length; i++) {
        arr[i] = bufs[i];
      }
      ctx.drawBuffers(arr);
    },
    glDrawElements(_lib, mode: number, count: number, type: number, indices: Long) {
      doDrawElements(mode, count, type, asLongNumber(indices));
    },
    glDrawElementsInstancedBaseVertex(
      _lib, mode: number, count: number, type: number, indices: Long, instances: number, baseVertex: number,
    ) {
      doDrawElementsInstancedBV(mode, count, type, asLongNumber(indices), instances, baseVertex);
    },
    glEnable: (_lib, cap: number) => doEnableCap(cap),
    glEnableVertexAttribArray(_lib, index: number) {
      gl().enableVertexAttribArray(index);
      getAttribute(index).enabled = true;
    },
    glEnablei(_lib, cap: number, index: number) {
      doEnableCapi(cap, index);
    },
    glFenceSync(_lib, condition: number, flags: number) {
      const id = syncs.add(gl().fenceSync(condition, flags));
      if (id) {
        gl().flush();
      }
      return id;
    },
    glFinish: () => gl().finish(),
    glFramebufferTexture2D: (_lib, target: number, attachment: number, textarget: number, id: number, level: number) => {
      gl().framebufferTexture2D(target, attachment, textarget, textures.get(id)?.object ?? null, level);
    },
    glGenBuffers(_lib) {
      const object = gl().createBuffer();
      const id = object
        ? buffers.add({
            object,
            shadow: null,
            byteLength: 0,
            revision: 0,
            kind: 'unknown',
            usedAsTbo: false,
            hasGpuData: false,
            dirtyStart: 0,
            dirtyEnd: 0,
            lastTboUploadRev: -1,
          })
        : 0;
      if (id > 0) emitStats(false);
      return id;
    },
    glGenFramebuffers: () => fbos.add(gl().createFramebuffer()),
    glGenQueries(_lib, ids: Int32Array) {
      for (let i = 0; i < ids.length; i++) {
        const object = gl().createQuery();
        ids[i] = object ? queries.add({ object }) : 0;
      }
    },
    glGenSamplers: () => samplers.add(gl().createSampler()),
    glGenTextures(_lib) {
      const object = gl().createTexture();
      const id = object ? textures.add({ object, levels: new Map() }) : 0;
      if (id > 0) emitStats(textures.objects.size === 1);
      return id;
    },
    glGenVertexArrays(_lib) {
      const object = gl().createVertexArray();
      return object ? vaos.add(makeVertexArray(object)) : 0;
    },
    glGetError() {
      if (!context) return 0;
      if (!glErrorDirty && lastGlError === 0) return 0;
      const err = context.getError();
      if (err === 0) {
        glErrorDirty = false;
      } else if (loggedGlErrorCount < 16) {
        loggedGlErrorCount++;
        host.onLog?.('warn', `[WebGL2] glGetError() returned ${err} (0x${err.toString(16)})`);
      }
      if (err !== 0 || lastGlError !== 0) {
        lastGlError = err;
        emitStats(true);
      }
      return err;
    },
    glGetFloat(_lib, pname: number) {
      if (pname === 0x84ff && !methods.hasAnisotropicFilter(undefined)) return 1;
      return statusNumber(gl().getParameter(pname));
    },
    glGetInteger(_lib, pname: number) {
      switch (pname) {
        case 0x821b: return 3; // MAJOR_VERSION
        case 0x821c: return 3; // MINOR_VERSION
        case 0x821d: return gl().getSupportedExtensions()?.length ?? 0;
        case 0x8c2b: return TBO_WIDTH * statusNumber(gl().getParameter(gl().MAX_TEXTURE_SIZE));
        default: return signedIndex(statusNumber(gl().getParameter(pname)));
      }
    },
    glGetInteger64: (_lib, pname: number) => statusNumber(gl().getParameter(pname)),
    glGetProgramInfoLog(_lib, id: number, maxLength: number) {
      const program = programs.get(id);
      return program ? logString(gl().getProgramInfoLog(program.object), maxLength) : '';
    },
    glGetProgrami(_lib, id: number, pname: number) {
      const program = programs.get(id);
      if (!program) return 0;
      if (pname === INFO_LOG_LENGTH) return (gl().getProgramInfoLog(program.object)?.length ?? 0) + 1;
      return statusNumber(gl().getProgramParameter(program.object, pname));
    },
    glGetQueryObjecti: (_lib, id: number, pname: number) => signedIndex(queryValue(id, pname)),
    glGetQueryObjectui64: (_lib, id: number, pname: number) => queryValue(id, pname),
    glGetShaderInfoLog(_lib, id: number, maxLength: number) {
      const shader = shaders.get(id);
      return shader ? logString(gl().getShaderInfoLog(shader), maxLength) : '';
    },
    glGetShaderi(_lib, id: number, pname: number) {
      const shader = shaders.get(id);
      if (!shader) return 0;
      if (pname === INFO_LOG_LENGTH) return (gl().getShaderInfoLog(shader)?.length ?? 0) + 1;
      if (pname === 0x8b88) return (gl().getShaderSource(shader)?.length ?? 0) + 1;
      return statusNumber(gl().getShaderParameter(shader, pname));
    },
    glGetString(_lib, pname: number) {
      const ctx = gl();
      if (pname === ctx.VERSION) return '3.3.0 WebGL 2.0 (CheerpJ RenderPearl)';
      if (pname === ctx.VENDOR) return 'Mojang-WebGL2';
      if (pname === ctx.RENDERER) {
        const debug = extension<WEBGL_debug_renderer_info>('WEBGL_debug_renderer_info');
        return debug ? ctx.getParameter(debug.UNMASKED_RENDERER_WEBGL) ?? 'WebGL 2.0' : 'WebGL 2.0';
      }
      if (pname === 0x1f03) return ctx.getSupportedExtensions()?.join(' ') ?? '';
      return ctx.getParameter(pname) ?? '';
    },
    glGetTexLevelParameteri(_lib, target: number, level: number, pname: number) {
      const metadata = target === PROXY_TEXTURE_2D
        ? proxyLevels.get(level) : textureAt(target)?.levels.get(`${target}:${level}`);
      if (!metadata) return 0;
      switch (pname) {
        case 0x1000: return metadata.width;
        case 0x1001: return metadata.height;
        case 0x1003: return metadata.internalFormat;
        default: return 0;
      }
    },
    glGetUniformBlockIndex(_lib, id: number, name: string | null) {
      const program = programs.get(id);
      return program && name !== null ? signedIndex(gl().getUniformBlockIndex(program.object, name)) : -1;
    },
    glGetUniformLocation(_lib, id: number, name: string | null) {
      const program = programs.get(id);
      if (!program || name === null) return -1;
      const existing = program.locations.get(name);
      if (existing !== undefined) return existing;
      const location = gl().getUniformLocation(program.object, name);
      const handle = location ? uniformLocations.add(location) : -1;
      program.locations.set(name, handle);
      return handle;
    },
    glLinkProgram(_lib, id: number) {
      const program = programs.get(id);
      if (!program) return;
      gl().linkProgram(program.object);
      clearLocations(program);
    },
    glLogicOp() {},
    glMapBufferInit(_lib, target: number, offset: Long, length: Long, access: number, slab: Int8Array, slabOffset: number) {
      const src = asLongNumber(offset);
      const len = asLongNumber(length);
      if (len <= 0) return;
      const data = new Uint8Array(slab.buffer, slab.byteOffset + slabOffset, len);
      const buffer = bufferAt(target);
      if ((access & 1) !== 0) { // GL_MAP_READ_BIT
        withBufferTarget(target, webglTarget => gl().getBufferSubData(webglTarget, src, data));
        if (buffer && src >= 0 && src + len <= buffer.byteLength) {
          ensureShadow(buffer).set(data, src);
          buffer.hasGpuData = true;
          markBufferDirty(buffer, src, src + len);
          buffer.revision++;
        }
        return;
      }
      // Write-only mapping without INVALIDATE_RANGE (0x04), INVALIDATE_BUFFER (0x08), or FLUSH_EXPLICIT (0x10):
      // preserve prior buffer bytes from CPU shadow (zero GPU stall) so partial writes (e.g. DynamicTransforms UBO)
      // never commit recycled MemoryArena garbage back to GPU.
      if ((access & 2) !== 0 && (access & (4 | 8 | 16)) === 0) {
        if (buffer && buffer.shadow && src >= 0 && src + len <= buffer.shadow.byteLength) {
          data.set(buffer.shadow.subarray(src, src + len));
        } else if (buffer && buffer.hasGpuData && src >= 0 && src + len <= buffer.byteLength) {
          withBufferTarget(target, webglTarget => gl().getBufferSubData(webglTarget, src, data));
        } else {
          data.fill(0);
        }
      }
    },
    glMapBufferCommit: (_lib, target: number, offset: Long, slab: Int8Array, slabOffset: number, length: number) =>
      updateBuffer(target, offset, slab, slabOffset, length),
    glPixelStorei: (_lib, pname: number, value: number) => doPixelStorei(pname, value),
    glPolygonMode() {},
    glPolygonOffset: (_lib, factor: number, units: number) => gl().polygonOffset(factor, units),
    glQueryCounter(_lib, id: number, target: number) {
      const query = queries.get(id);
      if (!query) return;
      const ext = extension<TimerQueryExtension>('EXT_disjoint_timer_query_webgl2');
      if (ext?.queryCounterEXT && target === ext.TIMESTAMP_EXT) {
        if (cachedTimerQueryBits === null) {
          cachedTimerQueryBits = statusNumber(gl().getQuery(target, ext.QUERY_COUNTER_BITS_EXT));
        }
        if (cachedTimerQueryBits > 0) {
          ext.queryCounterEXT(query.object, target);
          return;
        }
      }
      query.timestamp = Math.round(performance.now() * 1_000_000);
    },
    glReadBuffer(_lib, mode: number) {
      const ctx = gl();
      if (boundReadFbo === null) {
        ctx.readBuffer(mode === 0 || mode === ctx.NONE ? ctx.NONE : ctx.BACK);
      } else {
        ctx.readBuffer(mode);
      }
    },
    glReadPixelsBytes(_lib, x: number, y: number, w: number, h: number, format: number, type: number,
      slab: Int8Array | null, offset: number) {
      if (slab) {
        const { view, copyBack } = pixelView(slab, offset, type);
        gl().readPixels(x, y, w, h, format, type, view);
        copyBack?.();
      } else {
        gl().readPixels(x, y, w, h, format, type, offset);
        const buffer = bufferAt(gl().PIXEL_PACK_BUFFER);
        if (buffer) {
          gl().getBufferSubData(gl().PIXEL_PACK_BUFFER, 0, ensureShadow(buffer));
          buffer.hasGpuData = true;
          markBufferDirty(buffer, 0, buffer.byteLength);
          buffer.revision++;
        }
      }
    },
    glSamplerParameterf(_lib, id: number, pname: number, value: number) {
      const sampler = samplers.get(id);
      if (sampler) gl().samplerParameterf(sampler, pname, value);
    },
    glSamplerParameteri(_lib, id: number, pname: number, value: number) {
      const sampler = samplers.get(id);
      if (sampler) gl().samplerParameteri(sampler, pname, value);
    },
    glScissor: (_lib, x: number, y: number, w: number, h: number) => gl().scissor(x, y, w, h),
    glShaderSourceString(_lib, id: number, source: string | null) {
      const shader = shaders.get(id);
      if (shader) gl().shaderSource(shader, source ?? '');
    },
    glStencilFuncSeparate: (_lib, face: number, func: number, ref: number, mask: number) =>
      gl().stencilFuncSeparate(face, func, ref, mask),
    glStencilMask: (_lib, mask: number) => gl().stencilMask(mask),
    glStencilMaskSeparate: (_lib, face: number, mask: number) => gl().stencilMaskSeparate(face, mask),
    glStencilOpSeparate: (_lib, face: number, sfail: number, dpfail: number, dppass: number) =>
      gl().stencilOpSeparate(face, sfail, dpfail, dppass),
    glTexBuffer(_lib, target: number, internalFormat: number, id: number) {
      const texture = textureAt(target);
      if (target !== TEXTURE_BUFFER || !texture) return;
      const buffer = buffers.get(id);
      if (!buffer) {
        delete texture.buffer;
        texture.levels.delete(`${target}:0`);
        return;
      }
      promoteBufferToTbo(buffer);
      if (texture.buffer?.buffer !== buffer || texture.buffer.internalFormat !== internalFormat) {
        texture.buffer = { buffer, internalFormat, uploadedRevision: -1 };
      }
      boundTextureBuffers.set(activeTexture, texture);
      gl().bindTexture(gl().TEXTURE_2D, texture.object);
      uploadTextureBuffer(texture);
    },
    glTexImage2DBytes(_lib, target: number, level: number, internalFormat: number, width: number, height: number,
      border: number, format: number, type: number, slab: Int8Array | null, offset: number, length: number) {
      const ctx = gl();
      if (target === PROXY_TEXTURE_2D) {
        const max = statusNumber(ctx.getParameter(ctx.MAX_TEXTURE_SIZE));
        proxyLevels.set(level, {
          width: Math.max(0, Math.min(max, width)),
          height: Math.max(0, Math.min(max, height)),
          internalFormat,
        });
        return;
      }
      if (internalFormat === 0x81a7) {
        internalFormat = type === ctx.FLOAT ? ctx.DEPTH_COMPONENT32F : ctx.DEPTH_COMPONENT24;
      } else if (internalFormat === ctx.DEPTH_COMPONENT && type === ctx.UNSIGNED_INT) {
        internalFormat = ctx.DEPTH_COMPONENT24;
      }
      const texture = textureAt(target);
      if (texture) {
        texture.levels.set(`${target}:${level}`, { width, height, internalFormat });
        if (texture.buffer) {
          delete texture.buffer.uploadedHeight;
        }
      }
      const pixels = slab ? pixelView(slab, offset, type, length).view : null;
      withoutUnpackBuffer(ctx, () => {
        ctx.texImage2D(target, level, internalFormat, width, height, border, format, type, pixels);
      });
    },
    glTexParameteri: (_lib, target: number, pname: number, value: number) => doTexParameteri(target, pname, value),
    glTexSubImage2DBytes(_lib, target: number, level: number, x: number, y: number, width: number, height: number,
      format: number, type: number, slab: Int8Array | null, offset: number, length: number) {
      const ctx = gl();
      if (slab) {
        const pixels = pixelView(slab, offset, type, length).view;
        withoutUnpackBuffer(ctx, () => {
          ctx.texSubImage2D(target, level, x, y, width, height, format, type, pixels);
        });
      } else {
        ctx.texSubImage2D(target, level, x, y, width, height, format, type, offset);
      }
    },
    glUniform1i: (_lib, id: number, value: number) => gl().uniform1i(uniformLocations.get(id), value),
    glUniformBlockBinding(_lib, id: number, index: number, binding: number) {
      const program = programs.get(id);
      if (program && signedIndex(index) !== -1) gl().uniformBlockBinding(program.object, index, binding);
    },
    glUseProgram: (_lib, id: number) => doUseProgram(id),
    glVertexAttribDivisor(_lib, index: number, divisor: number) {
      gl().vertexAttribDivisor(index, divisor);
      getAttribute(index).divisor = divisor;
    },
    glVertexAttribIPointer: (_lib, index: number, size: number, type: number, stride: number, offset: Long) =>
      recordPointer(index, size, type, false, stride, offset, true),
    glVertexAttribPointer: (_lib, index: number, size: number, type: number, normalized: boolean, stride: number, offset: Long) =>
      recordPointer(index, size, type, normalized, stride, offset, false),
    glViewport: (_lib, x: number, y: number, w: number, h: number) => gl().viewport(x, y, w, h),
    glMultiDrawArrays(_lib, mode: number, firsts: Int32Array, counts: Int32Array, drawCount: number) {
      flushTextureBuffers();
      const ext = extension<MultiDrawExtension>('WEBGL_multi_draw');
      if (ext) ext.multiDrawArraysWEBGL(mode, firsts, 0, counts, 0, drawCount);
      else for (let i = 0; i < drawCount; i++) gl().drawArrays(mode, firsts[i], counts[i]);
      let totalTris = 0;
      for (let i = 0; i < drawCount; i++) totalTris += estimateTriangles(mode, counts[i], 1);
      const first = drawCalls === 0;
      drawCalls += Math.max(0, drawCount);
      addTriangles(totalTris);
      emitStats(first);
    },
    glMultiDrawArraysRaw(
      _lib, mode: number, firstsSlab: Int8Array, firstsOffset: number,
      countsSlab: Int8Array, countsOffset: number, drawCount: number, littleEndian: boolean,
    ) {
      if (drawCount <= 0) return;
      flushTextureBuffers();
      ensureMultiDrawScratch(drawCount);
      const firsts = readInt32Slice(firstsSlab, firstsOffset, drawCount, littleEndian, scratchOffsets);
      const counts = readInt32Slice(countsSlab, countsOffset, drawCount, littleEndian, scratchCounts);
      const ext = extension<MultiDrawExtension>('WEBGL_multi_draw');
      if (ext) {
        ext.multiDrawArraysWEBGL(mode, firsts.array, firsts.start, counts.array, counts.start, drawCount);
      } else {
        const ctx = gl();
        for (let i = 0; i < drawCount; i++) {
          ctx.drawArrays(mode, firsts.array[firsts.start + i], counts.array[counts.start + i]);
        }
      }
      let totalTris = 0;
      for (let i = 0; i < drawCount; i++) totalTris += estimateTriangles(mode, counts.array[counts.start + i], 1);
      const first = drawCalls === 0;
      drawCalls += drawCount;
      addTriangles(totalTris);
      emitStats(first);
    },
    glMultiDrawElementsBaseVertex(
      _lib, mode: number, counts: Int32Array, type: number,
      indices: ArrayLike<Long>, drawCount: number, baseVertices: Int32Array,
    ) {
      flushTextureBuffers();
      const ext = extension<MultiBaseVertexExtension>('WEBGL_multi_draw_instanced_base_vertex_base_instance');
      if (ext) {
        ensureMultiDrawScratch(drawCount);
        for (let i = 0; i < drawCount; i++) {
          scratchOffsets[i] = asLongNumber(indices[i]);
        }
        ext.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
          mode, counts, 0, type, scratchOffsets, 0, scratchInstances, 0, baseVertices, 0, scratchBaseInstances, 0, drawCount,
        );
      } else {
        for (let i = 0; i < drawCount; i++) {
          drawElementsBaseVertex(mode, counts[i], type, asLongNumber(indices[i]), 1, baseVertices[i]);
        }
      }
      let totalTris = 0;
      for (let i = 0; i < drawCount; i++) totalTris += estimateTriangles(mode, counts[i], 1);
      const first = drawCalls === 0;
      drawCalls += Math.max(0, drawCount);
      addTriangles(totalTris);
      emitStats(first);
    },
    glMultiDrawElementsBaseVertexRaw(
      _lib, mode: number, countsSlab: Int8Array, countsOffset: number, type: number,
      indicesSlab: Int8Array, indicesOffset: number, drawCount: number,
      baseVerticesSlab: Int8Array, baseVerticesOffset: number, littleEndian: boolean,
    ) {
      if (drawCount <= 0) return;
      flushTextureBuffers();
      ensureMultiDrawScratch(drawCount);
      const counts = readInt32Slice(countsSlab, countsOffset, drawCount, littleEndian, scratchCounts);
      const baseVertices = readInt32Slice(baseVerticesSlab, baseVerticesOffset, drawCount, littleEndian, scratchBaseVertices);
      const idxByteStart = indicesSlab.byteOffset + indicesOffset;
      let usedAlignedIndices = false;
      if (littleEndian && HOST_LITTLE_ENDIAN && (idxByteStart & 3) === 0) {
        const idxView = getAlignedInt32View(indicesSlab);
        if (idxView !== null) {
          const idxStart = idxByteStart >>> 2;
          for (let i = 0; i < drawCount; i++) {
            scratchOffsets[i] = idxView[idxStart + i * 2];
          }
          usedAlignedIndices = true;
        }
      }
      if (!usedAlignedIndices) {
        const dv = new DataView(indicesSlab.buffer, idxByteStart, drawCount * 8);
        const lowWordOffset = littleEndian ? 0 : 4;
        for (let i = 0; i < drawCount; i++) {
          scratchOffsets[i] = dv.getInt32(i * 8 + lowWordOffset, littleEndian);
        }
      }
      const ext = extension<MultiBaseVertexExtension>('WEBGL_multi_draw_instanced_base_vertex_base_instance');
      if (ext) {
        ext.multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL(
          mode, counts.array, counts.start, type, scratchOffsets, 0,
          scratchInstances, 0, baseVertices.array, baseVertices.start, scratchBaseInstances, 0, drawCount,
        );
      } else {
        for (let i = 0; i < drawCount; i++) {
          drawElementsBaseVertex(
            mode, counts.array[counts.start + i], type, scratchOffsets[i], 1, baseVertices.array[baseVertices.start + i],
          );
        }
      }
      let totalTris = 0;
      for (let i = 0; i < drawCount; i++) totalTris += estimateTriangles(mode, counts.array[counts.start + i], 1);
      const first = drawCalls === 0;
      drawCalls += drawCount;
      addTriangles(totalTris);
      emitStats(first);
    },
    hasAnisotropicFilter: () => extension('EXT_texture_filter_anisotropic') !== null,
    registerMemorySlab(_lib, slabIndex: number, slabBytes: Int8Array) {
      const g = globalThis as unknown as { __mwSlabs?: Int8Array[] };
      const slabs = g.__mwSlabs || (g.__mwSlabs = []);
      slabs[slabIndex] = slabBytes;
    },
    glFlushCommands(_lib, buf: Int32Array, len: number) {
      const g = globalThis as unknown as { __mwGlBatchFlushes?: number };
      g.__mwGlBatchFlushes = (g.__mwGlBatchFlushes || 0) + 1;
      const ctx = gl();
      let i = 0;
      while (i < len) {
        switch (buf[i++]) {
          case 1: doActiveTexture(buf[i++]); break;
          case 2: { const t = buf[i++]; doBindBuffer(t, buf[i++]); break; }
          case 3: { const t = buf[i++], ix = buf[i++], b = buf[i++], o = buf[i++]; doBindBufferRange(t, ix, b, o, buf[i++]); break; }
          case 4: { const t = buf[i++]; doBindFramebuffer(t, buf[i++]); break; }
          case 5: { const u = buf[i++]; doBindSampler(u, buf[i++]); break; }
          case 6: { const t = buf[i++]; doBindTexture(t, buf[i++]); break; }
          case 7: doBindVertexArray(buf[i++]); break;
          case 8: doUseProgram(buf[i++]); break;
          case 9: doEnableCap(buf[i++]); break;
          case 10: doDisableCap(buf[i++]); break;
          case 11: { const c = buf[i++]; doEnableCapi(c, buf[i++]); break; }
          case 12: { const c = buf[i++]; doDisableCapi(c, buf[i++]); break; }
          case 13: ctx.depthFunc(buf[i++]); break;
          case 14: ctx.depthMask(buf[i++] !== 0); break;
          case 15: { const r = buf[i++]; ctx.blendEquationSeparate(r, buf[i++]); break; }
          case 16: { const sr = buf[i++], dr = buf[i++], sa = buf[i++]; ctx.blendFuncSeparate(sr, dr, sa, buf[i++]); break; }
          case 17: { const idx = buf[i++], m = buf[i++]; doColorMaski(idx, (m & 1) !== 0, (m & 2) !== 0, (m & 4) !== 0, (m & 8) !== 0); break; }
          case 18: {
            BITCAST_I32[0] = buf[i++]; const factor = BITCAST_F32[0];
            BITCAST_I32[0] = buf[i++]; const units = BITCAST_F32[0];
            ctx.polygonOffset(factor, units);
            break;
          }
          case 19: { const x = buf[i++], y = buf[i++], w = buf[i++]; ctx.scissor(x, y, w, buf[i++]); break; }
          case 20: { const x = buf[i++], y = buf[i++], w = buf[i++]; ctx.viewport(x, y, w, buf[i++]); break; }
          case 21: ctx.clear(buf[i++]); break;
          case 22: {
            BITCAST_I32[0] = buf[i++]; const r = BITCAST_F32[0];
            BITCAST_I32[0] = buf[i++]; const gcol = BITCAST_F32[0];
            BITCAST_I32[0] = buf[i++]; const b = BITCAST_F32[0];
            BITCAST_I32[0] = buf[i++]; const a = BITCAST_F32[0];
            ctx.clearColor(r, gcol, b, a);
            break;
          }
          case 23: {
            const lo = buf[i++], hi = buf[i++];
            if (HOST_LITTLE_ENDIAN) { BITCAST_I32[0] = lo; BITCAST_I32[1] = hi; }
            else { BITCAST_I32[0] = hi; BITCAST_I32[1] = lo; }
            ctx.clearDepth(BITCAST_F64[0]);
            break;
          }
          case 24: { const loc = buf[i++]; ctx.uniform1i(uniformLocations.get(loc), buf[i++]); break; }
          case 25: { const pn = buf[i++]; doPixelStorei(pn, buf[i++]); break; }
          case 26: { const t = buf[i++], pn = buf[i++]; doTexParameteri(t, pn, buf[i++]); break; }
          case 27: doDrawBuffer(buf[i++]); break;
          case 28: { const m = buf[i++], f = buf[i++]; doDrawArrays(m, f, buf[i++]); break; }
          case 29: { const m = buf[i++], f = buf[i++], c = buf[i++]; doDrawArraysInstanced(m, f, c, buf[i++]); break; }
          case 30: { const m = buf[i++], c = buf[i++], t = buf[i++]; doDrawElements(m, c, t, buf[i++]); break; }
          case 31: { const m = buf[i++], c = buf[i++], t = buf[i++], ix = buf[i++], ins = buf[i++]; doDrawElementsInstancedBV(m, c, t, ix, ins, buf[i++]); break; }
          default: return;
        }
      }
    },
  };

  return Object.fromEntries(Object.entries(methods).map(([name, method]) => [`Java_org_lwjgl_opengl_WebGLBridge_${name}`, method]));
}

