import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVisibilityResolver, predictVisibility, reservePrediction, traceVisibility, visibilityViews,
} from '../src/wasm/sectionVisibility.ts';

// Independent coordinate-based search. Compare the complete visited bitset as
// well as the six-by-six matrix, including diagonal entries.
function reference(cells) {
  const seen = Uint8Array.from(cells);
  const connected = new Set();
  const dirs = [[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
  function visit(x, y, z, stack) {
    const i = x + 16*z + 256*y;
    if (!seen[i]) {
      seen[i] = 1;
      stack.push([x, y, z]);
    }
  }
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
    if (x && y && z && x < 15 && y < 15 && z < 15) continue;
    const stack = [], edges = new Set();
    visit(x, y, z, stack);
    while (stack.length) {
      const [i, j, k] = stack.pop();
      for (const [face, [dx,dy,dz]] of dirs.entries()) {
        const a = i+dx, b = j+dy, c = k+dz;
        if (a < 0 || a > 15 || b < 0 || b > 15 || c < 0 || c > 15) edges.add(face);
        else visit(a, b, c, stack);
      }
    }
    for (const a of edges) for (const b of edges) connected.add(a*6+b);
  }
  let mask = 0, bit = 0;
  for (let a = 0; a < 6; a++) for (let b = a; b < 6; b++, bit++) {
    if (connected.has(a*6+b)) mask |= 1 << bit;
  }
  return [mask, pack(seen)];
}
function pack(cells) {
  const words = new Uint32Array(128);
  cells.forEach((v,i) => { words[i >>> 5] |= v << (i & 31); });
  return words;
}
function check(cells) {
  const input = pack(cells);
  assert.deepEqual([traceVisibility(input), input], reference(cells));
}

test('visibility agrees for planes, isolated cavities, corners and random occupancy', () => {
  const cells = new Uint8Array(4096);
  check(cells);
  check(cells.fill(1));
  cells[0] = cells[4095] = cells[1825] = 0;
  check(cells);
  for (const stride of [1, 16, 256]) {
    for (let i = 0; i < 4096; i++) cells[i] = ((i / stride) & 15) === 8;
    check(cells);
  }
  let seed = 100;
  for (let i = 1; i < 40; i++) {
    for (let j = 0; j < 4096; j++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      cells[j] = seed / 2**32 < i/40;
    }
    check(cells);
  }
});

test('a late prediction or one changed cell always uses the actual graph', () => {
  const views = visibilityViews(new SharedArrayBuffer(65536));
  const resolver = createVisibilityResolver([views]);
  const cells = Int32Array.from({length: 4096}, (_, i) => (i & 15) === 8 ? 1 : 0);
  function resolve() {
    const words = pack(cells);
    const result = resolver.resolve(new BigInt64Array(words.buffer));
    assert.deepEqual([result, words], reference(cells));
  }
  resolve();
  views.solid[1] = 1;
  reservePrediction(views, 0);
  predictVisibility(views, cells);
  reservePrediction(views, 1);
  predictVisibility(views, new Int32Array(4096));
  resolve();
  cells[4088] = 0;
  resolve();
  cells[4088] = 1;
  reservePrediction(views, 0);
  resolve();
  assert.equal(resolver.resolve(new BigInt64Array(63)), -1);
  assert.deepEqual(resolver.stats, { hits: 1, inline: 3, fallback: 1 });
});
