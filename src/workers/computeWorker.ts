import { decodeImageBytes } from '../natives/imageDecode';
import { createWasmKernelBackend, type WasmKernelBackend } from '../wasm/kernels';
import { runSabComputeLoop } from '../wasm/sabDispatch';
import type { SectionSlot } from '../wasm/sectionJobs';

interface InitSabMsg {
  section?: SectionSlot;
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

let workerBackend: WasmKernelBackend | null = null;

function getWorkerBackend(): WasmKernelBackend {
  if (workerBackend === null) {
    workerBackend = createWasmKernelBackend();
  }
  return workerBackend;
}

if (typeof self !== 'undefined' && typeof (self as unknown as { postMessage?: unknown }).postMessage === 'function') {
  self.onmessage = (ev: MessageEvent<WorkerReq>) => {
    const msg = ev.data;
    if (msg.type === 'initSab') {
      const backend = getWorkerBackend();
      (self as unknown as { postMessage: (v: unknown) => void }).postMessage({
        type: 'sabReady',
        workerIndex: msg.workerIndex,
        backend: backend.kind,
      });
      runSabComputeLoop(msg.ctrlSab, msg.dataSab, msg.workerIndex, backend, msg.section);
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
        getWorkerBackend().perlinEvalGrid(perms, ci, cf, msg.count, out);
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
}
