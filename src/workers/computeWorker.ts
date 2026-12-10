import { decodeImageBytes } from '../natives/imageDecode';
import {
  evalPerlinSample,
  SAB_CTRL_STRIDE,
  SAB_OP_PERLIN_GRID,
  SAB_PERLIN_COORDS_FLOAT_OFFSET,
  SAB_PERLIN_COORDS_INT_OFFSET,
  SAB_PERLIN_OUT_FLOAT_OFFSET,
} from '../natives/perlin';

interface InitSabMsg {
  type: 'initSab';
  ctrlSab: SharedArrayBuffer;
  dataSab: SharedArrayBuffer;
  workerIndex: number;
}

interface DecodeImageMsg {
  type: 'decodeImage';
  id: number;
  bytes: ArrayBuffer;
  desiredComp: number;
}

interface TranslateWgslMsg {
  type: 'translateWgsl';
  id: number;
  irBytes: ArrayBuffer;
  flipClipY?: boolean;
  uniformBindings?: Array<[string, number]>;
}

interface PerlinGridMsg {
  type: 'perlinGrid';
  id: number;
  perms: ArrayBuffer;
  coordsInt: ArrayBuffer;
  coordsFloat: ArrayBuffer;
  count: number;
}

type WorkerReq = InitSabMsg | DecodeImageMsg | TranslateWgslMsg | PerlinGridMsg;

function runSabLoop(ctrlSab: SharedArrayBuffer, dataSab: SharedArrayBuffer, workerIndex: number): void {
  const ctrl = new Int32Array(ctrlSab);
  const dataI32 = new Int32Array(dataSab);
  const dataF32 = new Float32Array(dataSab);
  const base = workerIndex * SAB_CTRL_STRIDE;

  while (true) {
    const state = Atomics.load(ctrl, base);
    if (state === -1) break;
    if (state === 1) {
      const op = Atomics.load(ctrl, base + 1);
      if (op === SAB_OP_PERLIN_GRID) {
        const start = Atomics.load(ctrl, base + 2);
        const end = Atomics.load(ctrl, base + 3);
        for (let i = start; i < end; i++) {
          const ci = SAB_PERLIN_COORDS_INT_OFFSET + i * 3;
          const cf = SAB_PERLIN_COORDS_FLOAT_OFFSET + i * 4;
          dataF32[SAB_PERLIN_OUT_FLOAT_OFFSET + i] = evalPerlinSample(
            dataI32,
            dataI32[ci],
            dataI32[ci + 1],
            dataI32[ci + 2],
            dataF32[cf],
            dataF32[cf + 1],
            dataF32[cf + 2],
            dataF32[cf + 3],
          );
        }
      }
      Atomics.store(ctrl, base, 2);
      Atomics.notify(ctrl, base, 1);
      continue;
    }
    Atomics.wait(ctrl, base, state);
  }
}

self.onmessage = (ev: MessageEvent<WorkerReq>) => {
  const msg = ev.data;
  if (msg.type === 'initSab') {
    (self as unknown as { postMessage: (v: unknown) => void }).postMessage({
      type: 'sabReady',
      workerIndex: msg.workerIndex,
    });
    runSabLoop(msg.ctrlSab, msg.dataSab, msg.workerIndex);
    return;
  }

  if (msg.type === 'decodeImage') {
    try {
      const res = decodeImageBytes(new Uint8Array(msg.bytes), msg.desiredComp);
      const ab =
        res.data.byteOffset === 0 &&
        res.data.byteLength === res.data.buffer.byteLength &&
        res.data.buffer instanceof ArrayBuffer
          ? res.data.buffer
          : new Uint8Array(res.data).buffer;
      (self as unknown as { postMessage: (v: unknown, t: Transferable[]) => void }).postMessage(
        {
          id: msg.id,
          ok: true,
          width: res.width,
          height: res.height,
          srcChannels: res.srcChannels,
          outputChannels: res.outputChannels,
          data: ab,
        },
        [ab],
      );
    } catch (err) {
      self.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'translateWgsl') {
    void (async () => {
      try {
        const [{ unpackShaderIr }, { translateIrToWgsl }] = await Promise.all([
          import('../natives/shader'),
          import('../natives/wgsl'),
        ]);
        const ir = unpackShaderIr(new Int8Array(msg.irBytes), 0, msg.irBytes.byteLength);
        const uniformBindingMap = msg.uniformBindings ? new Map<string, number>(msg.uniformBindings) : undefined;
        const result = translateIrToWgsl(ir, { flipClipY: msg.flipClipY ?? true, uniformBindingMap });
        self.postMessage({ id: msg.id, ok: true, result });
      } catch (err) {
        self.postMessage({
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return;
  }

  if (msg.type === 'perlinGrid') {
    try {
      const perms = new Int32Array(msg.perms);
      const ci = new Int32Array(msg.coordsInt);
      const cf = new Float32Array(msg.coordsFloat);
      const out = new Float32Array(msg.count);
      for (let i = 0; i < msg.count; i++) {
        out[i] = evalPerlinSample(
          perms,
          ci[i * 3],
          ci[i * 3 + 1],
          ci[i * 3 + 2],
          cf[i * 4],
          cf[i * 4 + 1],
          cf[i * 4 + 2],
          cf[i * 4 + 3],
        );
      }
      (self as unknown as { postMessage: (v: unknown, t: Transferable[]) => void }).postMessage(
        { id: msg.id, ok: true, out: out.buffer },
        [out.buffer],
      );
    } catch (err) {
      self.postMessage({
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
