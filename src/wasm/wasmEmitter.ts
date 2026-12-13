/**
 * Zero-dependency deterministic WebAssembly 1.0 + SIMD128 binary module emitter.
 * Produces validated `.wasm` byte arrays directly in TypeScript without any
 * external toolchain (no Rust/Emscripten/wabt required at build or runtime).
 */

export const ValType = {
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  v128: 0x7b,
} as const;

export type ValTypeCode = (typeof ValType)[keyof typeof ValType];

export const BlockType = {
  void: 0x40,
  i32: 0x7f,
  i64: 0x7e,
  f32: 0x7d,
  f64: 0x7c,
  v128: 0x7b,
} as const;

export type BlockTypeCode = (typeof BlockType)[keyof typeof BlockType];

const scratchF32Buf = new ArrayBuffer(8);
const scratchF32 = new Float32Array(scratchF32Buf);
const scratchF64 = new Float64Array(scratchF32Buf);
const scratchU8 = new Uint8Array(scratchF32Buf);

export class ByteBuf {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCap = 256) {
    this.buf = new Uint8Array(initialCap);
  }

  private ensure(extra: number): void {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < need) cap <<= 1;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  u8(v: number): this {
    this.ensure(1);
    this.buf[this.len++] = v & 0xff;
    return this;
  }

  bytes(arr: ArrayLike<number>): this {
    const n = arr.length;
    this.ensure(n);
    for (let i = 0; i < n; i++) {
      this.buf[this.len++] = arr[i] & 0xff;
    }
    return this;
  }

  uleb(v: number): this {
    let val = v >>> 0;
    this.ensure(5);
    do {
      let b = val & 0x7f;
      val >>>= 7;
      if (val !== 0) b |= 0x80;
      this.buf[this.len++] = b;
    } while (val !== 0);
    return this;
  }

  sleb32(v: number): this {
    let val = v | 0;
    this.ensure(5);
    while (true) {
      const b = val & 0x7f;
      val >>= 7;
      const done = (val === 0 && (b & 0x40) === 0) || (val === -1 && (b & 0x40) !== 0);
      this.buf[this.len++] = done ? b : b | 0x80;
      if (done) break;
    }
    return this;
  }

  sleb64(v: bigint): this {
    let val = BigInt.asIntN(64, v);
    this.ensure(10);
    while (true) {
      const b = Number(val & 0x7fn);
      val >>= 7n;
      const done = (val === 0n && (b & 0x40) === 0) || (val === -1n && (b & 0x40) !== 0);
      this.buf[this.len++] = done ? b : b | 0x80;
      if (done) break;
    }
    return this;
  }

  f32(v: number): this {
    scratchF32[0] = v;
    this.ensure(4);
    this.buf[this.len++] = scratchU8[0];
    this.buf[this.len++] = scratchU8[1];
    this.buf[this.len++] = scratchU8[2];
    this.buf[this.len++] = scratchU8[3];
    return this;
  }

  f64(v: number): this {
    scratchF64[0] = v;
    this.ensure(8);
    for (let i = 0; i < 8; i++) this.buf[this.len++] = scratchU8[i];
    return this;
  }

  str(s: string): this {
    const enc = new TextEncoder().encode(s);
    this.uleb(enc.length);
    this.bytes(enc);
    return this;
  }

  section(id: number, body: ByteBuf): this {
    const data = body.toUint8Array();
    this.u8(id);
    this.uleb(data.length);
    this.bytes(data);
    return this;
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

export class FuncEmitter {
  readonly code = new ByteBuf(512);
  private readonly paramCount: number;
  private readonly extraLocals: ValTypeCode[] = [];

  constructor(params: ValTypeCode[]) {
    this.paramCount = params.length;
  }

  local(t: ValTypeCode): number {
    const idx = this.paramCount + this.extraLocals.length;
    this.extraLocals.push(t);
    return idx;
  }

  locals(t: ValTypeCode, count: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(this.local(t));
    return out;
  }

  encodeBody(): Uint8Array {
    const out = new ByteBuf(64 + 512);
    // Group consecutive locals of identical type for compact encoding
    const groups: Array<{ count: number; type: ValTypeCode }> = [];
    for (const t of this.extraLocals) {
      const last = groups[groups.length - 1];
      if (last && last.type === t) last.count++;
      else groups.push({ count: 1, type: t });
    }
    out.uleb(groups.length);
    for (const g of groups) {
      out.uleb(g.count);
      out.u8(g.type);
    }
    out.bytes(this.code.toUint8Array());
    out.u8(0x0b); // function end
    return out.toUint8Array();
  }

  // --- Control ---
  unreachable(): this { this.code.u8(0x00); return this; }
  nop(): this { this.code.u8(0x01); return this; }
  block(bt: BlockTypeCode = BlockType.void): this { this.code.u8(0x02).u8(bt); return this; }
  loop(bt: BlockTypeCode = BlockType.void): this { this.code.u8(0x03).u8(bt); return this; }
  if_(bt: BlockTypeCode = BlockType.void): this { this.code.u8(0x04).u8(bt); return this; }
  else_(): this { this.code.u8(0x05); return this; }
  end(): this { this.code.u8(0x0b); return this; }
  br(depth: number): this { this.code.u8(0x0c).uleb(depth); return this; }
  br_if(depth: number): this { this.code.u8(0x0d).uleb(depth); return this; }
  return_(): this { this.code.u8(0x0f); return this; }
  call(funcIdx: number): this { this.code.u8(0x10).uleb(funcIdx); return this; }
  drop(): this { this.code.u8(0x1a); return this; }
  select(): this { this.code.u8(0x1b); return this; }

  // --- Locals ---
  get(idx: number): this { this.code.u8(0x20).uleb(idx); return this; }
  set(idx: number): this { this.code.u8(0x21).uleb(idx); return this; }
  tee(idx: number): this { this.code.u8(0x22).uleb(idx); return this; }

  // --- Memory ---
  private mem(op: number, align: number, offset: number): this {
    this.code.u8(op).uleb(align).uleb(offset);
    return this;
  }
  i32_load(offset = 0, align = 2): this { return this.mem(0x28, align, offset); }
  i64_load(offset = 0, align = 3): this { return this.mem(0x29, align, offset); }
  f32_load(offset = 0, align = 2): this { return this.mem(0x2a, align, offset); }
  f64_load(offset = 0, align = 3): this { return this.mem(0x2b, align, offset); }
  i32_load8_s(offset = 0): this { return this.mem(0x2c, 0, offset); }
  i32_load8_u(offset = 0): this { return this.mem(0x2d, 0, offset); }
  i32_load16_u(offset = 0): this { return this.mem(0x2f, 1, offset); }
  i32_store(offset = 0, align = 2): this { return this.mem(0x36, align, offset); }
  i64_store(offset = 0, align = 3): this { return this.mem(0x37, align, offset); }
  f32_store(offset = 0, align = 2): this { return this.mem(0x38, align, offset); }
  f64_store(offset = 0, align = 3): this { return this.mem(0x39, align, offset); }
  i32_store8(offset = 0): this { return this.mem(0x3a, 0, offset); }
  i32_store16(offset = 0): this { return this.mem(0x3b, 1, offset); }

  // --- Constants ---
  i32_const(v: number): this { this.code.u8(0x41).sleb32(v); return this; }
  i64_const(v: bigint): this { this.code.u8(0x42).sleb64(v); return this; }
  f32_const(v: number): this { this.code.u8(0x43).f32(v); return this; }
  f64_const(v: number): this { this.code.u8(0x44).f64(v); return this; }

  // --- i32 ops ---
  i32_eqz(): this { this.code.u8(0x45); return this; }
  i32_eq(): this { this.code.u8(0x46); return this; }
  i32_ne(): this { this.code.u8(0x47); return this; }
  i32_lt_s(): this { this.code.u8(0x48); return this; }
  i32_lt_u(): this { this.code.u8(0x49); return this; }
  i32_gt_s(): this { this.code.u8(0x4a); return this; }
  i32_gt_u(): this { this.code.u8(0x4b); return this; }
  i32_le_s(): this { this.code.u8(0x4c); return this; }
  i32_ge_s(): this { this.code.u8(0x4e); return this; }
  i32_ge_u(): this { this.code.u8(0x4f); return this; }
  i32_add(): this { this.code.u8(0x6a); return this; }
  i32_sub(): this { this.code.u8(0x6b); return this; }
  i32_mul(): this { this.code.u8(0x6c); return this; }
  i32_and(): this { this.code.u8(0x71); return this; }
  i32_or(): this { this.code.u8(0x72); return this; }
  i32_xor(): this { this.code.u8(0x73); return this; }
  i32_shl(): this { this.code.u8(0x74); return this; }
  i32_shr_s(): this { this.code.u8(0x75); return this; }
  i32_shr_u(): this { this.code.u8(0x76); return this; }

  // --- i64 ops ---
  i64_eqz(): this { this.code.u8(0x50); return this; }
  i64_eq(): this { this.code.u8(0x51); return this; }
  i64_lt_s(): this { this.code.u8(0x53); return this; }
  i64_gt_s(): this { this.code.u8(0x55); return this; }
  i64_add(): this { this.code.u8(0x7c); return this; }
  i64_sub(): this { this.code.u8(0x7d); return this; }
  i64_mul(): this { this.code.u8(0x7e); return this; }
  i64_shr_s(): this { this.code.u8(0x87); return this; }

  // --- f32 ops ---
  f32_ne(): this { this.code.u8(0x5c); return this; }
  f32_lt(): this { this.code.u8(0x5d); return this; }
  f32_gt(): this { this.code.u8(0x5e); return this; }
  f32_ge(): this { this.code.u8(0x60); return this; }
  f32_neg(): this { this.code.u8(0x8c); return this; }
  f32_sqrt(): this { this.code.u8(0x91); return this; }
  f32_add(): this { this.code.u8(0x92); return this; }
  f32_sub(): this { this.code.u8(0x93); return this; }
  f32_mul(): this { this.code.u8(0x94); return this; }
  f32_div(): this { this.code.u8(0x95); return this; }

  // --- f64 ops ---
  f64_lt(): this { this.code.u8(0x63); return this; }
  f64_gt(): this { this.code.u8(0x64); return this; }
  f64_le(): this { this.code.u8(0x65); return this; }
  f64_ge(): this { this.code.u8(0x66); return this; }
  f64_neg(): this { this.code.u8(0x9a); return this; }
  f64_floor(): this { this.code.u8(0x9c); return this; }
  f64_sqrt(): this { this.code.u8(0x9f); return this; }
  f64_add(): this { this.code.u8(0xa0); return this; }
  f64_sub(): this { this.code.u8(0xa1); return this; }
  f64_mul(): this { this.code.u8(0xa2); return this; }
  f64_div(): this { this.code.u8(0xa3); return this; }

  // --- Conversions ---
  i32_wrap_i64(): this { this.code.u8(0xa7); return this; }
  i32_trunc_f64_s(): this { this.code.u8(0xaa); return this; }
  i64_extend_i32_s(): this { this.code.u8(0xac); return this; }
  f32_convert_i32_s(): this { this.code.u8(0xb2); return this; }
  f32_demote_f64(): this { this.code.u8(0xb6); return this; }
  f64_convert_i32_s(): this { this.code.u8(0xb7); return this; }
  f64_promote_f32(): this { this.code.u8(0xbb); return this; }
  i64_reinterpret_f64(): this { this.code.u8(0xbd); return this; }
  f64_reinterpret_i64(): this { this.code.u8(0xbf); return this; }

  // Non-trapping trunc & bulk memory (0xFC prefix)
  i32_trunc_sat_f64_s(): this { this.code.u8(0xfc).uleb(2); return this; }
  memory_fill(): this { this.code.u8(0xfc).uleb(11).u8(0x00); return this; }

  // --- SIMD128 (0xFD prefix) ---
  private simd(subOp: number): this {
    this.code.u8(0xfd).uleb(subOp);
    return this;
  }

  v128_load(offset = 0, align = 4): this { this.simd(0); this.code.uleb(align).uleb(offset); return this; }
  v128_load32_splat(offset = 0, align = 2): this { this.simd(9); this.code.uleb(align).uleb(offset); return this; }
  v128_store(offset = 0, align = 4): this { this.simd(11); this.code.uleb(align).uleb(offset); return this; }
  v128_const(bytes16: ArrayLike<number>): this {
    if (bytes16.length !== 16) throw new Error('v128_const requires 16 bytes');
    this.simd(12);
    this.code.bytes(bytes16);
    return this;
  }
  v128_const_i32x4(a: number, b: number, c: number, d: number): this {
    const arr = new Uint8Array(16);
    const dv = new DataView(arr.buffer);
    dv.setInt32(0, a, true);
    dv.setInt32(4, b, true);
    dv.setInt32(8, c, true);
    dv.setInt32(12, d, true);
    return this.v128_const(arr);
  }
  v128_const_f32x4(a: number, b: number, c: number, d: number): this {
    const arr = new Uint8Array(16);
    const dv = new DataView(arr.buffer);
    dv.setFloat32(0, a, true);
    dv.setFloat32(4, b, true);
    dv.setFloat32(8, c, true);
    dv.setFloat32(12, d, true);
    return this.v128_const(arr);
  }
  v128_const_i64x2(a: bigint, b: bigint): this {
    const arr = new Uint8Array(16);
    const dv = new DataView(arr.buffer);
    dv.setBigInt64(0, a, true);
    dv.setBigInt64(8, b, true);
    return this.v128_const(arr);
  }
  v128_const_f64x2(a: number, b: number): this {
    const arr = new Uint8Array(16);
    const dv = new DataView(arr.buffer);
    dv.setFloat64(0, a, true);
    dv.setFloat64(8, b, true);
    return this.v128_const(arr);
  }

  i8x16_shuffle(lanes16: ArrayLike<number>): this {
    if (lanes16.length !== 16) throw new Error('i8x16_shuffle requires 16 lane indices');
    this.simd(13);
    this.code.bytes(lanes16);
    return this;
  }
  i32x4_shuffle(l0: number, l1: number, l2: number, l3: number): this {
    const b: number[] = [];
    for (const l of [l0, l1, l2, l3]) {
      const base = l * 4;
      b.push(base, base + 1, base + 2, base + 3);
    }
    return this.i8x16_shuffle(b);
  }

  i8x16_splat(): this { return this.simd(15); }
  i32x4_splat(): this { return this.simd(17); }
  i64x2_splat(): this { return this.simd(18); }
  f32x4_splat(): this { return this.simd(19); }
  f64x2_splat(): this { return this.simd(20); }

  i32x4_extract_lane(lane: number): this { this.simd(27); this.code.u8(lane); return this; }
  i32x4_replace_lane(lane: number): this { this.simd(28); this.code.u8(lane); return this; }
  i64x2_extract_lane(lane: number): this { this.simd(29); this.code.u8(lane); return this; }
  i64x2_replace_lane(lane: number): this { this.simd(30); this.code.u8(lane); return this; }
  f32x4_extract_lane(lane: number): this { this.simd(31); this.code.u8(lane); return this; }
  f32x4_replace_lane(lane: number): this { this.simd(32); this.code.u8(lane); return this; }
  f64x2_extract_lane(lane: number): this { this.simd(33); this.code.u8(lane); return this; }
  f64x2_replace_lane(lane: number): this { this.simd(34); this.code.u8(lane); return this; }

  // SIMD comparisons
  i32x4_gt_s(): this { return this.simd(59); }
  f32x4_lt(): this { return this.simd(67); }
  f32x4_gt(): this { return this.simd(68); }
  f32x4_ge(): this { return this.simd(70); }

  // SIMD bitwise
  v128_and(): this { return this.simd(78); }
  v128_or(): this { return this.simd(80); }
  v128_bitselect(): this { return this.simd(82); }
  v128_any_true(): this { return this.simd(83); }

  // i8x16 ops
  i8x16_shl(): this { return this.simd(107); }
  i8x16_shr_u(): this { return this.simd(109); }

  // i32x4 ops
  i32x4_bitmask(): this { return this.simd(164); }
  i32x4_add(): this { return this.simd(174); }
  i32x4_sub(): this { return this.simd(177); }
  i32x4_max_s(): this { return this.simd(184); }

  // i64x2 ops
  i64x2_shr_s(): this { return this.simd(204); }
  i64x2_add(): this { return this.simd(206); }
  i64x2_sub(): this { return this.simd(209); }
  i64x2_extmul_low_i32x4_s(): this { return this.simd(220); }
  i64x2_extmul_high_i32x4_s(): this { return this.simd(221); }

  // f32x4 ops
  f32x4_neg(): this { return this.simd(225); }
  f32x4_add(): this { return this.simd(228); }
  f32x4_sub(): this { return this.simd(229); }
  f32x4_mul(): this { return this.simd(230); }

  // f64x2 ops
  f64x2_add(): this { return this.simd(240); }
  f64x2_sub(): this { return this.simd(241); }
  f64x2_mul(): this { return this.simd(242); }

  // SIMD conversions
  f32x4_demote_f64x2_zero(): this { return this.simd(94); }
  f64x2_promote_low_f32x4(): this { return this.simd(95); }
  f32x4_convert_i32x4_s(): this { return this.simd(250); }
}

interface FuncDef {
  name: string;
  params: ValTypeCode[];
  results: ValTypeCode[];
  exported: boolean;
  emitter: FuncEmitter;
}

export class WasmModuleBuilder {
  private readonly funcs: FuncDef[] = [];
  private readonly initialPages: number;
  private readonly maxPages: number;

  constructor(initialPages = 16, maxPages = 512) {
    this.initialPages = initialPages;
    this.maxPages = maxPages;
  }

  addFunction(
    name: string,
    params: ValTypeCode[],
    results: ValTypeCode[],
    build: (f: FuncEmitter) => void,
    exported = true,
  ): number {
    const emitter = new FuncEmitter(params);
    build(emitter);
    const idx = this.funcs.length;
    this.funcs.push({ name, params, results, exported, emitter });
    return idx;
  }

  build(options?: { importSharedMemory?: boolean }): Uint8Array {
    const out = new ByteBuf(4096);
    // Magic + Version 1
    out.bytes([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

    // Deduplicate function signatures
    const sigKeys = new Map<string, number>();
    const sigs: Array<{ params: ValTypeCode[]; results: ValTypeCode[] }> = [];
    const funcTypeIndices: number[] = [];

    for (const fn of this.funcs) {
      const key = `${fn.params.join(',')}>${fn.results.join(',')}`;
      let idx = sigKeys.get(key);
      if (idx === undefined) {
        idx = sigs.length;
        sigKeys.set(key, idx);
        sigs.push({ params: fn.params, results: fn.results });
      }
      funcTypeIndices.push(idx);
    }

    // Section 1: Type
    const typeSec = new ByteBuf(128);
    typeSec.uleb(sigs.length);
    for (const sig of sigs) {
      typeSec.u8(0x60);
      typeSec.uleb(sig.params.length);
      for (const p of sig.params) typeSec.u8(p);
      typeSec.uleb(sig.results.length);
      for (const r of sig.results) typeSec.u8(r);
    }
    out.section(1, typeSec);

    if (options?.importSharedMemory) {
      const imports = new ByteBuf(32);
      imports.uleb(1).str('env').str('memory').u8(2); // memory import
      imports.u8(3).uleb(this.initialPages).uleb(this.maxPages); // shared, bounded
      out.section(2, imports);
    }

    // Section 3: Function
    const funcSec = new ByteBuf(64);
    funcSec.uleb(funcTypeIndices.length);
    for (const ti of funcTypeIndices) funcSec.uleb(ti);
    out.section(3, funcSec);

    if (!options?.importSharedMemory) {
      const memSec = new ByteBuf(16);
      memSec.uleb(1).u8(1).uleb(this.initialPages).uleb(this.maxPages);
      out.section(5, memSec);
    }

    // Section 7: Export
    const expSec = new ByteBuf(256);
    const exportedFuncs = this.funcs
      .map((fn, i) => ({ fn, i }))
      .filter((entry) => entry.fn.exported);
    expSec.uleb(1 + exportedFuncs.length);
    // Export memory
    expSec.str('memory').u8(0x02).uleb(0);
    // Export functions
    for (const { fn, i } of exportedFuncs) {
      expSec.str(fn.name).u8(0x00).uleb(i);
    }
    out.section(7, expSec);

    // Section 10: Code
    const codeSec = new ByteBuf(4096);
    codeSec.uleb(this.funcs.length);
    for (const fn of this.funcs) {
      const body = fn.emitter.encodeBody();
      codeSec.uleb(body.length);
      codeSec.bytes(body);
    }
    out.section(10, codeSec);

    return out.toUint8Array();
  }
}
