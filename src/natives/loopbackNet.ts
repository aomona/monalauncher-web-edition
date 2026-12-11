/**
 * Full-duplex lock-free SharedArrayBuffer SPSC ring-buffer loopback transport
 * connecting the Client JVM (gameWorker) and Dedicated Server JVM (serverWorker)
 * at memory speed with zero WebSocket / TCP / TLS / proxy overhead.
 *
 * Memory layout per connection (one SharedArrayBuffer):
 * - Bytes [0..63]:    Cache line 0 — metadata, flags, C2S ring indices & wakeup epochs
 * - Bytes [64..127]:  Cache line 1 — S2C ring indices, wakeup epochs, connection metadata
 * - Bytes [128 .. 128 + ringCap):                C2S ring buffer (Client -> Server)
 * - Bytes [128 + ringCap .. 128 + 2 * ringCap):  S2C ring buffer (Server -> Client)
 *
 * Ring indices (WRITE / READ) are monotonic unsigned 32-bit byte counters stored in
 * Int32Array slots. Available bytes = (wp - rp) >>> 0; free space = cap - used.
 * Indexing wraps via (pos & (cap - 1)), allowing full `cap` capacity and exact
 * correctness even across 2^32 counter wraparound.
 */

export const LOOPBACK_HDR_BYTES = 128;
export const LOOPBACK_DEFAULT_RING_CAP = 2 * 1024 * 1024; // 2 MiB per direction (4 MiB total)
export const LOOPBACK_MIN_RING_CAP = 1024; // 1 KiB minimum (power-of-two, useful for unit tests)

// Cache line 0 (Int32 indices 0..15)
export const LB_IDX_RING_CAP = 0;
export const LB_IDX_FLAGS = 1;
export const LB_IDX_C2S_WRITE = 2;
export const LB_IDX_C2S_READ = 3;
export const LB_IDX_C2S_DATA_EPOCH = 4;
export const LB_IDX_C2S_SPACE_EPOCH = 5;
export const LB_IDX_C2S_READER_SLEEPING = 6;
export const LB_IDX_C2S_WRITER_BLOCKED = 7;

// Cache line 1 (Int32 indices 16..31)
export const LB_IDX_S2C_WRITE = 16;
export const LB_IDX_S2C_READ = 17;
export const LB_IDX_S2C_DATA_EPOCH = 18;
export const LB_IDX_S2C_SPACE_EPOCH = 19;
export const LB_IDX_S2C_READER_SLEEPING = 20;
export const LB_IDX_S2C_WRITER_BLOCKED = 21;
export const LB_IDX_CONN_ID = 22;
export const LB_IDX_CLIENT_PORT = 23;
export const LB_IDX_SERVER_PORT = 24;

// Connection state bitmask in LB_IDX_FLAGS
export const LB_FLAG_C2S_EOF = 1 << 0; // Client shut down its output (server sees EOF after draining C2S)
export const LB_FLAG_S2C_EOF = 1 << 1; // Server shut down its output (client sees EOF after draining S2C)
export const LB_FLAG_CLOSED = 1 << 2;  // Connection hard-closed by either side

export type LoopbackRole = 'client' | 'server';

export const LOOPBACK_DEFAULT_HOST = 'mineweb.local';
export const LOOPBACK_DEFAULT_PORT = 25565;

/**
 * Control-plane messages exchanged over the dedicated MessagePort between
 * gameWorker (client side) and serverWorker (server side).
 * Data transfer itself happens exclusively in SharedArrayBuffer memory.
 */
export type LoopbackPortMessage =
  | {
      type: 'lbConnect';
      connId: number;
      clientPort: number;
      targetPort: number;
      sab: SharedArrayBuffer;
    }
  | {
      type: 'lbAccepted';
      connId: number;
    }
  | {
      type: 'lbRefused';
      connId: number;
      error: string;
    }
  | {
      type: 'lbWake';
      connId: number;
      kind: 'rx' | 'tx' | 'close';
    };

export interface LoopbackWakeSink {
  sendWake(connId: number, kind: 'rx' | 'tx' | 'close'): void;
}

interface WaitAsyncResult {
  async: boolean;
  value: Promise<'ok' | 'not-equal' | 'timed-out'> | 'ok' | 'not-equal' | 'timed-out';
}

type AtomicsWithWaitAsync = typeof Atomics & {
  waitAsync?: (
    typedArray: Int32Array,
    index: number,
    value: number,
    timeout?: number,
  ) => WaitAsyncResult;
};

export function hasAtomicsWaitAsync(): boolean {
  return (
    typeof Atomics !== 'undefined' &&
    typeof (Atomics as AtomicsWithWaitAsync).waitAsync === 'function'
  );
}

export function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= LOOPBACK_MIN_RING_CAP && (n & (n - 1)) === 0;
}

/**
 * Allocate and initialize a bidirectional SharedArrayBuffer for one loopback connection.
 */
export function createLoopbackSab(
  connId: number,
  clientPort: number,
  serverPort: number,
  ringCap = LOOPBACK_DEFAULT_RING_CAP,
): SharedArrayBuffer {
  if (typeof SharedArrayBuffer === 'undefined') {
    throw new Error('SharedArrayBuffer is unavailable (requires Cross-Origin Isolation)');
  }
  if (!isPowerOfTwo(ringCap)) {
    throw new RangeError(
      `Loopback ringCap must be a power of two >= ${LOOPBACK_MIN_RING_CAP}, got ${ringCap}`,
    );
  }
  const sab = new SharedArrayBuffer(LOOPBACK_HDR_BYTES + ringCap * 2);
  const hdr = new Int32Array(sab, 0, LOOPBACK_HDR_BYTES >> 2);
  Atomics.store(hdr, LB_IDX_RING_CAP, ringCap | 0);
  Atomics.store(hdr, LB_IDX_FLAGS, 0);
  Atomics.store(hdr, LB_IDX_CONN_ID, connId | 0);
  Atomics.store(hdr, LB_IDX_CLIENT_PORT, clientPort | 0);
  Atomics.store(hdr, LB_IDX_SERVER_PORT, serverPort | 0);
  return sab;
}

/**
 * Check if a host:port should be intercepted by the in-memory Dual-JVM loopback bridge.
 */
export function isLoopbackTargetAddress(
  host: string,
  port: number,
  activeServerPort = LOOPBACK_DEFAULT_PORT,
): boolean {
  if (port !== activeServerPort) return false;
  const h = host.trim().toLowerCase();
  return h === LOOPBACK_DEFAULT_HOST || h === '127.0.0.1' || h === 'localhost';
}

/**
 * One side ('client' or 'server') of a full-duplex SharedArrayBuffer loopback socket.
 */
export class LoopbackEndpoint {
  readonly sab: SharedArrayBuffer;
  readonly role: LoopbackRole;
  readonly connId: number;
  readonly ringCap: number;
  readonly ringMask: number;
  readonly clientPort: number;
  readonly serverPort: number;

  private readonly hdr: Int32Array;
  private readonly txRing: Uint8Array;
  private readonly rxRing: Uint8Array;

  // Direction-dependent header slot indices
  private readonly txWriteIdx: number;
  private readonly txReadIdx: number;
  private readonly txDataEpochIdx: number;
  private readonly txSpaceEpochIdx: number;
  private readonly txReaderSleepingIdx: number;
  private readonly txWriterBlockedIdx: number;

  private readonly rxWriteIdx: number;
  private readonly rxReadIdx: number;
  private readonly rxDataEpochIdx: number;
  private readonly rxSpaceEpochIdx: number;
  private readonly rxReaderSleepingIdx: number;
  private readonly rxWriterBlockedIdx: number;

  private readonly myTxEofFlag: number;
  private readonly peerTxEofFlag: number;

  private readonly wakeSink: LoopbackWakeSink | null;
  private readonly useWaitAsync: boolean;

  private localRxShutdown = false;
  private disposed = false;

  private readWatchActive = false;
  private writeWatchActive = false;
  private readWakeCb: (() => void) | null = null;
  private writeWakeCb: (() => void) | null = null;

  constructor(
    sab: SharedArrayBuffer,
    role: LoopbackRole,
    options?: {
      wakeSink?: LoopbackWakeSink | null;
      forceFallbackWake?: boolean;
    },
  ) {
    this.sab = sab;
    this.role = role;
    this.hdr = new Int32Array(sab, 0, LOOPBACK_HDR_BYTES >> 2);
    const cap = Atomics.load(this.hdr, LB_IDX_RING_CAP);
    if (!isPowerOfTwo(cap) || sab.byteLength < LOOPBACK_HDR_BYTES + cap * 2) {
      throw new Error(`Invalid loopback SharedArrayBuffer (ringCap=${cap}, byteLength=${sab.byteLength})`);
    }
    this.ringCap = cap;
    this.ringMask = cap - 1;
    this.connId = Atomics.load(this.hdr, LB_IDX_CONN_ID);
    this.clientPort = Atomics.load(this.hdr, LB_IDX_CLIENT_PORT);
    this.serverPort = Atomics.load(this.hdr, LB_IDX_SERVER_PORT);

    const c2sRing = new Uint8Array(sab, LOOPBACK_HDR_BYTES, cap);
    const s2cRing = new Uint8Array(sab, LOOPBACK_HDR_BYTES + cap, cap);

    if (role === 'client') {
      this.txRing = c2sRing;
      this.rxRing = s2cRing;
      this.txWriteIdx = LB_IDX_C2S_WRITE;
      this.txReadIdx = LB_IDX_C2S_READ;
      this.txDataEpochIdx = LB_IDX_C2S_DATA_EPOCH;
      this.txSpaceEpochIdx = LB_IDX_C2S_SPACE_EPOCH;
      this.txReaderSleepingIdx = LB_IDX_C2S_READER_SLEEPING;
      this.txWriterBlockedIdx = LB_IDX_C2S_WRITER_BLOCKED;

      this.rxWriteIdx = LB_IDX_S2C_WRITE;
      this.rxReadIdx = LB_IDX_S2C_READ;
      this.rxDataEpochIdx = LB_IDX_S2C_DATA_EPOCH;
      this.rxSpaceEpochIdx = LB_IDX_S2C_SPACE_EPOCH;
      this.rxReaderSleepingIdx = LB_IDX_S2C_READER_SLEEPING;
      this.rxWriterBlockedIdx = LB_IDX_S2C_WRITER_BLOCKED;

      this.myTxEofFlag = LB_FLAG_C2S_EOF;
      this.peerTxEofFlag = LB_FLAG_S2C_EOF;
    } else {
      this.txRing = s2cRing;
      this.rxRing = c2sRing;
      this.txWriteIdx = LB_IDX_S2C_WRITE;
      this.txReadIdx = LB_IDX_S2C_READ;
      this.txDataEpochIdx = LB_IDX_S2C_DATA_EPOCH;
      this.txSpaceEpochIdx = LB_IDX_S2C_SPACE_EPOCH;
      this.txReaderSleepingIdx = LB_IDX_S2C_READER_SLEEPING;
      this.txWriterBlockedIdx = LB_IDX_S2C_WRITER_BLOCKED;

      this.rxWriteIdx = LB_IDX_C2S_WRITE;
      this.rxReadIdx = LB_IDX_C2S_READ;
      this.rxDataEpochIdx = LB_IDX_C2S_DATA_EPOCH;
      this.rxSpaceEpochIdx = LB_IDX_C2S_SPACE_EPOCH;
      this.rxReaderSleepingIdx = LB_IDX_C2S_READER_SLEEPING;
      this.rxWriterBlockedIdx = LB_IDX_C2S_WRITER_BLOCKED;

      this.myTxEofFlag = LB_FLAG_S2C_EOF;
      this.peerTxEofFlag = LB_FLAG_C2S_EOF;
    }

    this.wakeSink = options?.wakeSink ?? null;
    this.useWaitAsync = !options?.forceFallbackWake && hasAtomicsWaitAsync();
  }

  /** Number of unread bytes currently waiting in the RX ring. */
  rxAvailable(): number {
    const wp = Atomics.load(this.hdr, this.rxWriteIdx) >>> 0;
    const rp = Atomics.load(this.hdr, this.rxReadIdx) >>> 0;
    return (wp - rp) >>> 0;
  }

  /** Free byte capacity available for writing into the TX ring. */
  txFree(): number {
    const wp = Atomics.load(this.hdr, this.txWriteIdx) >>> 0;
    const rp = Atomics.load(this.hdr, this.txReadIdx) >>> 0;
    const used = (wp - rp) >>> 0;
    return used >= this.ringCap ? 0 : this.ringCap - used;
  }

  isClosed(): boolean {
    return (Atomics.load(this.hdr, LB_IDX_FLAGS) & LB_FLAG_CLOSED) !== 0;
  }

  isTxShutdown(): boolean {
    const flags = Atomics.load(this.hdr, LB_IDX_FLAGS);
    return (flags & (LB_FLAG_CLOSED | this.myTxEofFlag)) !== 0;
  }

  isPeerTxShutdown(): boolean {
    const flags = Atomics.load(this.hdr, LB_IDX_FLAGS);
    return (flags & (LB_FLAG_CLOSED | this.peerTxEofFlag)) !== 0;
  }

  /** True when reading will immediately return EOF (-1) because no bytes remain and peer closed/shutdown. */
  isRxEof(): boolean {
    if (this.localRxShutdown) return true;
    return this.isPeerTxShutdown() && this.rxAvailable() === 0;
  }

  /** True when at least 1 byte can be written immediately without blocking. */
  canWrite(): boolean {
    return !this.isTxShutdown() && this.txFree() > 0;
  }

  /**
   * Non-blocking write into the TX ring buffer.
   * Returns:
   *  - `> 0`: number of bytes written (may be < len under backpressure)
   *  - `0`: ring is currently full (caller should wait for OP_WRITE / space wakeup)
   *  - `-1`: connection closed or output shut down
   */
  write(src: Uint8Array | Int8Array, off = 0, len = src.byteLength - off): number {
    if (this.isTxShutdown()) return -1;
    if (len <= 0) return 0;

    const wp = Atomics.load(this.hdr, this.txWriteIdx) >>> 0;
    const rp = Atomics.load(this.hdr, this.txReadIdx) >>> 0;
    const used = (wp - rp) >>> 0;
    const free = used >= this.ringCap ? 0 : this.ringCap - used;

    if (free === 0) {
      return 0;
    }

    const toWrite = len < free ? len : free;
    const srcView = new Uint8Array(src.buffer, src.byteOffset + off, toWrite);
    const writeOff = wp & this.ringMask;
    const firstPart = Math.min(toWrite, this.ringCap - writeOff);
    this.txRing.set(srcView.subarray(0, firstPart), writeOff);
    if (toWrite > firstPart) {
      this.txRing.set(srcView.subarray(firstPart, toWrite), 0);
    }

    // Release store: payload bytes above are visible before write cursor advances
    Atomics.store(this.hdr, this.txWriteIdx, (wp + toWrite) | 0);
    // Advance epoch and wake peer reader if sleeping (Dekker-ordered)
    Atomics.add(this.hdr, this.txDataEpochIdx, 1);
    if (Atomics.load(this.hdr, this.txReaderSleepingIdx) !== 0) {
      Atomics.notify(this.hdr, this.txDataEpochIdx, 1);
      if (!this.useWaitAsync && this.wakeSink) {
        if (Atomics.compareExchange(this.hdr, this.txReaderSleepingIdx, 1, 0) === 1) {
          this.wakeSink.sendWake(this.connId, 'rx');
        }
      }
    }

    return toWrite;
  }

  /**
   * Non-blocking read from the RX ring buffer.
   * Returns:
   *  - `> 0`: number of bytes copied into dst[off .. off + n)
   *  - `0`: ring is currently empty and peer is still open
   *  - `-1`: EOF (peer closed/shutdown and all buffered bytes drained, or local RX shut down)
   */
  read(dst: Uint8Array | Int8Array, off = 0, len = dst.byteLength - off): number {
    if (this.localRxShutdown) return -1;
    if (len <= 0) return 0;

    // Acquire load of write cursor before reading payload bytes
    const wp = Atomics.load(this.hdr, this.rxWriteIdx) >>> 0;
    const rp = Atomics.load(this.hdr, this.rxReadIdx) >>> 0;
    const avail = (wp - rp) >>> 0;

    if (avail === 0) {
      return this.isPeerTxShutdown() ? -1 : 0;
    }

    const toRead = len < avail ? len : avail;
    const dstView = new Uint8Array(dst.buffer, dst.byteOffset + off, toRead);
    const readOff = rp & this.ringMask;
    const firstPart = Math.min(toRead, this.ringCap - readOff);
    dstView.set(this.rxRing.subarray(readOff, readOff + firstPart), 0);
    if (toRead > firstPart) {
      dstView.set(this.rxRing.subarray(0, toRead - firstPart), firstPart);
    }

    // Release store: payload bytes copied before read cursor advances
    Atomics.store(this.hdr, this.rxReadIdx, (rp + toRead) | 0);
    // Advance space epoch and wake peer writer if it hit backpressure
    Atomics.add(this.hdr, this.rxSpaceEpochIdx, 1);
    if (Atomics.load(this.hdr, this.rxWriterBlockedIdx) !== 0) {
      Atomics.notify(this.hdr, this.rxSpaceEpochIdx, 1);
      if (!this.useWaitAsync && this.wakeSink) {
        if (Atomics.compareExchange(this.hdr, this.rxWriterBlockedIdx, 1, 0) === 1) {
          this.wakeSink.sendWake(this.connId, 'tx');
        }
      }
    }

    return toRead;
  }

  /** Shut down local input side (future reads return -1). */
  shutdownInput(): void {
    this.localRxShutdown = true;
    // Wake peer writer in case it was waiting on space
    Atomics.add(this.hdr, this.rxSpaceEpochIdx, 1);
    Atomics.notify(this.hdr, this.rxSpaceEpochIdx, 1);
    if (this.readWakeCb) {
      const cb = this.readWakeCb;
      this.readWakeCb = null;
      cb();
    }
  }

  /** Half-close output side (peer reads remaining buffered bytes, then sees EOF -1). */
  shutdownOutput(): void {
    const prev = Atomics.or(this.hdr, LB_IDX_FLAGS, this.myTxEofFlag);
    if ((prev & this.myTxEofFlag) !== 0) return;
    Atomics.add(this.hdr, this.txDataEpochIdx, 1);
    Atomics.notify(this.hdr, this.txDataEpochIdx, 1);
    if (!this.useWaitAsync && this.wakeSink) {
      this.wakeSink.sendWake(this.connId, 'rx');
    }
  }

  /** Hard-close the connection, waking both endpoints' readers and writers. */
  close(): void {
    this.localRxShutdown = true;
    const prev = Atomics.or(
      this.hdr,
      LB_IDX_FLAGS,
      LB_FLAG_CLOSED | LB_FLAG_C2S_EOF | LB_FLAG_S2C_EOF,
    );
    // Always bump & notify all four epochs so neither side can remain stuck in waitAsync
    Atomics.add(this.hdr, LB_IDX_C2S_DATA_EPOCH, 1);
    Atomics.notify(this.hdr, LB_IDX_C2S_DATA_EPOCH);
    Atomics.add(this.hdr, LB_IDX_S2C_DATA_EPOCH, 1);
    Atomics.notify(this.hdr, LB_IDX_S2C_DATA_EPOCH);
    Atomics.add(this.hdr, LB_IDX_C2S_SPACE_EPOCH, 1);
    Atomics.notify(this.hdr, LB_IDX_C2S_SPACE_EPOCH);
    Atomics.add(this.hdr, LB_IDX_S2C_SPACE_EPOCH, 1);
    Atomics.notify(this.hdr, LB_IDX_S2C_SPACE_EPOCH);

    if ((prev & LB_FLAG_CLOSED) === 0 && !this.useWaitAsync && this.wakeSink) {
      this.wakeSink.sendWake(this.connId, 'close');
    }

    const rcb = this.readWakeCb;
    const wcb = this.writeWakeCb;
    this.readWakeCb = null;
    this.writeWakeCb = null;
    if (rcb) rcb();
    if (wcb) wcb();
  }

  /**
   * Arm an async wakeup for incoming RX data, peer EOF, or close.
   * Uses `Atomics.waitAsync` when available (zero postMessage on data plane),
   * or Dekker-ordered sleeping flag + MessagePort fallback otherwise.
   * Guaranteed at most one outstanding `Atomics.waitAsync` promise at a time.
   */
  armReadWait(onWake: () => void): void {
    if (this.disposed) return;
    if (this.rxAvailable() > 0 || this.isRxEof()) {
      Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
      queueMicrotask(onWake);
      return;
    }
    this.readWakeCb = onWake;
    if (this.readWatchActive) {
      Atomics.store(this.hdr, this.rxReaderSleepingIdx, 1);
      if (this.rxAvailable() > 0 || this.isRxEof()) {
        Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
        const cb = this.readWakeCb;
        this.readWakeCb = null;
        if (cb) queueMicrotask(cb);
      }
      return;
    }

    // Step 1: capture epoch BEFORE advertising sleeping state
    const epoch = Atomics.load(this.hdr, this.rxDataEpochIdx);
    // Step 2: advertise sleeping state (seq_cst)
    Atomics.store(this.hdr, this.rxReaderSleepingIdx, 1);
    // Step 3: re-check condition AFTER advertising sleeping state (Dekker fence)
    if (
      this.rxAvailable() > 0 ||
      this.isRxEof() ||
      Atomics.load(this.hdr, this.rxDataEpochIdx) !== epoch
    ) {
      Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
      const cb = this.readWakeCb;
      this.readWakeCb = null;
      if (cb) queueMicrotask(cb);
      return;
    }

    if (this.useWaitAsync) {
      const res = (Atomics as AtomicsWithWaitAsync).waitAsync!(
        this.hdr,
        this.rxDataEpochIdx,
        epoch,
      );
      if (!res.async) {
        Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
        const cb = this.readWakeCb;
        this.readWakeCb = null;
        if (cb) queueMicrotask(cb);
        return;
      }
      this.readWatchActive = true;
      void (res.value as Promise<string>).then(() => {
        this.readWatchActive = false;
        Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
        if (this.disposed) return;
        const cb = this.readWakeCb;
        this.readWakeCb = null;
        if (cb) cb();
      });
    }
    // Fallback mode: rxReaderSleepingIdx remains 1 until peer sends 'lbWake'
  }

  /**
   * Arm an async wakeup for TX ring space becoming available after backpressure (or close).
   */
  armWriteWait(onWake: () => void): void {
    if (this.disposed) return;
    if (this.canWrite() || this.isTxShutdown()) {
      Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
      queueMicrotask(onWake);
      return;
    }
    this.writeWakeCb = onWake;
    if (this.writeWatchActive) {
      Atomics.store(this.hdr, this.txWriterBlockedIdx, 1);
      if (this.canWrite() || this.isTxShutdown()) {
        Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
        const cb = this.writeWakeCb;
        this.writeWakeCb = null;
        if (cb) queueMicrotask(cb);
      }
      return;
    }

    const epoch = Atomics.load(this.hdr, this.txSpaceEpochIdx);
    Atomics.store(this.hdr, this.txWriterBlockedIdx, 1);
    if (
      this.canWrite() ||
      this.isTxShutdown() ||
      Atomics.load(this.hdr, this.txSpaceEpochIdx) !== epoch
    ) {
      Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
      const cb = this.writeWakeCb;
      this.writeWakeCb = null;
      if (cb) queueMicrotask(cb);
      return;
    }

    if (this.useWaitAsync) {
      const res = (Atomics as AtomicsWithWaitAsync).waitAsync!(
        this.hdr,
        this.txSpaceEpochIdx,
        epoch,
      );
      if (!res.async) {
        Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
        const cb = this.writeWakeCb;
        this.writeWakeCb = null;
        if (cb) queueMicrotask(cb);
        return;
      }
      this.writeWatchActive = true;
      void (res.value as Promise<string>).then(() => {
        this.writeWatchActive = false;
        Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
        if (this.disposed) return;
        const cb = this.writeWakeCb;
        this.writeWakeCb = null;
        if (cb) cb();
      });
    }
  }

  /** Triggered by fallback MessagePort wake messages when Atomics.waitAsync is unavailable. */
  handleExternalWake(kind: 'rx' | 'tx' | 'close'): void {
    if (this.disposed) return;
    if (kind === 'rx' || kind === 'close') {
      Atomics.store(this.hdr, this.rxReaderSleepingIdx, 0);
      const cb = this.readWakeCb;
      this.readWakeCb = null;
      if (cb) cb();
    }
    if (kind === 'tx' || kind === 'close') {
      Atomics.store(this.hdr, this.txWriterBlockedIdx, 0);
      const cb = this.writeWakeCb;
      this.writeWakeCb = null;
      if (cb) cb();
    }
  }

  /**
   * Async helper that waits until at least 1 byte is readable or EOF/close occurs.
   * Primarily useful for blocking reads and unit tests.
   */
  waitReadable(timeoutMs?: number): Promise<boolean> {
    if (this.rxAvailable() > 0 || this.isRxEof()) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onWake = (): void => done(true);
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        if (this.readWakeCb === onWake) {
          this.readWakeCb = null;
        }
        if (timer !== null) {
          globalThis.clearTimeout(timer);
          timer = null;
        }
        resolve(ok);
      };
      if (typeof timeoutMs === 'number' && timeoutMs >= 0) {
        timer = globalThis.setTimeout(() => done(false), timeoutMs);
      }
      this.armReadWait(onWake);
    });
  }

  /**
   * Async helper that waits until TX space is available or TX shuts down/closes.
   */
  waitWritable(timeoutMs?: number): Promise<boolean> {
    if (this.canWrite() || this.isTxShutdown()) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onWake = (): void => done(true);
      const done = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        if (this.writeWakeCb === onWake) {
          this.writeWakeCb = null;
        }
        if (timer !== null) {
          globalThis.clearTimeout(timer);
          timer = null;
        }
        resolve(ok);
      };
      if (typeof timeoutMs === 'number' && timeoutMs >= 0) {
        timer = globalThis.setTimeout(() => done(false), timeoutMs);
      }
      this.armWriteWait(onWake);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.readWakeCb = null;
    this.writeWakeCb = null;
  }
}
