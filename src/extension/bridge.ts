import { L } from '../i18n';

export interface ExtensionStatus {
  installed: boolean;
  checking: boolean;
  version: string | null;
  error?: string;
}

export interface RawExtensionFetchResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: Uint8Array;
}

interface ExtensionMessageReply {
  __mlExt: 'res';
  id: string;
  ok: boolean;
  version?: string;
  capabilities?: string[];
  status?: number;
  statusText?: string;
  headers?: [string, string][];
  bodyBase64?: string;
  error?: string;
}

export const EXTENSION_DOWNLOAD_URL = '/monalauncher-web-helper.zip';
export const EXTENSION_FIREFOX_DOWNLOAD_URL = '/monalauncher-web-helper-firefox.zip';
export const EXTENSION_CHROME_STORE_URL =
  'https://chromewebstore.google.com/detail/monalauncher-web-helper/aclbcjokgldldbdimmojcgoknajimeak';
export const EXTENSION_CHROME_STORE_PUBLISHED = true;
export const EXTENSION_FIREFOX_AMO_URL =
  'https://addons.mozilla.org/ja/firefox/addon/monalauncher-web-helper/';
export const EXTENSION_FIREFOX_AMO_PUBLISHED = true;

export type BrowserFamily = 'chrome' | 'edge' | 'firefox' | 'safari' | 'other';

export interface BrowserInfo {
  family: BrowserFamily;
  label: string;
  isMobile: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  isChromium: boolean;
  isSupported: boolean;
  extensionsUrl: string;
}

/** Detect current browser family and platform support for MonaLauncher Web Helper. */
export function detectBrowserInfo(): BrowserInfo {
  if (typeof navigator === 'undefined') {
    return {
      family: 'other',
      label: L('その他のブラウザ', 'Other browser'),
      isMobile: false,
      isAndroid: false,
      isIOS: false,
      isChromium: false,
      isSupported: false,
      extensionsUrl: 'chrome://extensions',
    };
  }

  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIOS =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua));
  const isMobile = isAndroid || isIOS || /Mobile/i.test(ua);

  if (/EdgA?\//i.test(ua)) {
    return {
      family: 'edge',
      label: isMobile ? 'Microsoft Edge (Mobile)' : 'Microsoft Edge',
      isMobile,
      isAndroid,
      isIOS,
      isChromium: true,
      isSupported: !isMobile,
      extensionsUrl: 'edge://extensions',
    };
  }
  if (/Firefox\//i.test(ua)) {
    return {
      family: 'firefox',
      label: isAndroid ? 'Firefox for Android' : 'Firefox',
      isMobile,
      isAndroid,
      isIOS,
      isChromium: false,
      isSupported: !isMobile || isAndroid,
      extensionsUrl: isAndroid ? '' : 'about:debugging#/runtime/this-firefox',
    };
  }
  if (/(?:Chrome|Chromium|CriOS)\//i.test(ua)) {
    return {
      family: 'chrome',
      label: isMobile ? 'Google Chrome (Mobile)' : 'Google Chrome',
      isMobile,
      isAndroid,
      isIOS,
      isChromium: true,
      isSupported: !isMobile,
      extensionsUrl: 'chrome://extensions',
    };
  }
  if (/Safari\//i.test(ua)) {
    return {
      family: 'safari',
      label: isIOS ? 'Safari (iOS)' : 'Safari',
      isMobile,
      isAndroid,
      isIOS,
      isChromium: false,
      isSupported: false,
      extensionsUrl: '',
    };
  }
  return {
    family: 'other',
    label: L('その他のブラウザ', 'Other browser'),
    isMobile,
    isAndroid,
    isIOS,
    isChromium: false,
    isSupported: false,
    extensionsUrl: 'chrome://extensions',
  };
}

/** Synchronously check if extension content script has already stamped the DOM root. */
export function hasExtensionDomMarker(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.documentElement?.dataset?.monalauncherExtVersion);
}

function getExtMissingError(): string {
  return L(
    'MonaLauncher Web Helper 拡張機能が検出されません。拡張機能を導入・有効化してページを再読み込みしてください。',
    'MonaLauncher Web Helper extension was not detected. Please install and enable it, then reload the page.',
  );
}
const EXT_FETCH_TIMEOUT_MS = 25_000;

let currentStatus: ExtensionStatus = {
  installed: false,
  checking: typeof window !== 'undefined',
  version: null,
};

let nextReqSeq = 1;
let listenersAttached = false;
let lastAutoRecheckAt = 0;
let activeDetectPromise: Promise<ExtensionStatus> | null = null;
const AUTO_RECHECK_THROTTLE_MS = 2000;

const statusSubscribers = new Set<(status: ExtensionStatus) => void>();
const pendingRequests = new Map<
  string,
  {
    resolve: (reply: ExtensionMessageReply) => void;
    reject: (err: Error) => void;
    timer: number;
    cleanupAbort?: () => void;
  }
>();

function notifySubscribers(): void {
  const snapshot = { ...currentStatus };
  for (const listener of statusSubscribers) {
    try {
      listener(snapshot);
    } catch {
      // Ignore subscriber errors
    }
  }
}

function setStatus(next: ExtensionStatus): void {
  currentStatus = { ...next };
  notifySubscribers();
}

export function normalizeHeadersRecord(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;

  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }

  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0])] = String(pair[1]);
      }
    }
    return out;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      out[key] = String(value);
    }
  }
  return out;
}

export function normalizeBodyBytes(
  body?: BodyInit | Uint8Array | ArrayBuffer | null,
): Uint8Array | null {
  if (body === null || body === undefined) {
    return null;
  }
  if (typeof body === 'string') {
    return new TextEncoder().encode(body);
  }
  if (body instanceof URLSearchParams) {
    return new TextEncoder().encode(body.toString());
  }
  if (body instanceof ArrayBuffer) {
    return new Uint8Array(body);
  }
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  throw new Error('Unsupported request body type for MonaLauncher extension bridge');
}

export function buildExtensionFetchResponse(
  method: string,
  raw: RawExtensionFetchResponse,
): Response {
  const upperMethod = method.toUpperCase();
  const isNullBody =
    upperMethod === 'HEAD' ||
    raw.status === 101 ||
    raw.status === 204 ||
    raw.status === 205 ||
    raw.status === 304;

  const headers = new Headers();
  for (const [name, value] of raw.headers) {
    try {
      headers.append(name, value);
    } catch {
      // Ignore invalid or forbidden header names
    }
  }

  if (isNullBody) {
    return new Response(null, {
      status: raw.status,
      statusText: raw.statusText,
      headers,
    });
  }

  const bodyBuf =
    raw.body.byteOffset === 0 &&
    raw.body.byteLength === raw.body.buffer.byteLength &&
    raw.body.buffer instanceof ArrayBuffer
      ? raw.body.buffer
      : raw.body.slice().buffer;

  return new Response(bodyBuf, {
    status: raw.status,
    statusText: raw.statusText,
    headers,
  });
}

function encodeBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function ensureWindowListeners(): void {
  if (listenersAttached || typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  listenersAttached = true;

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as Partial<ExtensionMessageReply> | null;
    if (!data || data.__mlExt !== 'res' || typeof data.id !== 'string') {
      return;
    }

    const entry = pendingRequests.get(data.id);
    if (!entry) return;

    pendingRequests.delete(data.id);
    window.clearTimeout(entry.timer);
    entry.cleanupAbort?.();
    entry.resolve(data as ExtensionMessageReply);
  });

  window.addEventListener('monalauncher-ext-ready', () => {
    void detectExtension(1000);
  });

  const maybeAutoRecheck = (): void => {
    if (currentStatus.installed || currentStatus.checking) {
      return;
    }
    const now = Date.now();
    if (now - lastAutoRecheckAt < AUTO_RECHECK_THROTTLE_MS) {
      return;
    }
    lastAutoRecheckAt = now;
    void detectExtension(1000, { silent: true });
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      maybeAutoRecheck();
    }
  });

  window.addEventListener('focus', () => {
    maybeAutoRecheck();
  });
}

function sendExtensionMessage(
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ExtensionMessageReply> {
  ensureWindowListeners();

  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Extension bridge is only available on Main Thread'));
  }

  if (signal?.aborted) {
    return Promise.reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
  }

  const id = `ml-${Date.now()}-${nextReqSeq++}`;
  return new Promise<ExtensionMessageReply>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      const pending = pendingRequests.get(id);
      if (pending) {
        pendingRequests.delete(id);
        pending.cleanupAbort?.();
        reject(
          new Error(
            L(
              '拡張機能からの応答がタイムアウトしました。拡張機能が有効か確認してください。',
              'Timed out waiting for the extension response. Please verify the extension is enabled.',
            ),
          ),
        );
      }
    }, timeoutMs);

    let cleanupAbort: (() => void) | undefined;
    if (signal) {
      const onAbort = (): void => {
        const pending = pendingRequests.get(id);
        if (pending) {
          pendingRequests.delete(id);
          window.clearTimeout(timer);
          reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
        }
      };
      signal.addEventListener('abort', onAbort, { once: true });
      cleanupAbort = () => signal.removeEventListener('abort', onAbort);
    }

    pendingRequests.set(id, { resolve, reject, timer, cleanupAbort });

    window.postMessage(
      {
        __mlExt: 'req',
        id,
        ...payload,
      },
      window.location.origin,
    );
  });
}

export function getExtensionStatus(): ExtensionStatus {
  return { ...currentStatus };
}

export function isExtensionReady(): boolean {
  return currentStatus.installed;
}

export function subscribeExtensionStatus(listener: (status: ExtensionStatus) => void): () => void {
  statusSubscribers.add(listener);
  listener({ ...currentStatus });
  return () => {
    statusSubscribers.delete(listener);
  };
}

export function detectExtension(
  timeoutMs = 1500,
  options?: { silent?: boolean },
): Promise<ExtensionStatus> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve({ installed: false, checking: false, version: null });
  }

  ensureWindowListeners();

  if (activeDetectPromise) {
    return activeDetectPromise;
  }

  const silent = Boolean(options?.silent);
  if (!silent) {
    setStatus({
      installed: currentStatus.installed,
      checking: true,
      version: currentStatus.version,
    });
  }

  activeDetectPromise = (async (): Promise<ExtensionStatus> => {
    try {
      const reply = await sendExtensionMessage({ action: 'ping' }, timeoutMs);
      if (reply.ok && typeof reply.version === 'string') {
        const next: ExtensionStatus = {
          installed: true,
          checking: false,
          version: reply.version,
        };
        setStatus(next);
        return { ...next };
      }

      const next: ExtensionStatus = {
        installed: false,
        checking: false,
        version: null,
        error: reply.error || getExtMissingError(),
      };
      if (!silent || currentStatus.checking) {
        setStatus(next);
      }
      return { ...next };
    } catch (err) {
      const next: ExtensionStatus = {
        installed: false,
        checking: false,
        version: null,
        error: err instanceof Error ? err.message : String(err),
      };
      if (!silent || currentStatus.checking) {
        setStatus(next);
      }
      return { ...next };
    } finally {
      activeDetectPromise = null;
    }
  })();

  return activeDetectPromise;
}

export async function extensionFetchRaw(
  url: string | URL,
  init?: RequestInit & { rawBodyBytes?: Uint8Array | null },
): Promise<RawExtensionFetchResponse> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('extensionFetchRaw is only supported on the main browser window');
  }

  ensureWindowListeners();

  const domExtVersion = document.documentElement?.dataset?.monalauncherExtVersion;
  if (!currentStatus.installed && !domExtVersion) {
    throw new Error(getExtMissingError());
  }

  const targetUrl = typeof url === 'string' ? url : url.toString();
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = normalizeHeadersRecord(init?.headers);
  const bodyBytes =
    init?.rawBodyBytes !== undefined ? init.rawBodyBytes : normalizeBodyBytes(init?.body);
  const bodyBase64 = bodyBytes && bodyBytes.byteLength > 0 ? encodeBase64(bodyBytes) : '';

  const reply = await sendExtensionMessage(
    {
      action: 'fetch',
      url: targetUrl,
      method,
      headers,
      bodyBase64,
    },
    EXT_FETCH_TIMEOUT_MS,
    init?.signal ?? undefined,
  );

  if (!reply.ok || typeof reply.status !== 'number') {
    throw new Error(
      reply.error ||
        L(
          `拡張機能経由の通信に失敗しました: ${targetUrl}`,
          `Request via browser extension failed: ${targetUrl}`,
        ),
    );
  }

  if (!currentStatus.installed && domExtVersion) {
    setStatus({
      installed: true,
      checking: false,
      version: domExtVersion,
    });
  }

  return {
    status: reply.status,
    statusText: reply.statusText ?? '',
    headers: Array.isArray(reply.headers) ? reply.headers : [],
    body: reply.bodyBase64 ? decodeBase64(reply.bodyBase64) : new Uint8Array(0),
  };
}

export async function extensionFetch(url: string | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const raw = await extensionFetchRaw(url, init);
  return buildExtensionFetchResponse(method, raw);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  ensureWindowListeners();
}
