import {
  NET_RX_RING_HDR_BYTES,
  NET_RX_RING_CAP,
  NET_RX_RING_MASK,
  NET_IDX_WRITE,
  NET_IDX_READ,
  NET_IDX_OVERFLOW,
  NET_IDX_WAKE,
  NET_IDX_TX_PAUSED,
  type WsCandidate,
  type NetWorkerReq,
  type NetWorkerRes,
} from './protocol';

const WS_WRITE_HIGH_WATERMARK = 2 * 1024 * 1024;

interface WorkerSocketState {
  id: number;
  state: 'connecting' | 'open' | 'closed' | 'error';
  ws: WebSocket | null;
  rxHdr: Int32Array | null;
  rxData: Uint8Array | null;
  overflowChunks: Uint8Array[];
  overflowHead: number;
  rxShutdown: boolean;
  txShutdown: boolean;
  backpressureTimer: number | null;
  hostPort: string;
  logPrefix: string;
  lastError: string | null;
}

const sockets = new Map<number, WorkerSocketState>();

function post(msg: NetWorkerRes, transfer?: Transferable[]): void {
  const g = self as unknown as { postMessage: (v: unknown, t?: Transferable[]) => void };
  if (transfer && transfer.length > 0) {
    g.postMessage(msg, transfer);
  } else {
    g.postMessage(msg);
  }
}

function writeRingChunk(ch: WorkerSocketState, bytes: Uint8Array): number {
  const hdr = ch.rxHdr;
  const ring = ch.rxData;
  if (!hdr || !ring || bytes.byteLength === 0) return 0;

  let wp = Atomics.load(hdr, NET_IDX_WRITE);
  const rp = Atomics.load(hdr, NET_IDX_READ);
  const free = (rp - wp - 1) & NET_RX_RING_MASK;
  if (free <= 0) return 0;

  const toWrite = Math.min(free, bytes.byteLength);
  const firstPart = Math.min(toWrite, NET_RX_RING_CAP - wp);
  ring.set(bytes.subarray(0, firstPart), wp);
  if (toWrite > firstPart) {
    ring.set(bytes.subarray(firstPart, toWrite), 0);
  }
  wp = (wp + toWrite) & NET_RX_RING_MASK;
  Atomics.store(hdr, NET_IDX_WRITE, wp);
  return toWrite;
}

function flushOverflowIntoRing(ch: WorkerSocketState): number {
  const hdr = ch.rxHdr;
  if (!hdr || ch.rxShutdown || ch.state === 'closed') return 0;
  let totalWritten = 0;
  while (ch.overflowHead < ch.overflowChunks.length) {
    const head = ch.overflowChunks[ch.overflowHead];
    const written = writeRingChunk(ch, head);
    if (written === 0) break;
    totalWritten += written;
    if (written === head.length) {
      ch.overflowChunks[ch.overflowHead] = undefined as unknown as Uint8Array;
      ch.overflowHead++;
    } else {
      ch.overflowChunks[ch.overflowHead] = head.subarray(written);
      break;
    }
  }
  if (ch.overflowHead >= ch.overflowChunks.length) {
    ch.overflowChunks.length = 0;
    ch.overflowHead = 0;
    Atomics.store(hdr, NET_IDX_OVERFLOW, 0);
  } else {
    if (ch.overflowHead >= 32 && ch.overflowHead * 2 >= ch.overflowChunks.length) {
      ch.overflowChunks = ch.overflowChunks.slice(ch.overflowHead);
      ch.overflowHead = 0;
    }
    Atomics.store(hdr, NET_IDX_OVERFLOW, 1);
  }
  return totalWritten;
}

function enqueueRxBytes(ch: WorkerSocketState, bytes: Uint8Array): void {
  if (bytes.byteLength === 0 || ch.rxShutdown || ch.state === 'closed') return;
  const hdr = ch.rxHdr;
  if (!hdr || !ch.rxData) {
    const copy = bytes.slice();
    post({ type: 'rxData', chId: ch.id, data: copy.buffer }, [copy.buffer]);
    return;
  }

  let writtenTotal = 0;
  if (ch.overflowHead < ch.overflowChunks.length) {
    ch.overflowChunks.push(bytes);
    writtenTotal += flushOverflowIntoRing(ch);
  } else {
    const written = writeRingChunk(ch, bytes);
    writtenTotal += written;
    if (written < bytes.byteLength) {
      ch.overflowChunks.push(bytes.subarray(written));
      Atomics.store(hdr, NET_IDX_OVERFLOW, 1);
    }
  }

  if (writtenTotal > 0 && Atomics.compareExchange(hdr, NET_IDX_WAKE, 0, 1) === 0) {
    post({ type: 'rxWake', chId: ch.id, addedBytes: writtenTotal });
  }
}

function scheduleBackpressureCheck(ch: WorkerSocketState): void {
  if (ch.backpressureTimer !== null || ch.state !== 'open') return;
  ch.backpressureTimer = self.setTimeout(() => {
    ch.backpressureTimer = null;
    if (ch.state === 'open' && !ch.txShutdown && ch.ws && ch.ws.readyState === WebSocket.OPEN) {
      if (ch.ws.bufferedAmount < WS_WRITE_HIGH_WATERMARK) {
        if (ch.rxHdr) Atomics.store(ch.rxHdr, NET_IDX_TX_PAUSED, 0);
        post({ type: 'txReady', chId: ch.id });
      } else {
        scheduleBackpressureCheck(ch);
      }
    }
  }, 16) as unknown as number;
}

function openSocket(
  ch: WorkerSocketState,
  candidates: WsCandidate[],
): void {
  const tryCandidate = (idx: number): void => {
    if (ch.state !== 'connecting') return;
    const candidate = candidates[idx];
    let ws: WebSocket;
    try {
      ws = new WebSocket(candidate.url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (idx + 1 < candidates.length) {
        post({
          type: 'log',
          level: 'info',
          msg: `${ch.logPrefix} Retrying ${ch.hostPort} via ${candidates[idx + 1].redactedUrl}`,
        });
        tryCandidate(idx + 1);
        return;
      }
      ch.state = 'error';
      ch.lastError = msg;
      post({ type: 'closed', chId: ch.id, error: msg, failedDuringConnect: true });
      return;
    }

    ws.binaryType = 'arraybuffer';
    ch.ws = ws;

    ws.onopen = () => {
      if (ch.ws !== ws || ch.state === 'closed') return;
      ch.state = 'open';
      post({ type: 'open', chId: ch.id, url: candidate.redactedUrl });
    };

    ws.onmessage = (ev: MessageEvent) => {
      if (ch.ws !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        enqueueRxBytes(ch, new Uint8Array(ev.data));
      } else if (ev.data instanceof Blob) {
        void ev.data.arrayBuffer().then((ab) => {
          if (ch.ws === ws) enqueueRxBytes(ch, new Uint8Array(ab));
        });
      }
    };

    ws.onerror = () => {
      if (ch.ws !== ws) return;
      if (ch.state === 'connecting' && idx + 1 >= candidates.length) {
        ch.lastError = `WebSocket connection failed to ${ch.hostPort}`;
        post({ type: 'log', level: 'warn', msg: `${ch.logPrefix} ${ch.lastError}` });
      }
    };

    ws.onclose = (ev: CloseEvent) => {
      if (ch.ws !== ws) return;
      if (ch.backpressureTimer !== null) {
        self.clearTimeout(ch.backpressureTimer);
        ch.backpressureTimer = null;
      }
      if (ch.state === 'connecting') {
        if (idx + 1 < candidates.length) {
          post({
            type: 'log',
            level: 'info',
            msg: `${ch.logPrefix} Retrying ${ch.hostPort} via ${candidates[idx + 1].redactedUrl}`,
          });
          tryCandidate(idx + 1);
          return;
        }
        const errMsg = `Connection refused or closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''}) for ${ch.hostPort}`;
        ch.state = 'error';
        ch.lastError = errMsg;
        post({ type: 'closed', chId: ch.id, error: errMsg, failedDuringConnect: true });
        return;
      }
      if (ch.state === 'open') {
        ch.state = 'closed';
        post({ type: 'closed', chId: ch.id, error: ch.lastError, failedDuringConnect: false });
      }
    };
  };

  tryCandidate(0);
}

self.addEventListener('message', (ev: Event) => {
  const msg = (ev as MessageEvent<NetWorkerReq>).data;
  if (!msg || typeof msg !== 'object') return;

  switch (msg.type) {
    case 'connect': {
      const ch: WorkerSocketState = {
        id: msg.chId,
        state: 'connecting',
        ws: null,
        rxHdr: msg.rxSab ? new Int32Array(msg.rxSab, 0, NET_RX_RING_HDR_BYTES >> 2) : null,
        rxData: msg.rxSab ? new Uint8Array(msg.rxSab, NET_RX_RING_HDR_BYTES) : null,
        overflowChunks: [],
        overflowHead: 0,
        rxShutdown: false,
        txShutdown: false,
        backpressureTimer: null,
        hostPort: msg.hostPort,
        logPrefix: msg.logPrefix,
        lastError: null,
      };
      sockets.set(msg.chId, ch);
      openSocket(ch, msg.urls);
      break;
    }
    case 'tx': {
      const ch = sockets.get(msg.chId);
      if (!ch || ch.state !== 'open' || ch.txShutdown || !ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
        break;
      }
      ch.ws.send(msg.data);
      if (ch.ws.bufferedAmount >= WS_WRITE_HIGH_WATERMARK) {
        if (ch.rxHdr) Atomics.store(ch.rxHdr, NET_IDX_TX_PAUSED, 1);
        scheduleBackpressureCheck(ch);
      }
      break;
    }
    case 'rxDrained': {
      const ch = sockets.get(msg.chId);
      if (!ch) break;
      const written = flushOverflowIntoRing(ch);
      if (written > 0 && ch.rxHdr && Atomics.compareExchange(ch.rxHdr, NET_IDX_WAKE, 0, 1) === 0) {
        post({ type: 'rxWake', chId: ch.id, addedBytes: written });
      }
      break;
    }
    case 'shutdown': {
      const ch = sockets.get(msg.chId);
      if (!ch) break;
      if (msg.how === 0 || msg.how === 2) ch.rxShutdown = true;
      if (msg.how === 1 || msg.how === 2) ch.txShutdown = true;
      break;
    }
    case 'close': {
      const ch = sockets.get(msg.chId);
      if (!ch) break;
      ch.state = 'closed';
      ch.rxShutdown = true;
      ch.txShutdown = true;
      ch.overflowChunks.length = 0;
      ch.overflowHead = 0;
      if (ch.backpressureTimer !== null) {
        self.clearTimeout(ch.backpressureTimer);
        ch.backpressureTimer = null;
      }
      if (ch.ws) {
        try {
          if (ch.ws.readyState === WebSocket.OPEN || ch.ws.readyState === WebSocket.CONNECTING) {
            ch.ws.close(1000);
          }
        } catch {}
        ch.ws = null;
      }
      sockets.delete(msg.chId);
      break;
    }
    case 'dispose': {
      for (const ch of sockets.values()) {
        if (ch.backpressureTimer !== null) {
          self.clearTimeout(ch.backpressureTimer);
          ch.backpressureTimer = null;
        }
        try {
          ch.ws?.close(1000);
        } catch {}
      }
      sockets.clear();
      self.close();
      break;
    }
  }
});
