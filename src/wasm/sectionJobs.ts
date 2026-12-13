import { SAB_CTRL_STRIDE, SAB_STATE_BUSY, SAB_STATE_IDLE } from '../natives/perlin.ts';
import { createVisibilityResolver, predictVisibility, reservePrediction, visibilityViews } from './sectionVisibility.ts';
import { instantiateUnpack, OUTPUT, SECTION_SIZE, validStorage } from './javaUnpack.ts';

export const SAB_OP_JAVA_UNPACK = 4;

// Never reuse the noise buffers. A section job may still be in flight when
// the synchronous Perlin dispatcher next runs. Each worker owns a separate slot.
export interface SectionSlot {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  input: Uint32Array;
  output: Int32Array;
  status: Int32Array;
  visibility?: ReturnType<typeof visibilityViews>;
}

export function createSectionSlot(module: WebAssembly.Module, enableVisibility = false): SectionSlot {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
  const { buffer } = memory;
  return {
    module, memory,
    visibility: enableVisibility ? visibilityViews(buffer) : undefined,
    input: new Uint32Array(buffer, 0, SECTION_SIZE),
    output: new Int32Array(buffer, OUTPUT, SECTION_SIZE),
    status: new Int32Array(buffer, OUTPUT + SECTION_SIZE * 4, 1),
  };
}

export function createSectionRunner(slot: SectionSlot) {
  const run = instantiateUnpack(slot.module, slot.memory);
  return (bits: number, perLong: number) => {
    run(Math.ceil(SECTION_SIZE / perLong), SECTION_SIZE, perLong, bits);
    Atomics.store(slot.status, 0, 1);
    if (slot.visibility) predictVisibility(slot.visibility, slot.output);
  };
}

interface Ticket { slot: SectionSlot; expired: boolean }
interface Storage {
  k: number; sz: number; u32: Uint32Array; b: number; vpl: number; m32: number;
  pk: number; pal: Record<string, unknown[]>; pa: string; ps: string;
  bm: Record<string, unknown[]>; fb: string;
}

type FieldMap = (classId: number) => Record<string, string>;

function snapshotOpacity(s: Storage, target: Uint8Array, fields: FieldMap) {
  if (s.b > 8) return false;
  const palette = s.pk === 3 ? s.bm[s.fb] : s.pal[s.pa];
  if (!palette) return false;
  const limit = Math.min(palette.length, 1 << s.b);
  target.fill(0);
  for (let i = 0; i < limit; i++) {
    const state = palette[i] as { vt?: { C: number }; [key: string]: unknown } | null;
    if (!state) continue;
    const solid = state.vt?.C && fields(state.vt.C).solidRender;
    if (!solid) return false;
    target[i] = state[solid] ? 1 : 0;
  }
  return true;
}

export function createSectionQueue(ctrl: Int32Array, slots: SectionSlot[]) {
  const views = slots.flatMap(slot => slot.visibility ? [slot.visibility] : []);
  const visibility = views.length ? createVisibilityResolver(views) : undefined;
  const tickets: Ticket[] = [];
  const nextPrediction = slots.map(() => 0);
  const stats = { visibility: visibility?.stats, scheduled: 0, consumed: 0, missed: 0, byWorker: slots.map(() => 0) };
  let next = 0;
  function submit(s: Storage, fields?: FieldMap) {
    if (s.k !== 1 || s.sz !== SECTION_SIZE || (s.pk !== 2 && s.pk !== 3 && s.pk !== 4) ||
        !validStorage(s.u32, s.sz, s.b, s.vpl, s.m32)) return null;
    for (let i = 0; i < slots.length; i++) {
      const w = (next + i) % slots.length;
      const base = w * SAB_CTRL_STRIDE;
      if (Atomics.load(ctrl, base) !== SAB_STATE_IDLE) continue;
      next = (w + 1) % slots.length;
      const slot = slots[w];
      if (tickets[w]) tickets[w].expired = true;
      const ticket = tickets[w] = { slot, expired: false };
      slot.input.set(s.u32);
      if (slot.visibility) {
        const predict = fields && snapshotOpacity(s, slot.visibility.solid, fields);
        const index = predict ? nextPrediction[w] : -1;
        reservePrediction(slot.visibility, index);
        if (predict) nextPrediction[w] = (index + 1) % slot.visibility.history.length;
      }
      Atomics.store(slot.status, 0, 0);
      Atomics.store(ctrl, base + 1, SAB_OP_JAVA_UNPACK);
      Atomics.store(ctrl, base + 2, s.b);
      Atomics.store(ctrl, base + 3, s.vpl);
      Atomics.store(ctrl, base, SAB_STATE_BUSY);
      Atomics.notify(ctrl, base, 1);
      stats.scheduled++;
      stats.byWorker[w]++;
      return ticket;
    }
    return null;
  }

  // Called only for immutable SectionCopy snapshots. The game worker is the
  // sole producer, so a live slot cannot be recycled while reading its result.
  function consume(ticket: Ticket, s: Storage, flat: unknown[]) {
    if (ticket.expired || Atomics.load(ticket.slot.status, 0) !== 1) {
      stats.missed++;
      return false;
    }
    const palette = s.pk !== 3 ? s.pal[s.pa] : s.bm[s.fb];
    if (!palette) return false;
    const limit = s.pk !== 3 ? Number(s.pal[s.ps]) : palette.length;
    const ids = ticket.slot.output;
    for (let i = 0; i < SECTION_SIZE; i++) {
      const id = ids[i];
      if (id >= 0 && id < limit) flat[i] = palette[id] ?? undefined;
    }
    stats.consumed++;
    return true;
  }
  return { submit, consume, stats, visibility };
}
