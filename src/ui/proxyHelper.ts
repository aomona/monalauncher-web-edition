export type ProxyCommandPlatform = 'unix' | 'windows' | 'npx';
export type ProxyQuickMode = 'local' | 'tunnel';

export const DEFAULT_LOCAL_PROXY_URL = 'ws://127.0.0.1:25566/mc-tcp';
export const DEFAULT_PROXY_PORT = 25566;
export const PRODUCTION_APP_ORIGIN = 'https://monalauncher-web.lolipop-now.app';

export interface ProxyCommandOptions {
  platform: ProxyCommandPlatform;
  mode: ProxyQuickMode;
  origin: string;
  token: string;
  port?: number;
}

export type ProxyHealthResult =
  | {
      status: 'ok';
      proxyUrl: string;
      mode: string;
      allowedServers: string[];
      activeConnections: number;
      requiresToken: boolean;
      version?: string;
      tunnelUrl?: string | null;
    }
  | {
      status: 'token_mismatch';
      proxyUrl: string;
    }
  | {
      status: 'unreachable';
      message: string;
    };

export function generateProxyToken(): string {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `ml_${b64url}`;
}

export function detectDefaultProxyPlatform(): ProxyCommandPlatform {
  if (typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)) {
    return 'windows';
  }
  return 'unix';
}

export function isLoopbackProxyUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const h = u.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
  } catch {
    return false;
  }
}

export function extractLocalProxyPort(rawUrl: string): number | undefined {
  try {
    const u = new URL(rawUrl.trim());
    const h = u.hostname.toLowerCase();
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '[::1]' && h !== '::1') {
      return undefined;
    }
    if (!u.port) return undefined;
    const p = Number(u.port);
    return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : undefined;
  } catch {
    return undefined;
  }
}

function isShellSafeArg(value: string): boolean {
  return /^[A-Za-z0-9._:/=-]+$/.test(value);
}

function quoteSh(value: string): string {
  if (isShellSafeArg(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function quotePs(value: string): string {
  if (isShellSafeArg(value)) return value;
  return `'${value.replace(/'/g, `''`)}'`;
}

export function buildProxyOneLiner(opts: ProxyCommandOptions): string {
  const baseOrigin = (opts.origin || PRODUCTION_APP_ORIGIN).trim().replace(/\/+$/, '') || PRODUCTION_APP_ORIGIN;
  const isCustomOrigin = baseOrigin !== PRODUCTION_APP_ORIGIN;
  const token = opts.token.trim();
  const customPort =
    opts.mode === 'local' &&
    typeof opts.port === 'number' &&
    Number.isInteger(opts.port) &&
    opts.port >= 1 &&
    opts.port <= 65535 &&
    opts.port !== DEFAULT_PROXY_PORT
      ? opts.port
      : undefined;

  const args: string[] = [];
  if (opts.mode === 'tunnel') {
    args.push('--tunnel');
  }
  if (customPort !== undefined) {
    args.push('--port', String(customPort));
  }
  if (token) {
    args.push('--token', token);
  }

  if (opts.platform === 'npx') {
    const npxArgs = [...args];
    if (isCustomOrigin) {
      npxArgs.push('--app-url', baseOrigin);
    }
    const rendered = npxArgs.map(quoteSh).join(' ');
    return rendered ? `npx -y monalauncher-proxy ${rendered}` : 'npx -y monalauncher-proxy';
  }

  if (opts.platform === 'windows') {
    const scriptUrl = `${baseOrigin}/proxy.ps1`;
    const envPrefix = isCustomOrigin ? `$env:MONA_PROXY_BASE_URL=${quotePs(baseOrigin)}; ` : '';
    if (args.length === 0) {
      return `${envPrefix}irm ${scriptUrl} | iex`;
    }
    const rendered = args.map(quotePs).join(' ');
    return `${envPrefix}& ([scriptblock]::Create((irm ${scriptUrl}))) ${rendered}`;
  }

  // POSIX sh (macOS / Linux)
  const scriptUrl = `${baseOrigin}/proxy.sh`;
  const envPrefix = isCustomOrigin ? `MONA_PROXY_BASE_URL=${quoteSh(baseOrigin)} ` : '';
  if (args.length === 0) {
    return `curl -fsSL ${scriptUrl} | ${envPrefix}sh`;
  }
  const rendered = args.map(quoteSh).join(' ');
  return `curl -fsSL ${scriptUrl} | ${envPrefix}sh -s -- ${rendered}`;
}

export function deriveProxyInfoUrl(rawProxyUrl: string, token?: string): string | null {
  const trimmed = rawProxyUrl.trim();
  if (!trimmed) return null;
  try {
    const normalized = trimmed.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }
    const cleanPath = u.pathname.replace(/\/+$/, '');
    u.pathname = cleanPath && cleanPath !== '/' ? `${cleanPath}/info` : '/mc-tcp/info';
    u.search = '';
    u.hash = '';
    const trimmedToken = token?.trim();
    if (trimmedToken) {
      u.searchParams.set('token', trimmedToken);
    }
    return u.toString();
  } catch {
    return null;
  }
}

export async function checkProxyHealth(
  rawProxyUrl: string,
  token?: string,
  outerSignal?: AbortSignal,
): Promise<ProxyHealthResult> {
  const effectiveProxyUrl = rawProxyUrl.trim() || DEFAULT_LOCAL_PROXY_URL;
  const infoUrl = deriveProxyInfoUrl(effectiveProxyUrl, token);
  if (!infoUrl) {
    return { status: 'unreachable', message: 'Invalid proxy URL' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4000);
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timeout);
      return { status: 'unreachable', message: 'Aborted' };
    }
    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }

  try {
    const res = await fetch(infoUrl, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { status: 'unreachable', message: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      enabled?: boolean;
      version?: string;
      mode?: string;
      allowedServers?: string[];
      requiresToken?: boolean;
      tokenValid?: boolean;
      activeConnections?: number;
      tunnelUrl?: string | null;
    };
    if (!data || data.enabled !== true) {
      return { status: 'unreachable', message: 'Unexpected proxy response' };
    }
    if (data.requiresToken && data.tokenValid === false) {
      return { status: 'token_mismatch', proxyUrl: effectiveProxyUrl };
    }
    return {
      status: 'ok',
      proxyUrl: effectiveProxyUrl,
      mode: data.mode || 'allowlist',
      allowedServers: Array.isArray(data.allowedServers) ? data.allowedServers : ['*'],
      activeConnections: typeof data.activeConnections === 'number' ? data.activeConnections : 0,
      requiresToken: Boolean(data.requiresToken),
      version: data.version,
      tunnelUrl: data.tunnelUrl ?? null,
    };
  } catch (err) {
    return {
      status: 'unreachable',
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timeout);
    if (outerSignal) {
      outerSignal.removeEventListener('abort', onOuterAbort);
    }
  }
}
