// Run with node --test scripts/texel-uploads.test.mjs (Node 22.18+).
import assert from 'node:assert/strict';
import test from 'node:test';
import { TexelUploads } from '../src/natives/texelUploads.ts';

test('sparse chunk edits do not resubmit the whole 64 MiB texture', () => {
  const shadow = new Uint8Array(64 * 1024 * 1024);
  const edits = new TexelUploads(shadow.length);
  const texture = { width: 1024, height: 4096 };
  const calls = [];
  const queue = {
    writeTexture({ origin }, data, layout, size) {
      calls.push([origin[1], data.byteLength, size[1]]);
      assert.equal(layout.bytesPerRow, 16384);
      assert.equal(data.buffer, shadow.buffer);
      assert.equal(data.byteOffset, origin[1] * 16384);
    },
  };
  edits.mark(shadow.length - 8, 8);
  edits.mark(16380, 8);
  edits.mark(6, 4);
  edits.mark(6, 4);
  edits.flush(queue, texture, shadow, 16384);
  edits.flush(queue, texture, shadow, 16384);
  assert.deepEqual(calls, [[0, 32768, 2], [4095, 16384, 1]]);
});

test('partial uploads remain byte-identical to a full upload including row padding', () => {
  const shadow = new Uint8Array(16384 * 7 + 132);
  const edits = new TexelUploads(shadow.length);
  for (const bytesPerRow of [1024, 2048, 4096, 8192, 16384]) {
    const texture = { width: 1024, height: Math.ceil(shadow.length / bytesPerRow) };
    const gpu = new Uint8Array(texture.height * bytesPerRow);
    const queue = {
      writeTexture({ origin }, data, layout, size) {
        assert.deepEqual(size, [texture.width, data.length / bytesPerRow, 1]);
        gpu.set(data, origin[1] * layout.bytesPerRow);
      },
    };
    edits.mark(0, shadow.length);
    for (let i = 1; i <= 50; i++) {
      const offset = (i * 19387) % shadow.length;
      const end = Math.min(shadow.length, offset + 6311);
      shadow.fill(i, offset, end);
      edits.mark(offset, end - offset);
      shadow[shadow.length - 1] = i;
      edits.mark(shadow.length - 1, 1);
      edits.flush(queue, texture, shadow, bytesPerRow);
      assert.deepEqual(gpu.subarray(0, shadow.length), shadow);
      assert.ok(gpu.subarray(shadow.length).every(byte => byte === 0));
    }
  }
});
