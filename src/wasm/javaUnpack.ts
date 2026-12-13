import { ValType, WasmModuleBuilder } from './wasmEmitter.ts';

export const STORAGE_CLASS = 'net/minecraft/util/SimpleBitStorage';
export const SECTION_SIZE = 4096;
export const OUTPUT = SECTION_SIZE * 4; // At most one long per two entries (bits <= 32).

// Read the Code attribute and resolve symbolic field references. Constant pool
// indices can differ between releases. No game bytecode is bundled with the app.
function readUnpack(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const u1 = () => view.getUint8(pos++);
  const u2 = () => { pos += 2; return view.getUint16(pos - 2); };
  const u4 = () => { pos += 4; return view.getUint32(pos - 4); };
  if (u4() !== 0xcafebabe) throw Error();
  pos += 4;
  const count = u2();
  const strings = new Map<number, string>();
  const classes = new Map<number, number>();
  const fields = new Map<number, [number, number]>();
  const names = new Map<number, [number, number]>();
  const decoder = new TextDecoder();
  for (let i = 1; i < count; i++) {
    switch (u1()) {
      case 1: {
        const length = u2();
        strings.set(i, decoder.decode(bytes.subarray(pos, pos + length)));
        pos += length;
        break;
      }
      case 7: classes.set(i, u2()); break;
      case 9: fields.set(i, [u2(), u2()]); break;
      case 12: names.set(i, [u2(), u2()]); break;
      case 5: case 6: pos += 8; i++; break;
      case 3: case 4: case 10: case 11: case 17: case 18: pos += 4; break;
      case 8: case 16: case 19: case 20: pos += 2; break;
      case 15: pos += 3; break;
      default: throw Error();
    }
  }
  u2();
  const owner = u2();
  if (strings.get(classes.get(owner)!) !== STORAGE_CLASS) throw Error();
  u2();
  const interfaces = u2();
  pos += 2 * interfaces;
  for (const methods of [false, true]) {
    for (let i = u2(); i > 0; i--) {
      const flags = u2(), name = strings.get(u2()), desc = strings.get(u2());
      for (let j = u2(); j > 0; j--) {
        const attr = strings.get(u2()), length = u4();
        if (methods && name === 'unpack' && desc === '([I)V' && attr === 'Code') {
          const end = pos + length;
          pos += 4;
          const len = u4();
          if ((flags & 0x0128) || len > 512 || pos + len + 4 > end || end > bytes.length) throw Error();
          const code = bytes.slice(pos, pos + len);
          pos += len;
          if (u2() !== 0) throw Error(); // exception handlers
          return { code, field(index: number) {
            const [cls, id] = fields.get(index)!;
            if (cls !== owner) throw Error();
            const [key, type] = names.get(id)!;
            return strings.get(key) + ':' + strings.get(type);
          } };
        }
        pos += length;
      }
    }
  }
  throw Error();
}

// Restricted JVM -> Wasm compiler. Only accept the two nested counted loops
// followed by a bounded tail. Check all edges before exposing the module.
// Object fields become scalar arguments, long[] and int[] occupy disjoint ranges.
export function compileUnpack(bytes: Uint8Array) {
  try {
    const { code, field } = readUnpack(bytes);
    const m = new WasmModuleBuilder(1, 1);
    const { i32, i64 } = ValType;
    m.addFunction('unpack', [i32, i32, i32, i32], [], f => {
      const [length, size, perLong, bits] = [0, 1, 2, 3];
      const [base, word, index] = f.locals(i32, 3);
      const value = f.local(i64);
      const mask = f.local(i64);
      let pc = 0;
      function expect(...ops: number[]) {
        for (const op of ops) if (code[pc++] !== op) throw Error();
      }
      function loadField(name: string) {
        expect(0x2a, 0xb4); // aload_0, getfield
        if (field(code[pc++] * 256 + code[pc++]) !== name) throw Error();
      }
      function branch(op: number) {
        const start = pc;
        expect(op);
        const delta = code[pc++] * 256 + code[pc++];
        return start + (delta << 16 >> 16);
      }
      function at(target: number) { if (pc !== target) throw Error(); }
      function loopEnd(head: number, local: number, slot: number) {
        expect(0x84, slot, 1); // iinc
        f.get(local).i32_const(1).i32_add().set(local);
        if (branch(0xa7) !== head) throw Error();
        f.br(0).end().end();
      }
      function emitValues(tail: boolean) {
        expect(0x2f, 0x37, 5, 0x03, 0x36, 7); // laload, lstore, iconst_0, istore
        f.i32_const(3).i32_shl().i64_load().set(value).i32_const(0).set(index);
        const head = pc;
        expect(0x15, 7);
        f.block().loop().get(index);
        if (tail) { expect(0x15, 4); f.get(word); }
        else { loadField('valuesPerLong:I'); f.get(perLong); }
        const end = branch(0xa2); // if_icmpge
        f.i32_ge_s().br_if(1);
        expect(0x2b, 0x1d, 0x15, 7, 0x60); // output[base + index]
        f.get(base).get(index).i32_add().i32_const(2).i32_shl();
        expect(0x16, 5);
        loadField('mask:J');
        expect(0x7f, 0x88, 0x4f); // land, l2i, iastore
        f.get(value).get(mask).code.u8(0x83);
        f.i32_wrap_i64().i32_store(OUTPUT);
        expect(0x16, 5);
        loadField('bits:I');
        f.get(value).get(bits).i64_extend_i32_s();
        switch (code[pc++]) {
          case 0x7b: f.i64_shr_s(); break; // lshr
          case 0x7d: f.code.u8(0x88); break; // lushr
          default: throw Error();
        }
        expect(0x37, 5);
        f.set(value);
        loopEnd(head, index, 7);
        at(end);
      }

      // mask = (1L << bits) - 1, verified by caller
      f.i64_const(1n).get(bits).i64_extend_i32_s().code.u8(0x86);
      f.i64_const(1n).i64_sub().set(mask);
      loadField('data:[J');
      expect(0xbe, 0x3d, 0x03, 0x3e, 0x03, 0x36, 4);
      // arraylength is a parameter, Wasm locals start at zero.
      const head = pc;
      expect(0x15, 4, 0x1c, 0x04, 0x64);
      const end = branch(0xa2);
      f.block().loop().get(word).get(length).i32_const(1).i32_sub().i32_ge_s().br_if(1);
      loadField('data:[J');
      expect(0x15, 4);
      f.get(word);
      emitValues(false);
      expect(0x1d);
      loadField('valuesPerLong:I');
      expect(0x60, 0x3e);
      f.get(base).get(perLong).i32_add().set(base);
      loopEnd(head, word, 4);
      at(end);
      loadField('size:I');
      expect(0x1d, 0x64, 0x36, 4, 0x15, 4);
      const done = branch(0x9e); // ifle
      f.get(size).get(base).i32_sub().tee(word).i32_const(0).i32_gt_s().if_();
      loadField('data:[J');
      expect(0x1c, 0x04, 0x64);
      f.get(length).i32_const(1).i32_sub();
      emitValues(true);
      f.end();
      at(done);
      expect(0xb1);
      at(code.length);
    });
    return { code, module: new WebAssembly.Module(Uint8Array.from(m.build({ importSharedMemory: true }))) };
  } catch {
    return null;
  }
}

export function validStorage(input: Uint32Array, size: number, bits: number, perLong: number, mask: number) {
  return Number.isInteger(size) && size > 0 && size <= SECTION_SIZE &&
    Number.isInteger(bits) && bits >= 1 && bits <= 32 &&
    perLong === Math.floor(64 / bits) && mask === ((2 ** bits - 1) | 0) &&
    input.length === Math.ceil(size / perLong) * 2;
}

export function instantiateUnpack(module: WebAssembly.Module, memory: WebAssembly.Memory) {
  const { unpack } = new WebAssembly.Instance(module, { env: { memory } }).exports;
  return unpack as (length: number, size: number, perLong: number, bits: number) => void;
}
