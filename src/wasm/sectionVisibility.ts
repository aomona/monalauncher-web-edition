// 16³ cells, x + 16*z + 256*y, one bit per cell. Java Direction order:
// down, up, north, south, west, east. Pack unordered face pairs (including
// self visibility) into the lower 21 bits of a Java int.
export const VIS_WORDS = 128;
const faces = new Uint8Array(4096);
const pairs = new Int32Array(64);
for (let i = 0; i < 4096; i++) {
  const x = i & 15, z = (i >>> 4) & 15, y = i >>> 8;
  faces[i] = (y === 0 ? 1 : y === 15 ? 2 : 0) |
    (z === 0 ? 4 : z === 15 ? 8 : 0) | (x === 0 ? 16 : x === 15 ? 32 : 0);
}
for (let mask = 0; mask < 64; mask++) {
  let bit = 1;
  for (let a = 0; a < 6; a++) {
    for (let b = a; b < 6; b++, bit <<= 1) {
      if ((mask & (1 << a)) && (mask & (1 << b))) pairs[mask] |= bit;
    }
  }
}

// Synchronous and private to each worker. Mark on enqueue, so the queue
// cannot overflow. Leave sealed internal cavities unvisited like VisGraph.
const queue = new Uint16Array(4096);
export function traceVisibility(visited: Uint32Array): number {
  let result = 0, tail = 0;
  function push(i: number) {
    const w = i >>> 5, bit = 1 << (i & 31);
    if (visited[w] & bit) return;
    visited[w] |= bit;
    queue[tail++] = i;
  }
  for (let start = 0; start < 4096; start++) {
    if (!faces[start] || (visited[start >>> 5] & (1 << (start & 31)))) continue;
    tail = 0;
    push(start);
    let mask = 0;
    for (let head = 0; head < tail; head++) {
      const i = queue[head], edge = faces[i];
      mask |= edge;
      if (!(edge & 1)) push(i - 256);
      if (!(edge & 2)) push(i + 256);
      if (!(edge & 4)) push(i - 16);
      if (!(edge & 8)) push(i + 16);
      if (!(edge & 16)) push(i - 1);
      if (!(edge & 32)) push(i + 1);
    }
    result |= pairs[mask];
  }
  return result;
}

// The first 32 KiB hold packed words and IDs. Leave 1 KiB for the existing
// unpack status. Keep a short history because multiple section builds can
// interleave on the same worker before VisGraph.resolve runs.
export function visibilityViews(buffer: ArrayBufferLike) {
  const solid = new Uint8Array(buffer, 33 * 1024, 256);
  const current = new Int32Array(buffer, solid.byteOffset + solid.byteLength, 1);
  current[0] = -1;
  const history = Array.from({ length: 4 }, (_, index) => {
    const offset = 34 * 1024 + index * 1088;
    const opaque = new Uint32Array(buffer, offset, VIS_WORDS);
    const visited = new Uint32Array(buffer, offset + opaque.byteLength, VIS_WORDS);
    const result = new Int32Array(buffer, offset + 2 * opaque.byteLength, 1);
    result[0] = -1;
    return { opaque, visited, result };
  });
  return { solid, current, history };
}

type Views = ReturnType<typeof visibilityViews>;

// Only the game worker reserves a slot and reads its published result. This
// prevents a new writer racing a comparison of the full 512-byte input.
export function reservePrediction(views: Views, index: number) {
  if (index >= 0) Atomics.store(views.history[index].result, 0, -1);
  Atomics.store(views.current, 0, index);
}

export function predictVisibility(views: Views, ids: Int32Array) {
  const index = Atomics.load(views.current, 0);
  if (index < 0) return;
  const { solid } = views;
  const { opaque, visited, result } = views.history[index];
  let count = 0;
  for (let w = 0; w < VIS_WORDS; w++) {
    let word = 0;
    for (let j = 0; j < 32; j++) {
      const bit = solid[ids[w * 32 + j]];
      word |= bit << j;
      count += bit;
    }
    opaque[w] = word;
  }
  if (count < 256 || count === 4096) return;
  visited.set(opaque);
  Atomics.store(result, 0, traceVisibility(visited));
}

export function createVisibilityResolver(slots: Views[]) {
  const history = slots.flatMap(slot => slot.history);
  const stats = { hits: 0, inline: 0, fallback: 0 };
  function resolve(cells: BigInt64Array) {
    if (!(cells instanceof BigInt64Array) || cells.length !== 64) {
      stats.fallback++;
      return -1;
    }
    const words = new Uint32Array(cells.buffer, cells.byteOffset, VIS_WORDS);
    // The prediction is only a hint. Test the complete opacity mask to handle
    // modded block behavior and concurrent builds of unrelated sections.
    next: for (const slot of history) {
      const result = Atomics.load(slot.result, 0);
      if (result < 0) continue;
      for (let w = 0; w < VIS_WORDS; w++) {
        if (words[w] !== slot.opaque[w]) continue next;
      }
      words.set(slot.visited);
      stats.hits++;
      return result;
    }
    stats.inline++;
    return traceVisibility(words);
  }
  return { resolve, stats };
}
