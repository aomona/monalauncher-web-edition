// node --test scripts/java-unpack.test.mjs (Node 22.18+ and javac)
// Set UNPACK_CLASS to test a local client's class in place of the fixture.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { compileUnpack, instantiateUnpack, validStorage } from '../src/wasm/javaUnpack.ts';
import { createSectionQueue, createSectionSlot } from '../src/wasm/sectionJobs.ts';
import { SAB_CTRL_STRIDE, SAB_STATE_IDLE, SAB_STATE_SHUTDOWN, SAB_PERLIN_DATA_BYTES } from '../src/natives/perlin.ts';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'java-unpack-'));
  try {
    const source = join(dir, 'Sample.java');
    writeFileSync(source, `package net.minecraft.util;
      class SimpleBitStorage {
        int size, bits, valuesPerLong;
        long[] data;
        long mask;
        void unpack(int[] result) {
          int n = data.length, offset = 0;
          for (int k = 0; k < n - 1; k++) {
            long x = data[k];
            for (int j = 0; j < valuesPerLong; ++j) {
              result[offset+j] = (int)(x & mask);
              x >>>= bits;
            }
            offset += valuesPerLong;
          }
          int rest = size - offset;
          if (rest > 0) {
            long x = data[n-1];
            for (int j = 0; j < rest; ++j) {
              result[offset+j] = (int)(x & mask);
              x >>>= bits;
            }
          }
        }
      }`);
    execFileSync('javac', ['-g:none', source]);
    return readFileSync(join(dir, 'SimpleBitStorage.class'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const bytes = process.env.UNPACK_CLASS ? readFileSync(process.env.UNPACK_CLASS) : fixture();
const compiled = compileUnpack(bytes);
assert.ok(compiled);

test('JVM loops agree with independent BigInt extraction for every width and partial words', () => {
  const slot = createSectionSlot(compiled.module);
  const run = instantiateUnpack(compiled.module, slot.memory);
  for (let b = 1; b <= 32; b++) {
    const vpl = Math.floor(64 / b), mask = 2 ** b - 1;
    for (const size of [1, vpl - 1, vpl, vpl + 1, 4095, 4096]) {
      const words = BigUint64Array.from({ length: Math.ceil(size / vpl) },
        (_, i) => 0x9e3779b97f4a7c15n * BigInt(i + 1));
      const data = new Uint32Array(words.buffer);
      const dest = new Int32Array(slot.memory.buffer, slot.output.byteOffset, size + 1).fill(-42);
      assert.ok(validStorage(data, size, b, vpl, mask | 0));
      slot.input.set(data);
      run(words.length, size, vpl, b);
      for (let i = 0; i < size; i++) {
        const expected = (words[Math.floor(i / vpl)] >> BigInt((i % vpl) * b)) & BigInt(mask);
        assert.equal(dest[i], Number(expected) | 0);
      }
      assert.equal(dest[size], -42);
    }
  }
});

test('reject unknown instructions, invalid control flow and truncated class', () => {
  const start = bytes.indexOf(compiled.code);
  assert.ok(start > 0);
  for (let i = 0; i < compiled.code.length; i++) {
    const changed = Buffer.from(bytes);
    changed[start + i] ^= 0xff;
    assert.equal(compileUnpack(changed), null);
  }
  assert.equal(compileUnpack(bytes.subarray(0, start + 1)), null);
});

test('normal unpack workers leave visibility disabled', () => {
  const slot = createSectionSlot(compiled.module);
  const ctrl = new Int32Array(new SharedArrayBuffer(SAB_CTRL_STRIDE * 4));
  assert.equal(slot.visibility, undefined);
  assert.equal(createSectionQueue(ctrl, [slot]).visibility, undefined);
});

test('real worker jobs use snapshots, reject stale tickets and leave noise memory untouched', async t => {
  const ctrl = new Int32Array(new SharedArrayBuffer(2 * SAB_CTRL_STRIDE * 4));
  const noise = new SharedArrayBuffer(SAB_PERLIN_DATA_BYTES);
  const slots = [createSectionSlot(compiled.module, true), createSectionSlot(compiled.module, true)];
  const q = createSectionQueue(ctrl, slots);
  const dispatch = new URL('../src/wasm/sabDispatch.ts', import.meta.url).href;
  const workers = slots.map((slot, w) => new Worker(new URL('data:text/javascript,' + encodeURIComponent(`
    import { workerData as d } from 'node:worker_threads';
    import { runSabComputeLoop } from '${dispatch}';
    runSabComputeLoop(d.ctrl, d.noise, d.w, undefined, d.slot);
  `)), { workerData: { ctrl: ctrl.buffer, noise, w, slot } }));
  t.after(async () => {
    for (const w of [0, 1]) {
      Atomics.store(ctrl, w * SAB_CTRL_STRIDE, SAB_STATE_SHUTDOWN);
      Atomics.notify(ctrl, w * SAB_CTRL_STRIDE);
    }
    await Promise.all(workers.map(w => w.terminate()));
  });
  async function idle() {
    for (const w of [0, 1]) {
      const base = w * SAB_CTRL_STRIDE;
      const state = Atomics.load(ctrl, base);
      if (state !== SAB_STATE_IDLE) await Atomics.waitAsync(ctrl, base, state, 3000).value;
      assert.equal(Atomics.load(ctrl, base), SAB_STATE_IDLE);
    }
  }
  await idle();
  const palette = Array.from({ length: 16 }, (_, i) => ({ vt: { C: 7 }, solid: i === 3 }));
  const s = { k: 1, sz: 4096, u32: new Uint32Array(512), b: 4, vpl: 16, m32: 15,
    pk: 2, pal: { entries: palette, count: 16 }, pa: 'entries', ps: 'count' };
  assert.equal(q.submit({ ...s, sz: 64 }), null);
  assert.equal(q.submit({ ...s, u32: new Uint32Array(4) }), null);
  assert.equal(q.submit({ ...s, m32: 7 }), null);
  s.u32.fill(0x76543210);
  const first = q.submit(s, () => ({ solidRender: 'solid' }));
  s.u32.fill(0xfedcba98);
  const second = q.submit(s);
  s.u32.fill(0);
  await idle();
  // Each group of 8 palette IDs places one opaque block at index 3.
  const graph = new BigInt64Array(64).fill(0x0808080808080808n);
  assert.ok(q.visibility.resolve(graph) > 0);
  assert.equal(q.stats.visibility.hits, 1);
  assert.ok(graph.every(word => word === -1n));
  const a = [], b = [];
  assert.equal(q.consume(first, s, a), true);
  assert.equal(q.consume(second, { ...s, pk: 3, bm: { ids: palette }, fb: 'ids' }, b), true);
  for (let i = 0; i < 4096; i++) {
    assert.equal(a[i], palette[i % 8]);
    assert.equal(b[i], palette[8 + i % 8]);
  }
  const lithium = { ...s, pk: 4, pal: { entries: palette, count: 7 } };
  s.u32.fill(0x76543210);
  const third = q.submit(lithium);
  assert.equal(q.consume(first, s, []), false);
  await idle();
  const c = [];
  assert.equal(q.consume(third, lithium, c), true);
  assert.equal(c[6], palette[6]);
  assert.equal(c[7], undefined); // unresolved IDs are left for Java recovery
  assert.equal(q.consume(first, s, []), false);
  assert.deepEqual(q.stats.byWorker, [2, 1]);
  assert.ok(new Uint8Array(noise).every(v => v === 0));
});
