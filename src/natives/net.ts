import { L } from '../i18n';
import { asLongNumber, decodeUtf8Slice, encodeUtf8Int8, type NativeRegistry } from './contracts';
import {
  createLoopbackSab,
  isLoopbackTargetAddress,
  LOOPBACK_DEFAULT_PORT,
  LoopbackEndpoint,
  type LoopbackPortMessage,
  type LoopbackWakeSink,
} from './loopbackNet';
import {
  NET_RX_RING_HDR_BYTES,
  NET_RX_RING_CAP,
  NET_RX_RING_MASK,
  NET_IDX_WRITE,
  NET_IDX_READ,
  NET_IDX_OVERFLOW,
  NET_IDX_WAKE,
  NET_IDX_TX_PAUSED,
  type NetWorkerReq,
  type NetWorkerRes,
} from '../workers/protocol';

export interface MineWebNetConfig {
  proxyMode: 'direct' | 'custom';
  proxyUrl: string;
  proxyToken?: string;
  quickPlayServer?: string;
  authMode: 'demo' | 'offline' | 'microsoft';
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

export interface MineWebNetStats {
  connectionsOpened: number;
  connectionsFailed: number;
  activeSockets: number;
  bytesSent: number;
  bytesReceived: number;
  lastTarget: string | null;
  lastError: string | null;
}

interface CheerpOSInternals {
  localDnsResolver?: {
    reverseLookup: (ip: string) => string | null;
  };
}

declare global {
  var __mwCheerpOS: CheerpOSInternals | undefined;
  var __mwNetStats: MineWebNetStats | undefined;
  var __mwNetWorkerActive: boolean | undefined;
  var __mwLoopbackActive: boolean | undefined;
}

const OP_READ = 1;
const OP_WRITE = 4;
const OP_CONNECT = 8;
const OP_ACCEPT = 16;
const WS_WRITE_HIGH_WATERMARK = 2 * 1024 * 1024;
const EARLY_CONNECT_TIMEOUT_MS = 120_000;

interface SelectorState {
  id: number;
  interests: Map<number, number>;
  woken: boolean;
  closed: boolean;
  waiter: (() => void) | null;
  consecutiveImmediateWakes: number;
}

interface WsChannelState {
  id: number;
  state: 'new' | 'connecting' | 'open' | 'closed' | 'error';
  ws: WebSocket | null;
  chunks: Uint8Array[];
  chunksHead: number;
  queuedBytes: number;
  rxShutdown: boolean;
  txShutdown: boolean;
  localPort: number;
  lastError: string | null;
  connectWaiters: Array<(res: number) => void>;
  readWaiters: Array<() => void>;
  selectors: Set<SelectorState>;
  backpressureTimer: number | null;
  activeCounted: boolean;
  worker: Worker | null;
  rxSab: SharedArrayBuffer | null;
  rxHdr: Int32Array | null;
  rxData: Uint8Array | null;
  resolvedHostPort: string;
  loopback: LoopbackEndpoint | null;
  loopbackConnId: number;
  loopbackPort: MessagePort | null;
}

interface PendingLoopbackAccept {
  connId: number;
  clientPort: number;
  targetPort: number;
  sab: SharedArrayBuffer;
}

interface PendingEarlyLoopbackConnect extends PendingLoopbackAccept {
  timer: number;
}

interface LoopbackServerState {
  id: number;
  host: string;
  port: number;
  bound: boolean;
  closed: boolean;
  backlog: number;
  acceptQueue: PendingLoopbackAccept[];
  selectors: Set<SelectorState>;
}

let activeNetConfig: MineWebNetConfig = {
  proxyMode: 'direct',
  proxyUrl: '',
  proxyToken: '',
  quickPlayServer: '',
  authMode: 'demo',
};

let nextSelectorId = 1;
let nextChannelId = 1;
let nextLocalPort = 49152;

const selectors = new Map<number, SelectorState>();
const channels = new Map<number, WsChannelState>();
const serverChannels = new Map<number, LoopbackServerState>();

// Dual-JVM in-memory SAB loopback control-plane state
let loopbackClientPort: MessagePort | null = null;
let loopbackClientServerPort = LOOPBACK_DEFAULT_PORT;
let nextLoopbackConnId = 1;
const loopbackClientByConnId = new Map<number, WsChannelState>();

let loopbackServerPort: MessagePort | null = null;
let loopbackServerAcceptingEarly = true;
let loopbackServerListeningCb: ((host: string, port: number) => void) | null = null;
const loopbackServerByConnId = new Map<number, WsChannelState>();
const pendingEarlyConnects: PendingEarlyLoopbackConnect[] = [];

function allocLocalPort(): number {
  const port = nextLocalPort++;
  if (nextLocalPort > 65000) {
    nextLocalPort = 49152;
  }
  return port;
}

function getOrCreateStats(): MineWebNetStats {
  const g = globalThis as unknown as { __mwNetStats?: MineWebNetStats };
  if (!g.__mwNetStats) {
    g.__mwNetStats = {
      connectionsOpened: 0,
      connectionsFailed: 0,
      activeSockets: 0,
      bytesSent: 0,
      bytesReceived: 0,
      lastTarget: null,
      lastError: null,
    };
  }
  return g.__mwNetStats;
}

export function parseHostPort(raw: string, defaultPort = 25565): { host: string; port: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx === -1) {
    return /^[a-zA-Z0-9.-]+$/.test(trimmed) ? { host: trimmed, port: defaultPort } : null;
  }

  const host = trimmed.slice(0, colonIdx).trim();
  const portStr = trimmed.slice(colonIdx + 1).trim();
  if (!host || !/^[a-zA-Z0-9.-]+$/.test(host) || !/^\d+$/.test(portStr)) {
    return null;
  }
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { host, port };
}

/**
 * Expose CheerpOS's internal LocalDnsResolver so hostname reverse-lookup works
 * seamlessly when InetAddress resolves through CheerpJ's 198.18.0.0/16 DNS responder.
 */
export function patchCheerpOSSource(source: string): {
  code: string;
  patchedDns: boolean;
  patchedInternalWake: boolean;
} {
  const dnsDeclAnchor = 'const localDnsResolver = new LocalDnsResolver();';
  const patchedDns = source.includes(dnsDeclAnchor);
  let code = patchedDns
    ? source.replace(
        dnsDeclAnchor,
        `${dnsDeclAnchor}\nself.__mwCheerpOS = Object.assign(self.__mwCheerpOS || {}, { localDnsResolver });`,
      )
    : source;

  // Dedicated Worker lacks `window`; CheerpOS builds HTTP URLs via `window.location.protocol`.
  code = code.replace('window.location.protocol', 'globalThis.location.protocol');

  // Allow serverWorker to scope relative paths (eula.txt, server.properties) to its working dir
  // without altering default CheerpOS behavior when self.__mwCheerpOSCwd is unset.
  const cwdAnchorRe = /\/\/ TODO: Support cwd\r?\n([ \t]*)newParts\.unshift\("files"\);/;
  if (cwdAnchorRe.test(code)) {
    code = code.replace(
      cwdAnchorRe,
      '// Support optional per-worker cwd override (self.__mwCheerpOSCwd)\n' +
        '$1var _mwCwd = self.__mwCheerpOSCwd;\n' +
        '$1if (_mwCwd) {\n' +
        '$1  var _cwdParts = _mwCwd.split("/").filter(Boolean);\n' +
        '$1  for (var _ci = _cwdParts.length - 1; _ci >= 0; _ci--) newParts.unshift(_cwdParts[_ci]);\n' +
        '$1} else {\n' +
        '$1  newParts.unshift("files");\n' +
        '$1}',
    );
  }

  // Allow serverWorker to feed graceful console commands (e.g. "stop\n") to DedicatedServer stdin
  // when self.__mwConsoleIn is registered; no-op when unset (gameWorker / Main Thread).
  const conReadRe = /function conReadAsync\(fileData, fileOffset, buf, off, len, flags, cb\)\r?\n\{\r?\n\tif\(!fileData\.inCallback\)\r?\n\t\treturn;/;
  if (conReadRe.test(code)) {
    code = code.replace(
      conReadRe,
      'function conReadAsync(fileData, fileOffset, buf, off, len, flags, cb)\n{\n\tif(!fileData.inCallback){\n\t\tif(typeof self.__mwConsoleIn==="function")return self.__mwConsoleIn(buf,off,len,cb);\n\t\treturn;\n\t}',
    );
  }

  return { code, patchedDns, patchedInternalWake: false };
}

export function configureMineWebNet(config: MineWebNetConfig): void {
  activeNetConfig = { ...config };
  getOrCreateStats();
  config.onLog?.(
    'info',
    `[WS-TCP] MineWebSelectorProvider net config ready (mode=${config.proxyMode}, auth=${config.authMode})`,
  );
}

function deriveHttpProxyBase(): string | null {
  if (activeNetConfig.proxyMode !== 'custom') return null;
  const raw = activeNetConfig.proxyUrl?.trim();
  if (!raw) return null;
  try {
    const normalized = raw.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.pathname = '/http-proxy';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return null;
  }
}

function normalizeInitHeaders(headers: HeadersInit | undefined): [string, string][] {
  if (!headers) return [];
  if (headers instanceof Headers) {
    const out: [string, string][] = [];
    headers.forEach((v, k) => out.push([k, v]));
    return out;
  }
  if (Array.isArray(headers)) {
    return headers.map(([k, v]) => [String(k), String(v)]);
  }
  return Object.entries(headers).map(([k, v]) => [k, String(v)]);
}

const MOJANG_EXT_FETCH_PREFIXES = [
  'https://discovery.minecraftservices.com/',
  'https://sessionserver.mojang.com/',
  'https://api.minecraftservices.com/',
  'https://api.mojang.com/',
];

/**
 * Fetch wrapper for CheerpJ Java `HttpURLConnection` requests.
 * - Routes Mojang API hosts through the browser extension bridge.
 * - Routes arbitrary external HTTP(S) URLs (such as Minecraft server resource packs)
 *   through the configured WS-TCP proxy's `/http-proxy` endpoint to bypass CORS/Mixed-Content,
 *   forwarding `X-Minecraft-*` and `User-Agent` headers.
 * - Falls back to header-sanitized direct browser `fetch()` when no proxy is configured.
 */
export async function fetchJavaHttp(
  rawUrl: string,
  init?: RequestInit,
): Promise<Response> {
  let url = typeof rawUrl === 'string' ? rawUrl : String(rawUrl);
  if (url.startsWith('http://textures.minecraft.net/')) {
    url = 'https://' + url.slice(7);
  }

  const g = globalThis as unknown as {
    __mwExtensionFetch?: (u: string, i?: RequestInit) => Promise<Response>;
    __mwMojangExtFetched?: number;
  };
  if (
    MOJANG_EXT_FETCH_PREFIXES.some((p) => url.startsWith(p)) &&
    typeof g.__mwExtensionFetch === 'function'
  ) {
    g.__mwMojangExtFetched = (g.__mwMojangExtFetched || 0) + 1;
    return await g.__mwExtensionFetch(url, init);
  }

  // Textures & same-origin URLs work directly via browser fetch
  if (url.startsWith('https://textures.minecraft.net/')) {
    return await fetch(url, init);
  }

  const method = (init?.method || 'GET').toUpperCase();
  const isHttp = url.startsWith('http://') || url.startsWith('https://');
  const httpProxyBase = isHttp && (method === 'GET' || method === 'HEAD') ? deriveHttpProxyBase() : null;

  if (httpProxyBase) {
    try {
      const proxyUrl = new URL(httpProxyBase);
      proxyUrl.searchParams.set('url', url);
      if (activeNetConfig.proxyToken) {
        proxyUrl.searchParams.set('token', activeNetConfig.proxyToken);
      }
      const fwdHeaders: Record<string, string> = {};
      for (const [k, v] of normalizeInitHeaders(init?.headers)) {
        const lower = k.toLowerCase();
        if (lower === 'user-agent') {
          fwdHeaders['X-MineWeb-User-Agent'] = v;
        } else if (
          lower.startsWith('x-minecraft-') ||
          lower === 'accept' ||
          lower === 'if-none-match' ||
          lower === 'if-modified-since'
        ) {
          fwdHeaders[k] = v;
        }
      }
      activeNetConfig.onLog?.('info', `[HTTP-Proxy] Downloading via local proxy: ${url}`);
      const res = await fetch(proxyUrl.toString(), {
        method,
        headers: fwdHeaders,
      });
      if (res.headers.get('x-mineweb-http-proxy') === '1' || res.status !== 404) {
        return res;
      }
    } catch (err) {
      activeNetConfig.onLog?.(
        'warn',
        `[HTTP-Proxy] Proxy fetch failed for ${url}, falling back to direct fetch: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Direct fallback: strip custom X-Minecraft-* / User-Agent headers on GET/HEAD to avoid
  // unnecessary CORS preflights on CDNs that allow simple cross-origin GET requests.
  if (isHttp && (method === 'GET' || method === 'HEAD')) {
    try {
      return await fetch(url, { method });
    } catch (firstErr) {
      if (url.startsWith('http://')) {
        try {
          return await fetch('https://' + url.slice(7), { method });
        } catch {
          // Throw original error below
        }
      }
      throw firstErr;
    }
  }

  return await fetch(url, init);
}

function canWriteNow(ch: WsChannelState): boolean {
  if (ch.state !== 'open' || ch.txShutdown) return false;
  if (ch.loopback) {
    return ch.loopback.canWrite();
  }
  if (ch.worker) {
    return ch.rxHdr ? Atomics.load(ch.rxHdr, NET_IDX_TX_PAUSED) === 0 : true;
  }
  return Boolean(
    ch.ws &&
      ch.ws.readyState === WebSocket.OPEN &&
      ch.ws.bufferedAmount < WS_WRITE_HIGH_WATERMARK,
  );
}

function hasRxData(ch: WsChannelState): boolean {
  if (ch.loopback) {
    return ch.loopback.rxAvailable() > 0;
  }
  if (ch.rxHdr) {
    if (Atomics.load(ch.rxHdr, NET_IDX_WRITE) !== Atomics.load(ch.rxHdr, NET_IDX_READ)) {
      return true;
    }
  }
  return ch.queuedBytes > 0;
}

function computeReadyOps(ch: WsChannelState, interestOps: number): number {
  if (interestOps === 0) return 0;
  let ready = 0;
  const lbClosed = ch.loopback ? ch.loopback.isClosed() : false;
  const lbRxEof = ch.loopback ? ch.loopback.isRxEof() : false;
  const isTerminal = ch.state === 'closed' || ch.state === 'error' || lbClosed;

  if ((interestOps & OP_CONNECT) !== 0 && (ch.state === 'open' || isTerminal)) {
    ready |= OP_CONNECT;
  }
  if ((interestOps & OP_READ) !== 0 && (hasRxData(ch) || ch.rxShutdown || lbRxEof || isTerminal)) {
    ready |= OP_READ;
  }
  if (
    (interestOps & OP_WRITE) !== 0 &&
    ((ch.state === 'open' && !ch.txShutdown && canWriteNow(ch)) || isTerminal)
  ) {
    ready |= OP_WRITE;
  }
  return ready;
}

function computeServerReadyOps(srv: LoopbackServerState, interestOps: number): number {
  if ((interestOps & OP_ACCEPT) === 0) return 0;
  if (srv.acceptQueue.length > 0 || srv.closed) {
    return OP_ACCEPT;
  }
  return 0;
}

function hasAnyReady(sel: SelectorState): boolean {
  for (const [chId, ops] of sel.interests.entries()) {
    if (ops === 0) continue;
    const ch = channels.get(chId);
    if (ch && computeReadyOps(ch, ops) !== 0) {
      return true;
    }
    const srv = serverChannels.get(chId);
    if (srv && computeServerReadyOps(srv, ops) !== 0) {
      return true;
    }
  }
  return false;
}

function notifyChannelSelectors(ch: WsChannelState): void {
  for (const sel of ch.selectors) {
    if (sel.closed || !sel.waiter) continue;
    const interest = sel.interests.get(ch.id) ?? 0;
    if (computeReadyOps(ch, interest) !== 0) {
      const wake = sel.waiter;
      sel.waiter = null;
      wake();
    }
  }
}

function notifyServerSelectors(srv: LoopbackServerState): void {
  for (const sel of srv.selectors) {
    if (sel.closed || !sel.waiter) continue;
    const interest = sel.interests.get(srv.id) ?? 0;
    if (computeServerReadyOps(srv, interest) !== 0) {
      const wake = sel.waiter;
      sel.waiter = null;
      wake();
    }
  }
}

function armLoopbackWaitersForSelector(sel: SelectorState): void {
  for (const [chId, ops] of sel.interests.entries()) {
    if (ops === 0) continue;
    const ch = channels.get(chId);
    if (!ch || !ch.loopback || ch.state !== 'open') continue;
    if ((ops & OP_READ) !== 0) {
      ch.loopback.armReadWait(() => {
        wakeChannelReaders(ch);
        notifyChannelSelectors(ch);
      });
    }
    if ((ops & OP_WRITE) !== 0 && !ch.loopback.canWrite()) {
      ch.loopback.armWriteWait(() => {
        notifyChannelSelectors(ch);
      });
    }
  }
}

function wakeChannelReaders(ch: WsChannelState): void {
  if (ch.readWaiters.length === 0) return;
  const waiters = ch.readWaiters.splice(0, ch.readWaiters.length);
  for (const wake of waiters) {
    wake();
  }
}

function flushConnectWaiters(ch: WsChannelState, res: number): void {
  if (ch.connectWaiters.length === 0) return;
  const waiters = ch.connectWaiters.splice(0, ch.connectWaiters.length);
  for (const resolve of waiters) {
    resolve(res);
  }
}

function readFromChannel(ch: WsChannelState, dst: Int8Array, off: number, len: number): number {
  if (ch.loopback) {
    const n = ch.loopback.read(dst, off, len);
    if (n > 0) {
      getOrCreateStats().bytesReceived += n;
      return n;
    }
    if (n < 0) {
      if (ch.loopback.isClosed() && ch.state === 'open') {
        ch.state = 'closed';
      }
      return -1;
    }
    return 0;
  }

  if (ch.rxHdr && ch.rxData) {
    const hdr = ch.rxHdr;
    const ring = ch.rxData;
    Atomics.store(hdr, NET_IDX_WAKE, 0);
    const wp = Atomics.load(hdr, NET_IDX_WRITE);
    let rp = Atomics.load(hdr, NET_IDX_READ);
    const avail = (wp - rp) & NET_RX_RING_MASK;
    if (avail > 0) {
      const toCopy = avail < len ? avail : len;
      const firstPart = Math.min(toCopy, NET_RX_RING_CAP - rp);
      const dstOff = dst.byteOffset + off;
      new Uint8Array(dst.buffer, dstOff, firstPart).set(ring.subarray(rp, rp + firstPart));
      if (toCopy > firstPart) {
        const rem = toCopy - firstPart;
        new Uint8Array(dst.buffer, dstOff + firstPart, rem).set(ring.subarray(0, rem));
      }
      rp = (rp + toCopy) & NET_RX_RING_MASK;
      Atomics.store(hdr, NET_IDX_READ, rp);
      getOrCreateStats().bytesReceived += toCopy;
      if (Atomics.load(hdr, NET_IDX_OVERFLOW) !== 0) {
        ch.worker?.postMessage({ type: 'rxDrained', chId: ch.id } satisfies NetWorkerReq);
      }
      return toCopy;
    }
  }

  if (ch.chunksHead >= ch.chunks.length) {
    if (ch.state === 'error') return -2;
    if (ch.state === 'closed' || ch.rxShutdown) return -1;
    return 0;
  }

  let written = 0;
  while (written < len && ch.chunksHead < ch.chunks.length) {
    const head = ch.chunks[ch.chunksHead];
    const toCopy = Math.min(len - written, head.length);
    const slice = head.subarray(0, toCopy);
    const target = new Uint8Array(dst.buffer, dst.byteOffset + off + written, toCopy);
    target.set(slice);

    if (toCopy === head.length) {
      ch.chunks[ch.chunksHead] = undefined as unknown as Uint8Array;
      ch.chunksHead++;
    } else {
      ch.chunks[ch.chunksHead] = head.subarray(toCopy);
    }
    ch.queuedBytes -= toCopy;
    written += toCopy;
  }
  if (ch.chunksHead >= ch.chunks.length) {
    ch.chunks.length = 0;
    ch.chunksHead = 0;
  } else if (ch.chunksHead >= 32 && ch.chunksHead * 2 >= ch.chunks.length) {
    ch.chunks = ch.chunks.slice(ch.chunksHead);
    ch.chunksHead = 0;
  }
  return written;
}

export interface QuickPlayTarget {
  mcArg: string;
  directWsUrl: string | null;
  host: string;
  port: number;
}

export function resolveQuickPlayTarget(raw: string): QuickPlayTarget | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^wss?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const port = u.port ? Number(u.port) : u.protocol === 'wss:' ? 443 : 80;
      if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
        return null;
      }
      return {
        mcArg: `${u.hostname}:${port}`,
        directWsUrl: u.toString(),
        host: u.hostname.toLowerCase(),
        port,
      };
    } catch {
      return null;
    }
  }

  const parsed = parseHostPort(trimmed, 25565);
  if (!parsed) return null;
  return {
    mcArg: trimmed,
    directWsUrl: null,
    host: parsed.host.toLowerCase(),
    port: parsed.port,
  };
}

function getRuntimeLocation(): Location | undefined {
  if (typeof globalThis !== 'undefined' && globalThis.location) {
    return globalThis.location;
  }
  if (typeof window !== 'undefined' && window.location) {
    return window.location;
  }
  return undefined;
}

interface WsCandidate {
  url: string;
  redactedUrl: string;
}

export function buildWebSocketCandidates(
  host: string,
  port: number,
): { urls: WsCandidate[] } | { error: string } {
  const lowerHost = host.toLowerCase();
  const loc = getRuntimeLocation();

  if (activeNetConfig.proxyMode === 'direct') {
    const qp = activeNetConfig.quickPlayServer
      ? resolveQuickPlayTarget(activeNetConfig.quickPlayServer)
      : null;
    if (qp?.directWsUrl && qp.host === lowerHost && qp.port === port) {
      if (
        loc?.protocol === 'https:' &&
        qp.directWsUrl.startsWith('ws://') &&
        !/^(127\.0\.0\.1|localhost)$/i.test(qp.host)
      ) {
        activeNetConfig.onLog?.(
          'warn',
          L(
            `[WS] HTTPS ページから非 TLS (ws://) "${qp.directWsUrl}" へ接続しています。Mixed Content で拒否される場合は wss:// を使用してください。`,
            `[WS] Connecting to non-TLS (ws://) "${qp.directWsUrl}" from an HTTPS page. Use wss:// if blocked by Mixed Content policy.`,
          ),
        );
      }
      return { urls: [{ url: qp.directWsUrl, redactedUrl: qp.directWsUrl }] };
    }

    if (lowerHost === 'localhost' || lowerHost === '127.0.0.1') {
      const url = `ws://${host}:${port}/`;
      return { urls: [{ url, redactedUrl: url }] };
    }

    if (port === 443) {
      const url = `wss://${host}/`;
      return { urls: [{ url, redactedUrl: url }] };
    }
    if (port === 25565) {
      const primary = `wss://${host}/`;
      const fallback = `wss://${host}:25565/`;
      return {
        urls: [
          { url: primary, redactedUrl: primary },
          { url: fallback, redactedUrl: fallback },
        ],
      };
    }

    const url = `wss://${host}:${port}/`;
    return { urls: [{ url, redactedUrl: url }] };
  }

  let wsUrlObj: URL;
  try {
    const rawProxy = activeNetConfig.proxyUrl.trim();
    if (!rawProxy) {
      return { error: 'Custom WS-TCP proxy URL is empty' };
    }
    wsUrlObj = new URL(rawProxy);
    if (wsUrlObj.protocol !== 'ws:' && wsUrlObj.protocol !== 'wss:') {
      return { error: `Proxy URL must use ws:// or wss:// scheme: "${rawProxy}"` };
    }
    if (
      loc?.protocol === 'https:' &&
      wsUrlObj.protocol === 'ws:' &&
      !/^(127\.0\.0\.1|localhost)$/i.test(wsUrlObj.hostname)
    ) {
      activeNetConfig.onLog?.(
        'warn',
        L(
          `[WS-TCP] HTTPS ページから非 TLS (ws://) プロキシ "${wsUrlObj.origin}" へ接続しています。Mixed Content で拒否される場合は wss:// を使用してください。`,
          `[WS-TCP] Connecting to non-TLS (ws://) proxy "${wsUrlObj.origin}" from an HTTPS page. Use wss:// if blocked by Mixed Content policy.`,
        ),
      );
    }
  } catch (err) {
    return {
      error: `Invalid proxy URL "${activeNetConfig.proxyUrl}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  wsUrlObj.searchParams.set('host', host);
  wsUrlObj.searchParams.set('port', String(port));
  const token = activeNetConfig.proxyToken?.trim();
  if (token) {
    wsUrlObj.searchParams.set('token', token);
  }

  const redacted = new URL(wsUrlObj.toString());
  if (redacted.searchParams.has('token')) {
    redacted.searchParams.set('token', '***');
  }
  return { urls: [{ url: wsUrlObj.toString(), redactedUrl: redacted.toString() }] };
}

function scheduleBackpressureCheck(ch: WsChannelState): void {
  if (ch.backpressureTimer !== null || ch.state !== 'open') return;
  ch.backpressureTimer = globalThis.setTimeout(() => {
    ch.backpressureTimer = null;
    if (ch.state === 'open' && canWriteNow(ch)) {
      notifyChannelSelectors(ch);
    }
  }, 16) as unknown as number;
}

let activeNetWorker: Worker | null = null;
let netWorkerFailed = false;

function setNetWorkerActive(active: boolean): void {
  (globalThis as unknown as { __mwNetWorkerActive?: boolean }).__mwNetWorkerActive = active;
}

export function terminateNetWorker(): void {
  if (activeNetWorker) {
    try {
      activeNetWorker.postMessage({ type: 'dispose' } satisfies NetWorkerReq);
    } catch {
      // Ignore postMessage failure on shutdown
    }
    try {
      activeNetWorker.terminate();
    } catch {
      // Ignore terminate failure
    }
    activeNetWorker = null;
  }
  for (const ch of channels.values()) {
    ch.worker = null;
    ch.rxSab = null;
    ch.rxHdr = null;
    ch.rxData = null;
  }
  netWorkerFailed = false;
  setNetWorkerActive(false);
}

function handleNetWorkerMessage(ev: MessageEvent<NetWorkerRes>): void {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'log') {
    activeNetConfig.onLog?.(msg.level, msg.msg);
    return;
  }

  const ch = channels.get(msg.chId);
  if (!ch) return;
  const stats = getOrCreateStats();

  switch (msg.type) {
    case 'open': {
      if (ch.state === 'closed') return;
      ch.state = 'open';
      stats.connectionsOpened++;
      if (!ch.activeCounted) {
        ch.activeCounted = true;
        stats.activeSockets++;
      }
      flushConnectWaiters(ch, 1);
      notifyChannelSelectors(ch);
      break;
    }
    case 'rxWake': {
      if (ch.state === 'closed') return;
      if (ch.rxHdr) {
        Atomics.store(ch.rxHdr, NET_IDX_WAKE, 0);
      }
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
      break;
    }
    case 'rxData': {
      const bytes = new Uint8Array(msg.data);
      if (bytes.byteLength === 0 || ch.state === 'closed' || ch.rxShutdown) return;
      ch.chunks.push(bytes);
      ch.queuedBytes += bytes.byteLength;
      stats.bytesReceived += bytes.byteLength;
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
      break;
    }
    case 'txReady': {
      if (ch.state === 'open') {
        notifyChannelSelectors(ch);
      }
      break;
    }
    case 'closed': {
      if (ch.state === 'closed') return;
      if (ch.activeCounted) {
        ch.activeCounted = false;
        stats.activeSockets = Math.max(0, stats.activeSockets - 1);
      }
      if (msg.failedDuringConnect) {
        const errMsg = msg.error ?? `WebSocket connection failed to ${ch.resolvedHostPort}`;
        ch.state = 'error';
        ch.lastError = errMsg;
        stats.connectionsFailed++;
        stats.lastError = errMsg;
        activeNetConfig.onLog?.('warn', `[WS] ${errMsg}`);
        flushConnectWaiters(ch, -1);
      } else {
        ch.state = 'closed';
        if (msg.error) {
          ch.lastError = msg.error;
          stats.lastError = msg.error;
        }
      }
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
      break;
    }
  }
}

function ensureNetWorker(): Worker | null {
  if (netWorkerFailed || typeof Worker === 'undefined') return null;
  if (activeNetWorker) return activeNetWorker;
  try {
    const worker = new Worker(new URL('../workers/netWorker.ts', import.meta.url), {
      type: 'module',
      name: 'mineweb-net',
    });
    worker.addEventListener('message', handleNetWorkerMessage);
    worker.addEventListener('error', (ev) => {
      netWorkerFailed = true;
      setNetWorkerActive(false);
      activeNetConfig.onLog?.('warn', `[WS] Network worker error: ${ev.message || 'unknown'}`);
      for (const ch of channels.values()) {
        if (ch.worker === worker && ch.state !== 'closed') {
          const wasConnecting = ch.state === 'connecting';
          ch.state = 'error';
          ch.lastError = 'Network worker terminated';
          ch.worker = null;
          if (ch.activeCounted) {
            ch.activeCounted = false;
            getOrCreateStats().activeSockets = Math.max(0, getOrCreateStats().activeSockets - 1);
          }
          if (wasConnecting) flushConnectWaiters(ch, -1);
          wakeChannelReaders(ch);
          notifyChannelSelectors(ch);
        }
      }
      if (activeNetWorker === worker) {
        activeNetWorker = null;
      }
    });
    activeNetWorker = worker;
    setNetWorkerActive(true);
    return worker;
  } catch {
    netWorkerFailed = true;
    setNetWorkerActive(false);
    return null;
  }
}

/**
 * Create CheerpJ native bindings for org.lwjgl.system.MineWebNetBridge.
 * NOTE: Async Promise-returning methods (selectorWait, socketWaitConnect, socketReadBlocking)
 * MUST NOT be marked with `__mwSyncDirect = 1`.
 */
function setLoopbackActive(active: boolean): void {
  (globalThis as unknown as { __mwLoopbackActive?: boolean }).__mwLoopbackActive = active;
}

function findBoundServerForPort(port: number): LoopbackServerState | null {
  for (const srv of serverChannels.values()) {
    if (!srv.closed && srv.bound && srv.port === port) {
      return srv;
    }
  }
  return null;
}

function createPortWakeSink(port: MessagePort | null): LoopbackWakeSink | null {
  if (!port) return null;
  return {
    sendWake(connId: number, kind: 'rx' | 'tx' | 'close') {
      try {
        port.postMessage({ type: 'lbWake', connId, kind } satisfies LoopbackPortMessage);
      } catch {
        // Ignore wake errors during shutdown
      }
    },
  };
}

/**
 * Attach the client-side Dual-JVM loopback MessagePort inside gameWorker.
 * While attached, connections to mineweb.local:<port>, 127.0.0.1:<port>, or localhost:<port>
 * bypass WebSockets completely and stream directly through a full-duplex SharedArrayBuffer ring.
 */
export function attachLoopbackClientPort(
  port: MessagePort,
  serverPort = LOOPBACK_DEFAULT_PORT,
): void {
  detachLoopbackClientPort();
  loopbackClientPort = port;
  loopbackClientServerPort = serverPort;
  setLoopbackActive(true);

  port.onmessage = (ev: MessageEvent<LoopbackPortMessage>) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    const ch = loopbackClientByConnId.get(msg.connId);
    if (!ch) return;
    const stats = getOrCreateStats();

    switch (msg.type) {
      case 'lbAccepted': {
        if (ch.state !== 'connecting') return;
        ch.state = 'open';
        stats.connectionsOpened++;
        if (!ch.activeCounted) {
          ch.activeCounted = true;
          stats.activeSockets++;
        }
        ch.loopback?.armReadWait(() => {
          wakeChannelReaders(ch);
          notifyChannelSelectors(ch);
        });
        flushConnectWaiters(ch, 1);
        notifyChannelSelectors(ch);
        break;
      }
      case 'lbRefused': {
        if (ch.state === 'closed') return;
        const wasConnecting = ch.state === 'connecting';
        ch.state = 'error';
        ch.lastError = msg.error || 'Local Dual-JVM server refused connection';
        stats.connectionsFailed++;
        stats.lastError = ch.lastError;
        ch.loopback?.close();
        ch.loopback?.dispose();
        ch.loopback = null;
        loopbackClientByConnId.delete(msg.connId);
        activeNetConfig.onLog?.('warn', `[Dual-JVM Loopback] ${ch.lastError}`);
        if (wasConnecting) {
          flushConnectWaiters(ch, -1);
        }
        wakeChannelReaders(ch);
        notifyChannelSelectors(ch);
        break;
      }
      case 'lbWake': {
        ch.loopback?.handleExternalWake(msg.kind);
        wakeChannelReaders(ch);
        notifyChannelSelectors(ch);
        break;
      }
    }
  };
  port.start();
}

export function isLoopbackClientAttached(): boolean {
  return loopbackClientPort !== null;
}

export function detachLoopbackClientPort(): void {
  if (loopbackClientPort) {
    loopbackClientPort.onmessage = null;
    try {
      loopbackClientPort.close();
    } catch {
      // Ignore close failure
    }
    loopbackClientPort = null;
  }
  for (const [connId, ch] of loopbackClientByConnId) {
    const wasConnecting = ch.state === 'connecting';
    ch.loopback?.close();
    ch.loopback?.dispose();
    ch.loopback = null;
    if (ch.state !== 'closed') {
      ch.state = wasConnecting ? 'error' : 'closed';
      ch.lastError = 'Local Dual-JVM server disconnected';
      if (ch.activeCounted) {
        ch.activeCounted = false;
        getOrCreateStats().activeSockets = Math.max(0, getOrCreateStats().activeSockets - 1);
      }
      if (wasConnecting) flushConnectWaiters(ch, -1);
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
    }
    loopbackClientByConnId.delete(connId);
  }
  setLoopbackActive(false);
}

/**
 * Attach the server-side Dual-JVM loopback MessagePort inside serverWorker.
 * Incoming `lbConnect` handshakes are routed straight into the bound MineWebServerSocketChannel's
 * accept queue (or buffered cleanly while DedicatedServer is still finishing startup).
 */
export function attachLoopbackServerPort(
  port: MessagePort,
  options?: { onListening?: (host: string, port: number) => void },
): void {
  detachLoopbackServerPort('Replacing loopback server port');
  loopbackServerPort = port;
  loopbackServerAcceptingEarly = true;
  loopbackServerListeningCb = options?.onListening ?? null;
  setLoopbackActive(true);

  port.onmessage = (ev: MessageEvent<LoopbackPortMessage>) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'lbConnect') {
      const srv = findBoundServerForPort(msg.targetPort);
      if (srv) {
        if (srv.acceptQueue.length >= Math.max(16, srv.backlog)) {
          port.postMessage({
            type: 'lbRefused',
            connId: msg.connId,
            error: `Local server backlog full on port ${msg.targetPort}`,
          } satisfies LoopbackPortMessage);
          return;
        }
        srv.acceptQueue.push({
          connId: msg.connId,
          clientPort: msg.clientPort,
          targetPort: msg.targetPort,
          sab: msg.sab,
        });
        port.postMessage({ type: 'lbAccepted', connId: msg.connId } satisfies LoopbackPortMessage);
        notifyServerSelectors(srv);
        return;
      }

      if (loopbackServerAcceptingEarly) {
        // Server JVM is still booting; hold handshake cleanly until DedicatedServer binds port
        const pendingItem: PendingEarlyLoopbackConnect = {
          connId: msg.connId,
          clientPort: msg.clientPort,
          targetPort: msg.targetPort,
          sab: msg.sab,
          timer: globalThis.setTimeout(() => {
            const idx = pendingEarlyConnects.indexOf(pendingItem);
            if (idx !== -1) {
              pendingEarlyConnects.splice(idx, 1);
              try {
                port.postMessage({
                  type: 'lbRefused',
                  connId: pendingItem.connId,
                  error: `Timed out waiting for local server to bind port ${pendingItem.targetPort}`,
                } satisfies LoopbackPortMessage);
              } catch {
                // Ignore post failure on shutdown
              }
            }
          }, EARLY_CONNECT_TIMEOUT_MS) as unknown as number,
        };
        pendingEarlyConnects.push(pendingItem);
        activeNetConfig.onLog?.(
          'info',
          `[Dual-JVM Loopback] Queued client connect (connId=${msg.connId}) while server initializes port ${msg.targetPort}`,
        );
        return;
      }

      port.postMessage({
        type: 'lbRefused',
        connId: msg.connId,
        error: `No local Dual-JVM server listening on port ${msg.targetPort}`,
      } satisfies LoopbackPortMessage);
      return;
    }

    if (msg.type === 'lbWake') {
      const ch = loopbackServerByConnId.get(msg.connId);
      if (ch) {
        ch.loopback?.handleExternalWake(msg.kind);
        wakeChannelReaders(ch);
        notifyChannelSelectors(ch);
      }
    }
  };
  port.start();
}

export function detachLoopbackServerPort(reason = 'Local Dual-JVM server stopped'): void {
  loopbackServerAcceptingEarly = false;
  loopbackServerListeningCb = null;
  while (pendingEarlyConnects.length > 0) {
    const item = pendingEarlyConnects.shift()!;
    globalThis.clearTimeout(item.timer);
    try {
      loopbackServerPort?.postMessage({
        type: 'lbRefused',
        connId: item.connId,
        error: reason,
      } satisfies LoopbackPortMessage);
    } catch {
      // Ignore post error
    }
  }
  for (const srv of serverChannels.values()) {
    srv.closed = true;
    while (srv.acceptQueue.length > 0) {
      const queued = srv.acceptQueue.shift()!;
      try {
        loopbackServerPort?.postMessage({
          type: 'lbRefused',
          connId: queued.connId,
          error: reason,
        } satisfies LoopbackPortMessage);
      } catch {
        // Ignore post error
      }
    }
    notifyServerSelectors(srv);
  }
  for (const [connId, ch] of loopbackServerByConnId) {
    ch.loopback?.close();
    ch.loopback?.dispose();
    ch.loopback = null;
    if (ch.state !== 'closed') {
      ch.state = 'closed';
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
    }
    loopbackServerByConnId.delete(connId);
  }
  if (loopbackServerPort) {
    loopbackServerPort.onmessage = null;
    try {
      loopbackServerPort.close();
    } catch {
      // Ignore close failure
    }
    loopbackServerPort = null;
  }
  setLoopbackActive(false);
}

export function createNetNatives(): NativeRegistry {
  const stats = getOrCreateStats();
  let txScratch = new Uint8Array(65536);

  return {
    Java_org_lwjgl_system_MineWebNetBridge_selectorCreate(_lib: unknown): number {
      const id = nextSelectorId++;
      selectors.set(id, {
        id,
        interests: new Map(),
        woken: false,
        closed: false,
        waiter: null,
        consecutiveImmediateWakes: 0,
      });
      return id;
    },

    Java_org_lwjgl_system_MineWebNetBridge_selectorClose(_lib: unknown, selectorId: number): void {
      const sel = selectors.get(selectorId);
      if (!sel) return;
      sel.closed = true;
      for (const chId of sel.interests.keys()) {
        channels.get(chId)?.selectors.delete(sel);
        serverChannels.get(chId)?.selectors.delete(sel);
      }
      sel.interests.clear();
      if (sel.waiter) {
        const wake = sel.waiter;
        sel.waiter = null;
        wake();
      }
      selectors.delete(selectorId);
    },

    Java_org_lwjgl_system_MineWebNetBridge_selectorSetInterest(
      _lib: unknown,
      selectorId: number,
      chId: number,
      interestOps: number,
    ): void {
      const sel = selectors.get(selectorId);
      const ch = channels.get(chId);
      const srv = ch ? undefined : serverChannels.get(chId);
      if (!sel || sel.closed) return;

      if (interestOps === 0) {
        sel.interests.delete(chId);
        ch?.selectors.delete(sel);
        srv?.selectors.delete(sel);
        return;
      }

      sel.interests.set(chId, interestOps);
      if (ch) {
        ch.selectors.add(sel);
        if (sel.waiter && computeReadyOps(ch, interestOps) !== 0) {
          const wake = sel.waiter;
          sel.waiter = null;
          wake();
        }
      } else if (srv) {
        srv.selectors.add(sel);
        if (sel.waiter && computeServerReadyOps(srv, interestOps) !== 0) {
          const wake = sel.waiter;
          sel.waiter = null;
          wake();
        }
      }
    },

    Java_org_lwjgl_system_MineWebNetBridge_selectorWakeup(_lib: unknown, selectorId: number): void {
      const sel = selectors.get(selectorId);
      if (!sel || sel.closed) return;
      if (sel.waiter) {
        sel.woken = false;
        const wake = sel.waiter;
        sel.waiter = null;
        wake();
      } else {
        sel.woken = true;
      }
    },

    Java_org_lwjgl_system_MineWebNetBridge_selectorPollReady(
      _lib: unknown,
      selectorId: number,
      chIdsOut: Int32Array | null,
      readyOpsOut: Int32Array | null,
    ): number {
      const sel = selectors.get(selectorId);
      if (!sel || sel.closed || !chIdsOut || !readyOpsOut) return 0;

      const cap = Math.min(chIdsOut.length, readyOpsOut.length);
      let count = 0;
      for (const [chId, ops] of sel.interests.entries()) {
        if (count >= cap) break;
        if (ops === 0) continue;
        const ch = channels.get(chId);
        if (ch) {
          const ready = computeReadyOps(ch, ops);
          if (ready !== 0) {
            chIdsOut[count] = chId | 0;
            readyOpsOut[count] = ready | 0;
            count++;
          }
          continue;
        }
        const srv = serverChannels.get(chId);
        if (srv) {
          const ready = computeServerReadyOps(srv, ops);
          if (ready !== 0) {
            chIdsOut[count] = chId | 0;
            readyOpsOut[count] = ready | 0;
            count++;
          }
        }
      }
      return count;
    },

    async Java_org_lwjgl_system_MineWebNetBridge_selectorWait(
      _lib: unknown,
      selectorId: number,
      timeoutMsRaw: bigint | number,
    ): Promise<number> {
      const sel = selectors.get(selectorId);
      if (!sel || sel.closed) return 0;
      if (sel.woken) {
        sel.woken = false;
        sel.consecutiveImmediateWakes++;
        if (sel.consecutiveImmediateWakes >= 8) {
          sel.consecutiveImmediateWakes = 0;
          await new Promise<void>((r) => globalThis.setTimeout(r, 0));
        }
        return 1;
      }
      if (hasAnyReady(sel)) {
        sel.consecutiveImmediateWakes++;
        if (sel.consecutiveImmediateWakes >= 8) {
          sel.consecutiveImmediateWakes = 0;
          await new Promise<void>((r) => globalThis.setTimeout(r, 0));
        }
        return 1;
      }

      const timeoutMs = asLongNumber(timeoutMsRaw);
      if (timeoutMs === 0) {
        return 0;
      }

      return await new Promise<number>((resolve) => {
        let settled = false;
        let timerId: number | null = null;

        const finish = (ret: number): void => {
          if (settled) return;
          settled = true;
          sel.consecutiveImmediateWakes = 0;
          if (sel.waiter === onWake) {
            sel.waiter = null;
          }
          if (timerId !== null) {
            globalThis.clearTimeout(timerId);
            timerId = null;
          }
          resolve(ret);
        };

        const onWake = (): void => finish(1);
        sel.waiter = onWake;

        armLoopbackWaitersForSelector(sel);

        if (sel.woken) {
          sel.woken = false;
          finish(1);
          return;
        }
        if (hasAnyReady(sel)) {
          finish(1);
          return;
        }

        if (timeoutMs > 0) {
          timerId = globalThis.setTimeout(() => finish(0), Math.min(timeoutMs, 2147483647)) as unknown as number;
        }
      });
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketCreate(_lib: unknown): number {
      const id = nextChannelId++;
      channels.set(id, {
        id,
        state: 'new',
        ws: null,
        chunks: [],
        chunksHead: 0,
        queuedBytes: 0,
        rxShutdown: false,
        txShutdown: false,
        localPort: allocLocalPort(),
        lastError: null,
        connectWaiters: [],
        readWaiters: [],
        selectors: new Set(),
        backpressureTimer: null,
        activeCounted: false,
        worker: null,
        rxSab: null,
        rxHdr: null,
        rxData: null,
        resolvedHostPort: '',
        loopback: null,
        loopbackConnId: 0,
        loopbackPort: null,
      });
      return id;
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketConnect(
      _lib: unknown,
      chId: number,
      hostUtf8: Int8Array | null,
      port: number,
    ): number {
      const ch = channels.get(chId);
      if (!ch) return -1;

      const rawHost = decodeUtf8Slice(hostUtf8).trim();
      const cheerpOs =
        globalThis.__mwCheerpOS ??
        (typeof window !== 'undefined'
          ? (window as unknown as { __mwCheerpOS?: CheerpOSInternals }).__mwCheerpOS
          : undefined);
      const resolvedHost = cheerpOs?.localDnsResolver?.reverseLookup(rawHost) || rawHost;

      // Dual-JVM zero-copy SharedArrayBuffer loopback interception
      if (loopbackClientPort && isLoopbackTargetAddress(resolvedHost, port, loopbackClientServerPort)) {
        const connId = nextLoopbackConnId++;
        let sab: SharedArrayBuffer;
        try {
          sab = createLoopbackSab(connId, ch.localPort, port);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          ch.state = 'error';
          ch.lastError = msg;
          stats.connectionsFailed++;
          stats.lastError = msg;
          activeNetConfig.onLog?.('error', `[Dual-JVM Loopback] ${msg}`);
          notifyChannelSelectors(ch);
          return -1;
        }
        const wakeSink = createPortWakeSink(loopbackClientPort);
        const ep = new LoopbackEndpoint(sab, 'client', { wakeSink });
        ch.loopback = ep;
        ch.loopbackConnId = connId;
        ch.loopbackPort = loopbackClientPort;
        ch.state = 'connecting';
        ch.lastError = null;
        ch.resolvedHostPort = `${resolvedHost}:${port}`;
        stats.lastTarget = `loopback://${resolvedHost}:${port}`;
        loopbackClientByConnId.set(connId, ch);
        activeNetConfig.onLog?.(
          'info',
          `[Dual-JVM Loopback] Connecting ${resolvedHost}:${port} over zero-copy SAB ring (connId=${connId})`,
        );
        loopbackClientPort.postMessage({
          type: 'lbConnect',
          connId,
          clientPort: ch.localPort,
          targetPort: port,
          sab,
        } satisfies LoopbackPortMessage);
        return 0;
      }

      const wsInfo = buildWebSocketCandidates(resolvedHost, port);

      if ('error' in wsInfo) {
        ch.state = 'error';
        ch.lastError = wsInfo.error;
        stats.connectionsFailed++;
        stats.lastError = wsInfo.error;
        activeNetConfig.onLog?.('error', `[WS] ${wsInfo.error}`);
        notifyChannelSelectors(ch);
        return -1;
      }

      const candidates = wsInfo.urls;
      const logPrefix = activeNetConfig.proxyMode === 'custom' ? '[WS-TCP]' : '[WS]';
      const hostPort = `${resolvedHost}:${port}`;
      stats.lastTarget = hostPort;
      ch.state = 'connecting';
      ch.lastError = null;
      ch.resolvedHostPort = hostPort;
      activeNetConfig.onLog?.(
        'info',
        `${logPrefix} Connecting ${hostPort} via ${candidates[0].redactedUrl}`,
      );

      const worker = ensureNetWorker();
      if (worker) {
        const rxSab =
          typeof SharedArrayBuffer !== 'undefined'
            ? new SharedArrayBuffer(NET_RX_RING_HDR_BYTES + NET_RX_RING_CAP)
            : null;
        ch.worker = worker;
        ch.rxSab = rxSab;
        ch.rxHdr = rxSab ? new Int32Array(rxSab, 0, NET_RX_RING_HDR_BYTES >> 2) : null;
        ch.rxData = rxSab ? new Uint8Array(rxSab, NET_RX_RING_HDR_BYTES) : null;
        worker.postMessage({
          type: 'connect',
          chId,
          urls: candidates,
          rxSab,
          hostPort,
          logPrefix,
        } satisfies NetWorkerReq);
        return 0;
      }

      const failConnect = (errMsg: string): void => {
        ch.state = 'error';
        ch.lastError = errMsg;
        stats.connectionsFailed++;
        stats.lastError = errMsg;
        activeNetConfig.onLog?.('warn', `${logPrefix} ${errMsg}`);
        flushConnectWaiters(ch, -1);
        wakeChannelReaders(ch);
        notifyChannelSelectors(ch);
      };

      const openCandidate = (idx: number): boolean => {
        if (ch.state !== 'connecting') return false;
        const candidate = candidates[idx];
        let ws: WebSocket;
        try {
          ws = new WebSocket(candidate.url);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (idx + 1 < candidates.length) {
            activeNetConfig.onLog?.(
              'info',
              `${logPrefix} Retrying ${resolvedHost}:${port} via ${candidates[idx + 1].redactedUrl}`,
            );
            return openCandidate(idx + 1);
          }
          failConnect(msg);
          return false;
        }

        ws.binaryType = 'arraybuffer';
        ch.ws = ws;

        ws.onopen = () => {
          if (ch.ws !== ws || ch.state === 'closed') return;
          ch.state = 'open';
          stats.connectionsOpened++;
          if (!ch.activeCounted) {
            ch.activeCounted = true;
            stats.activeSockets++;
          }
          flushConnectWaiters(ch, 1);
          notifyChannelSelectors(ch);
        };

        ws.onmessage = (ev: MessageEvent) => {
          if (ch.ws !== ws) return;
          const pushBytes = (bytes: Uint8Array): void => {
            if (ch.ws !== ws || bytes.byteLength === 0 || ch.state === 'closed') return;
            ch.chunks.push(bytes);
            ch.queuedBytes += bytes.byteLength;
            stats.bytesReceived += bytes.byteLength;
            wakeChannelReaders(ch);
            notifyChannelSelectors(ch);
          };

          if (ev.data instanceof ArrayBuffer) {
            pushBytes(new Uint8Array(ev.data));
          } else if (ev.data instanceof Blob) {
            void ev.data.arrayBuffer().then((ab) => {
              pushBytes(new Uint8Array(ab));
            });
          }
        };

        ws.onerror = () => {
          if (ch.ws !== ws) return;
          if (ch.state === 'connecting' && idx + 1 >= candidates.length) {
            ch.lastError = `WebSocket connection failed to ${resolvedHost}:${port}`;
            stats.lastError = ch.lastError;
            activeNetConfig.onLog?.('warn', `${logPrefix} ${ch.lastError}`);
          }
        };

        ws.onclose = (ev: CloseEvent) => {
          if (ch.ws !== ws) return;
          if (ch.backpressureTimer !== null) {
            globalThis.clearTimeout(ch.backpressureTimer);
            ch.backpressureTimer = null;
          }
          if (ch.activeCounted) {
            ch.activeCounted = false;
            stats.activeSockets = Math.max(0, stats.activeSockets - 1);
          }

          if (ch.state === 'connecting') {
            if (idx + 1 < candidates.length) {
              activeNetConfig.onLog?.(
                'info',
                `${logPrefix} Retrying ${resolvedHost}:${port} via ${candidates[idx + 1].redactedUrl}`,
              );
              openCandidate(idx + 1);
              return;
            }
            failConnect(
              `Connection refused or closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''}) for ${resolvedHost}:${port}`,
            );
            return;
          }
          if (ch.state === 'open') {
            ch.state = 'closed';
          }
          wakeChannelReaders(ch);
          notifyChannelSelectors(ch);
        };

        return true;
      };

      return openCandidate(0) ? 0 : -1;
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketFinishConnect(_lib: unknown, chId: number): number {
      const ch = channels.get(chId);
      if (!ch) return -1;
      if (ch.state === 'open') return 1;
      if (ch.state === 'connecting') return 0;
      return -1;
    },

    async Java_org_lwjgl_system_MineWebNetBridge_socketWaitConnect(
      _lib: unknown,
      chId: number,
    ): Promise<number> {
      const ch = channels.get(chId);
      if (!ch) return -1;
      if (ch.state === 'open') return 1;
      if (ch.state !== 'connecting') return -1;

      return await new Promise<number>((resolve) => {
        ch.connectWaiters.push(resolve);
      });
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketRead(
      _lib: unknown,
      chId: number,
      dst: Int8Array | null,
      off: number,
      len: number,
    ): number {
      const ch = channels.get(chId);
      if (!ch || !dst) return -2;
      if (len <= 0) return 0;
      return readFromChannel(ch, dst, off, len);
    },

    async Java_org_lwjgl_system_MineWebNetBridge_socketReadBlocking(
      _lib: unknown,
      chId: number,
      dst: Int8Array | null,
      off: number,
      len: number,
    ): Promise<number> {
      const ch = channels.get(chId);
      if (!ch || !dst) return -2;
      if (len <= 0) return 0;

      while (true) {
        const res = readFromChannel(ch, dst, off, len);
        if (res !== 0) {
          return res;
        }
        if (ch.loopback) {
          ch.loopback.armReadWait(() => {
            wakeChannelReaders(ch);
            notifyChannelSelectors(ch);
          });
        }
        await new Promise<void>((resolve) => {
          ch.readWaiters.push(resolve);
        });
      }
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketWrite(
      _lib: unknown,
      chId: number,
      src: Int8Array | null,
      off: number,
      len: number,
    ): number {
      const ch = channels.get(chId);
      if (!ch || !src || ch.state !== 'open' || ch.txShutdown) {
        return -1;
      }
      if (len <= 0) return 0;

      if (ch.loopback) {
        const written = ch.loopback.write(src, off, len);
        if (written > 0) {
          stats.bytesSent += written;
          return written;
        }
        if (written === 0) {
          ch.loopback.armWriteWait(() => notifyChannelSelectors(ch));
          return 0;
        }
        if (ch.loopback.isClosed()) {
          ch.state = 'closed';
        }
        return -1;
      }

      if (ch.worker) {
        if (ch.rxHdr && Atomics.load(ch.rxHdr, NET_IDX_TX_PAUSED) !== 0) {
          return 0;
        }
        const txBuf = new Uint8Array(len);
        txBuf.set(new Uint8Array(src.buffer, src.byteOffset + off, len), 0);
        ch.worker.postMessage(
          { type: 'tx', chId, data: txBuf.buffer } satisfies NetWorkerReq,
          [txBuf.buffer],
        );
        stats.bytesSent += len;
        return len;
      }

      if (!ch.ws || ch.ws.readyState !== WebSocket.OPEN) {
        return -1;
      }
      if (ch.ws.bufferedAmount >= WS_WRITE_HIGH_WATERMARK) {
        scheduleBackpressureCheck(ch);
        return 0;
      }

      // Copy slice into reusable scratch buffer before WebSocket.send (which copies synchronously per spec).
      if (len > txScratch.byteLength) {
        let cap = txScratch.byteLength;
        while (cap < len) cap *= 2;
        txScratch = new Uint8Array(cap);
      }
      txScratch.set(new Uint8Array(src.buffer, src.byteOffset + off, len), 0);
      ch.ws.send(txScratch.subarray(0, len));
      stats.bytesSent += len;
      return len;
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketShutdown(_lib: unknown, chId: number, how: number): void {
      const ch = channels.get(chId);
      if (!ch) return;
      if (how === 0 || how === 2) {
        ch.rxShutdown = true;
        ch.loopback?.shutdownInput();
      }
      if (how === 1 || how === 2) {
        ch.txShutdown = true;
        ch.loopback?.shutdownOutput();
      }
      if (ch.worker) {
        ch.worker.postMessage({ type: 'shutdown', chId, how } satisfies NetWorkerReq);
      }
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketClose(_lib: unknown, chId: number): void {
      const ch = channels.get(chId);
      if (!ch) return;

      const wasConnecting = ch.state === 'connecting';
      ch.state = 'closed';
      ch.rxShutdown = true;
      ch.txShutdown = true;
      ch.chunks.length = 0;
      ch.chunksHead = 0;
      ch.queuedBytes = 0;
      if (ch.backpressureTimer !== null) {
        globalThis.clearTimeout(ch.backpressureTimer);
        ch.backpressureTimer = null;
      }
      if (ch.activeCounted) {
        ch.activeCounted = false;
        stats.activeSockets = Math.max(0, stats.activeSockets - 1);
      }
      if (ch.loopback) {
        const lbRole = ch.loopback.role;
        const connId = ch.loopbackConnId;
        ch.loopback.close();
        ch.loopback.dispose();
        ch.loopback = null;
        ch.loopbackPort = null;
        if (lbRole === 'client') {
          loopbackClientByConnId.delete(connId);
        } else {
          loopbackServerByConnId.delete(connId);
        }
      }
      if (ch.worker) {
        ch.worker.postMessage({ type: 'close', chId } satisfies NetWorkerReq);
        ch.worker = null;
        ch.rxSab = null;
        ch.rxHdr = null;
        ch.rxData = null;
      }
      if (ch.ws) {
        try {
          if (ch.ws.readyState === WebSocket.OPEN || ch.ws.readyState === WebSocket.CONNECTING) {
            ch.ws.close(1000);
          }
        } catch {
          // Ignore close errors
        }
        ch.ws = null;
      }
      if (wasConnecting) {
        flushConnectWaiters(ch, -1);
      }
      wakeChannelReaders(ch);
      notifyChannelSelectors(ch);
      for (const sel of ch.selectors) {
        sel.interests.delete(chId);
      }
      ch.selectors.clear();
      channels.delete(chId);
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketLocalPort(_lib: unknown, chId: number): number {
      return channels.get(chId)?.localPort ?? 49152;
    },

    Java_org_lwjgl_system_MineWebNetBridge_socketLastError(_lib: unknown, chId: number): Int8Array | null {
      const msg = channels.get(chId)?.lastError;
      return msg ? encodeUtf8Int8(msg) : null;
    },

    Java_org_lwjgl_system_MineWebNetBridge_serverSocketCreate(_lib: unknown): number {
      const id = nextChannelId++;
      serverChannels.set(id, {
        id,
        host: '127.0.0.1',
        port: 0,
        bound: false,
        closed: false,
        backlog: 50,
        acceptQueue: [],
        selectors: new Set(),
      });
      return id;
    },

    Java_org_lwjgl_system_MineWebNetBridge_serverSocketBind(
      _lib: unknown,
      chId: number,
      hostUtf8: Int8Array | null,
      port: number,
      backlog: number,
    ): number {
      const srv = serverChannels.get(chId);
      if (!srv || srv.closed || srv.bound) return -1;
      const host = decodeUtf8Slice(hostUtf8).trim() || '127.0.0.1';
      const boundPort = port > 0 ? port : LOOPBACK_DEFAULT_PORT;
      if (findBoundServerForPort(boundPort) !== null) {
        return -1;
      }
      srv.host = host;
      srv.port = boundPort;
      srv.backlog = Math.max(1, backlog || 50);
      srv.bound = true;

      activeNetConfig.onLog?.(
        'info',
        `[Dual-JVM Loopback] ServerSocketChannel listening on ${srv.host}:${srv.port} (SAB loopback)`,
      );

      // Deliver any client connections queued while the server JVM was booting (FIFO order)
      const remainingEarly: PendingEarlyLoopbackConnect[] = [];
      for (const item of pendingEarlyConnects) {
        if (item.targetPort === boundPort) {
          globalThis.clearTimeout(item.timer);
          srv.acceptQueue.push({
            connId: item.connId,
            clientPort: item.clientPort,
            targetPort: item.targetPort,
            sab: item.sab,
          });
          try {
            loopbackServerPort?.postMessage({
              type: 'lbAccepted',
              connId: item.connId,
            } satisfies LoopbackPortMessage);
          } catch {
            // Ignore post failure on shutdown
          }
        } else {
          remainingEarly.push(item);
        }
      }
      pendingEarlyConnects.length = 0;
      for (const rem of remainingEarly) {
        pendingEarlyConnects.push(rem);
      }

      if (srv.acceptQueue.length > 0) {
        notifyServerSelectors(srv);
      }
      loopbackServerListeningCb?.(srv.host, srv.port);
      return boundPort;
    },

    Java_org_lwjgl_system_MineWebNetBridge_serverSocketAccept(_lib: unknown, chId: number): number {
      const srv = serverChannels.get(chId);
      if (!srv || srv.closed) return -1;
      if (srv.acceptQueue.length === 0) return 0;

      const item = srv.acceptQueue.shift()!;
      const wakeSink = createPortWakeSink(loopbackServerPort);
      let ep: LoopbackEndpoint;
      try {
        ep = new LoopbackEndpoint(item.sab, 'server', { wakeSink });
      } catch {
        return 0;
      }

      const childId = nextChannelId++;
      const childCh: WsChannelState = {
        id: childId,
        state: 'open',
        ws: null,
        chunks: [],
        chunksHead: 0,
        queuedBytes: 0,
        rxShutdown: false,
        txShutdown: false,
        localPort: srv.port,
        lastError: null,
        connectWaiters: [],
        readWaiters: [],
        selectors: new Set(),
        backpressureTimer: null,
        activeCounted: true,
        worker: null,
        rxSab: null,
        rxHdr: null,
        rxData: null,
        resolvedHostPort: `127.0.0.1:${item.clientPort}`,
        loopback: ep,
        loopbackConnId: item.connId,
        loopbackPort: loopbackServerPort,
      };
      channels.set(childId, childCh);
      loopbackServerByConnId.set(item.connId, childCh);
      stats.connectionsOpened++;
      stats.activeSockets++;
      stats.lastTarget = `loopback-accept://127.0.0.1:${item.clientPort}`;
      ep.armReadWait(() => {
        wakeChannelReaders(childCh);
        notifyChannelSelectors(childCh);
      });
      activeNetConfig.onLog?.(
        'info',
        `[Dual-JVM Loopback] Accepted client connection (connId=${item.connId}, childChId=${childId})`,
      );
      return childId;
    },

    Java_org_lwjgl_system_MineWebNetBridge_serverSocketClose(_lib: unknown, chId: number): void {
      const srv = serverChannels.get(chId);
      if (!srv) return;
      srv.closed = true;
      srv.bound = false;
      while (srv.acceptQueue.length > 0) {
        const queued = srv.acceptQueue.shift()!;
        try {
          loopbackServerPort?.postMessage({
            type: 'lbRefused',
            connId: queued.connId,
            error: 'Local Dual-JVM server socket closed',
          } satisfies LoopbackPortMessage);
        } catch {
          // Ignore post error
        }
      }
      notifyServerSelectors(srv);
      for (const sel of srv.selectors) {
        sel.interests.delete(chId);
      }
      srv.selectors.clear();
      serverChannels.delete(chId);
    },

    Java_org_lwjgl_system_MineWebNetBridge_serverSocketLocalPort(_lib: unknown, chId: number): number {
      const srv = serverChannels.get(chId);
      return srv && srv.bound ? srv.port : -1;
    },

    Java_sun_nio_ch_UnixDispatcher_init(_lib: unknown): void {},
    Java_sun_nio_ch_UnixDispatcher_close0(_lib: unknown, _fd: unknown): void {},
    Java_sun_nio_ch_UnixDispatcher_preClose0(_lib: unknown, _fd: unknown): void {},
  };
}
