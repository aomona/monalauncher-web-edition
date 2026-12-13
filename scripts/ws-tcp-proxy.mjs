#!/usr/bin/env node
/**
 * Zero-dependency RFC 6455 WebSocket-to-TCP (+ HTTP resource-pack) proxy for MonaLauncher Web Edition.
 *
 * Quick start (Node >= 18):
 *   node scripts/ws-tcp-proxy.mjs                     # Local proxy for any server (ws://127.0.0.1:25566/mc-tcp)
 *   node scripts/ws-tcp-proxy.mjs --tunnel            # Public wss:// via Cloudflare Quick Tunnel + auto token
 *   node scripts/ws-tcp-proxy.mjs --target 127.0.0.1:25565
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup, resolveSrv } from 'node:dns/promises';
import { chmodSync, createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const PROXY_VERSION = '0.2.0';
const DEFAULT_APP_URL = 'https://monalauncher-web.lolipop-now.app';
const DEFAULT_ORIGINS =
  'https://monalauncher-web.lolipop-now.app,http://localhost:*,http://127.0.0.1:*,https://localhost:*,https://127.0.0.1:*';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const KEEPALIVE_INTERVAL_MS = 25_000;
const CONNECT_TIMEOUT_MS = 10_000;
const SRV_TIMEOUT_MS = 2_000;
const TUNNEL_STARTUP_TIMEOUT_MS = 30_000;
const MAX_HTTP_PROXY_BYTES = 265 * 1024 * 1024;
const MAX_HTTP_REDIRECTS = 5;

function printHelp() {
  console.log(`MonaLauncher Web WS<->TCP Proxy v${PROXY_VERSION} (zero dependencies)

Usage:
  monalauncher-proxy [target|allowlist] [options]

Quick Start:
  monalauncher-proxy                         Local proxy for any Minecraft server (127.0.0.1:25566)
  monalauncher-proxy --tunnel                Public wss:// via Cloudflare Quick Tunnel (+ auto token)
  monalauncher-proxy play.example.com:25565  Fixed-target proxy for a specific server

Options:
  --allow <list>         Allowlist mode (default: "*"), e.g. "hypixel.net:25565,*.hypixel.net:25565"
  --target <host:port>   Fixed upstream Minecraft TCP target (overrides default allowlist)
  --port <port>          Listening port (default: 25566, or MINEWEB_PROXY_PORT / PORT env)
  --host <bindHost>      Bind address (default: 127.0.0.1, or MINEWEB_PROXY_HOST env)
  --path <wsPath>        WebSocket path (default: /mc-tcp; fixed target also accepts /)
  --token <secret>       Require ?token=<secret> ("auto" generates a random token; auto-on for --tunnel)
  --no-token             Disable token authentication even with --tunnel or non-loopback --host
  --origin <list>        Allowed browser Origin patterns (default: MonaLauncher Web + localhost, or "*")
  --tunnel               Expose publicly as wss:// via Cloudflare Quick Tunnel (auto-downloads cloudflared)
  --allow-private-http   Allow /http-proxy to fetch loopback/private LAN addresses in --tunnel mode
  --app-url <url>        MonaLauncher Web URL for printed quick-open link (default: ${DEFAULT_APP_URL})
  --open                 Open the ready-to-use MonaLauncher Web link in your default browser
  --max-conns <n>        Max concurrent connections (default: 64)
  -v, --version          Show version
  -h, --help             Show this help message
`);
}

function isTruthyEnv(val) {
  if (!val) return false;
  const s = String(val).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
}

function generateToken() {
  return `ml_${randomBytes(18).toString('base64url')}`;
}

function isLoopbackHost(host) {
  const lower = String(host || '').trim().toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}

function isValidTargetHost(host) {
  if (!host || host.length > 253) return false;
  if (host.startsWith('-') || host.endsWith('-') || host.startsWith('.') || host.endsWith('.')) {
    return false;
  }
  if (host.includes('..')) return false;
  return /^[a-zA-Z0-9.-]+$/.test(host);
}

function parseHostPort(raw, defaultPort = 25565) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx === -1) {
    if (!isValidTargetHost(trimmed)) return null;
    return { host: trimmed, port: defaultPort };
  }
  const host = trimmed.slice(0, colonIdx).trim();
  const portRaw = trimmed.slice(colonIdx + 1).trim();
  if (!isValidTargetHost(host) || !/^\d+$/.test(portRaw)) return null;
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

function isValidAllowedHostPattern(hostPart) {
  if (hostPart === '*') return true;
  if (hostPart.startsWith('*.')) return isValidTargetHost(hostPart.slice(2));
  return isValidTargetHost(hostPart);
}

function parseAllowedServers(raw) {
  const rules = [];
  for (const part of String(raw || '').split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    if (entry === '*') {
      rules.push({ host: '*', port: '*' });
      continue;
    }
    const colonIdx = entry.lastIndexOf(':');
    if (colonIdx === -1) {
      const hostPart = entry.toLowerCase();
      if (!isValidAllowedHostPattern(hostPart)) continue;
      rules.push({ host: hostPart, port: 25565 });
      continue;
    }
    if (colonIdx === 0 || colonIdx === entry.length - 1) continue;
    const hostPart = entry.slice(0, colonIdx).trim().toLowerCase();
    const portPart = entry.slice(colonIdx + 1).trim();
    if (!isValidAllowedHostPattern(hostPart)) continue;
    if (portPart === '*') {
      rules.push({ host: hostPart, port: '*' });
      continue;
    }
    if (!/^\d+$/.test(portPart)) continue;
    const portNum = Number(portPart);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue;
    rules.push({ host: hostPart, port: portNum });
  }
  return rules;
}

function parseOriginRules(raw) {
  const rules = [];
  for (const part of String(raw || '').split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    if (entry === '*') {
      rules.push({ any: true });
      continue;
    }
    // Support trailing :* port wildcard such as http://localhost:*
    const wildcardPort = entry.endsWith(':*');
    const parseTarget = wildcardPort ? `${entry.slice(0, -2)}:80` : entry;
    try {
      const u = new URL(parseTarget);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      rules.push({
        any: false,
        protocol: u.protocol,
        hostname: u.hostname.toLowerCase(),
        port: wildcardPort ? '*' : u.port || (u.protocol === 'https:' ? '443' : '80'),
      });
    } catch {
      // Ignore malformed rule
    }
  }
  return rules;
}

function isOriginAllowed(originHeader, rules) {
  if (!originHeader || typeof originHeader !== 'string') {
    return true;
  }
  if (rules.some((r) => r.any)) {
    return true;
  }
  let parsed;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  const proto = parsed.protocol;
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || (proto === 'https:' ? '443' : '80');
  for (const r of rules) {
    if (r.protocol !== proto) continue;
    if (r.hostname !== host) continue;
    if (r.port !== '*' && r.port !== port) continue;
    return true;
  }
  return false;
}

function isIpLiteral(host) {
  return net.isIP(host) !== 0;
}

function isLinkLocalOrMetadataIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 169 && parts[1] === 254) return true; // link-local / cloud metadata
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) {
      return isLinkLocalOrMetadataIp(lower.slice(7));
    }
    if (/^fe[89ab][0-9a-f]:/.test(lower)) return true; // fe80::/10
    if (lower === 'fd00:ec2::254') return true; // AWS IPv6 IMDS
    return false;
  }
  return false;
}

function isPrivateOrLoopbackIp(ip) {
  if (isLinkLocalOrMetadataIp(ip)) return true;
  const version = net.isIP(ip);
  if (version === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrLoopbackIp(lower.slice(7));
    }
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    return false;
  }
  return false;
}

async function checkHttpProxyTargetSafety(urlObj, blockPrivate) {
  const hostname = urlObj.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    hostname === 'metadata.google.internal' ||
    hostname === 'metadata.goog' ||
    hostname === 'instance-data'
  ) {
    return 'Blocked metadata host';
  }
  if (blockPrivate && (hostname === 'localhost' || hostname.endsWith('.localhost'))) {
    return 'Blocked local/private HTTP proxy host';
  }
  if (isIpLiteral(hostname)) {
    if (isLinkLocalOrMetadataIp(hostname)) return 'Blocked link-local/metadata IP';
    if (blockPrivate && isPrivateOrLoopbackIp(hostname)) {
      return 'Blocked private/loopback IP in public proxy mode';
    }
    return null;
  }
  let addresses;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    return null; // Let fetch report DNS failure naturally
  }
  for (const entry of addresses) {
    if (isLinkLocalOrMetadataIp(entry.address)) {
      return 'Blocked link-local/metadata IP';
    }
    if (blockPrivate && isPrivateOrLoopbackIp(entry.address)) {
      return 'Blocked private/loopback IP in public proxy mode';
    }
  }
  return null;
}

async function resolveMinecraftSrv(host, port) {
  if (port !== 25565 || isIpLiteral(host) || host.toLowerCase() === 'localhost') {
    return null;
  }

  let timer;
  try {
    const records = await Promise.race([
      resolveSrv(`_minecraft._tcp.${host}`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SRV timeout')), SRV_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (!Array.isArray(records) || records.length === 0) {
      return null;
    }

    const candidates = records
      .map((rec) => ({
        priority: rec.priority,
        weight: rec.weight,
        port: rec.port,
        host: String(rec.name || '').replace(/\.+$/, ''),
      }))
      .filter(
        (rec) =>
          Number.isInteger(rec.port) &&
          rec.port >= 1 &&
          rec.port <= 65535 &&
          isValidTargetHost(rec.host),
      );
    if (candidates.length === 0) {
      return null;
    }

    candidates.sort((a, b) =>
      a.priority !== b.priority ? a.priority - b.priority : b.weight - a.weight,
    );
    return { host: candidates[0].host, port: candidates[0].port };
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isTargetAllowed(host, port, rules) {
  if (!isValidTargetHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  const normalizedHost = host.toLowerCase();
  for (const rule of rules) {
    let hostMatch = false;
    if (rule.host === '*') {
      hostMatch = true;
    } else if (rule.host.startsWith('*.')) {
      const suffix = rule.host.slice(1);
      hostMatch = normalizedHost.endsWith(suffix) && normalizedHost.length > suffix.length;
    } else {
      hostMatch = rule.host === normalizedHost;
    }
    const portMatch = rule.port === '*' || rule.port === port;
    if (hostMatch && portMatch) return true;
  }
  return false;
}

function normalizeAppUrl(raw) {
  const trimmed = String(raw || DEFAULT_APP_URL).trim();
  return trimmed.replace(/\/+$/, '') || DEFAULT_APP_URL;
}

function parseArgs(argv) {
  const opts = {
    target: process.env.MINEWEB_PROXY_TARGET || null,
    allow: process.env.MINEWEB_PROXY_ALLOW || null,
    port: Number(process.env.MINEWEB_PROXY_PORT || process.env.PORT || 25566),
    host: process.env.MINEWEB_PROXY_HOST || '127.0.0.1',
    path: process.env.MINEWEB_PROXY_PATH || '/mc-tcp',
    token: process.env.MINEWEB_PROXY_TOKEN || '',
    noToken: isTruthyEnv(process.env.MINEWEB_PROXY_NO_TOKEN),
    origin: process.env.MINEWEB_PROXY_ORIGIN || DEFAULT_ORIGINS,
    tunnel: isTruthyEnv(process.env.MINEWEB_PROXY_TUNNEL),
    allowPrivateHttp: isTruthyEnv(process.env.MINEWEB_PROXY_ALLOW_PRIVATE_HTTP),
    appUrl: normalizeAppUrl(process.env.MINEWEB_APP_URL || DEFAULT_APP_URL),
    open: false,
    maxConns: 64,
    help: false,
    version: false,
  };

  let positionalUsed = false;
  for (let i = 0; i < argv.length; i++) {
    const rawArg = argv[i];
    if (rawArg === '-h' || rawArg === '--help') {
      opts.help = true;
      return opts;
    }
    if (rawArg === '-v' || rawArg === '--version') {
      opts.version = true;
      return opts;
    }
    if (rawArg === '--tunnel') {
      opts.tunnel = true;
      continue;
    }
    if (rawArg === '--no-token') {
      opts.noToken = true;
      continue;
    }
    if (rawArg === '--allow-private-http') {
      opts.allowPrivateHttp = true;
      continue;
    }
    if (rawArg === '--open') {
      opts.open = true;
      continue;
    }

    let flag = rawArg;
    let value;
    const eqIdx = rawArg.startsWith('--') ? rawArg.indexOf('=') : -1;
    if (eqIdx !== -1) {
      flag = rawArg.slice(0, eqIdx);
      value = rawArg.slice(eqIdx + 1);
    }

    const consumeValue = () => {
      if (value !== undefined) return value;
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error(`Missing value for argument: ${flag}`);
      }
      i++;
      return next;
    };

    if (flag === '--target') {
      opts.target = consumeValue();
      opts.allow = null;
    } else if (flag === '--allow') {
      opts.allow = consumeValue();
      opts.target = null;
    } else if (flag === '--port') {
      opts.port = Number(consumeValue());
    } else if (flag === '--host') {
      opts.host = consumeValue();
    } else if (flag === '--path') {
      const p = consumeValue();
      opts.path = p.startsWith('/') ? p : `/${p}`;
    } else if (flag === '--token') {
      opts.token = consumeValue();
      opts.noToken = false;
    } else if (flag === '--origin') {
      opts.origin = consumeValue();
    } else if (flag === '--app-url') {
      opts.appUrl = normalizeAppUrl(consumeValue());
    } else if (flag === '--max-conns') {
      opts.maxConns = Number(consumeValue());
    } else if (!rawArg.startsWith('-') && !positionalUsed) {
      positionalUsed = true;
      if (rawArg.includes('*') || rawArg.includes(',')) {
        opts.allow = rawArg;
        opts.target = null;
      } else {
        opts.target = rawArg;
        opts.allow = null;
      }
    } else {
      throw new Error(`Unknown or unexpected argument: ${rawArg}`);
    }
  }

  if (!opts.path.startsWith('/')) {
    opts.path = `/${opts.path}`;
  }

  return opts;
}

function tokensEqual(provided, expected) {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function writeHttpReject(socket, statusCode, reason, message) {
  if (!socket.destroyed) {
    const body = `${message}\n`;
    socket.end(
      `HTTP/1.1 ${statusCode} ${reason}\r\n` +
        'Content-Type: text/plain; charset=utf-8\r\n' +
        `Content-Length: ${Buffer.byteLength(body)}\r\n` +
        'Connection: close\r\n\r\n' +
        body,
    );
  }
}

function buildWsFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return len > 0 ? Buffer.concat([header, payload]) : header;
}

function buildCloseFrame(code) {
  if (code === undefined) return Buffer.from([0x88, 0x00]);
  const payload = Buffer.allocUnsafe(2);
  payload.writeUInt16BE(code, 0);
  return buildWsFrame(0x8, payload);
}

function getCacheBinDir() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'monalauncher-proxy', 'bin');
  }
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'monalauncher-proxy', 'bin');
}

function getCloudflaredReleaseInfo() {
  const { platform, arch } = process;
  if (platform === 'darwin') {
    if (arch === 'arm64') return { asset: 'cloudflared-darwin-arm64.tgz', isTgz: true, binName: 'cloudflared' };
    if (arch === 'x64') return { asset: 'cloudflared-darwin-amd64.tgz', isTgz: true, binName: 'cloudflared' };
  } else if (platform === 'linux') {
    if (arch === 'x64') return { asset: 'cloudflared-linux-amd64', isTgz: false, binName: 'cloudflared' };
    if (arch === 'arm64') return { asset: 'cloudflared-linux-arm64', isTgz: false, binName: 'cloudflared' };
  } else if (platform === 'win32') {
    if (arch === 'ia32') return { asset: 'cloudflared-windows-386.exe', isTgz: false, binName: 'cloudflared.exe' };
    return { asset: 'cloudflared-windows-amd64.exe', isTgz: false, binName: 'cloudflared.exe' };
  }
  return null;
}

function isExecutableAvailable(cmd) {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

async function resolveCloudflaredBinary() {
  if (process.env.CLOUDFLARED_PATH) {
    const custom = process.env.CLOUDFLARED_PATH.trim();
    if (existsSync(custom)) return custom;
    throw new Error(`CLOUDFLARED_PATH does not exist: ${custom}`);
  }

  const defaultCmd = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  if (isExecutableAvailable(defaultCmd)) {
    return defaultCmd;
  }

  const release = getCloudflaredReleaseInfo();
  if (!release) {
    throw new Error(
      `Unsupported platform for automatic cloudflared download (${process.platform}/${process.arch}). ` +
        'Please install cloudflared manually: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
    );
  }

  const binDir = getCacheBinDir();
  const cachedBin = path.join(binDir, release.binName);
  if (existsSync(cachedBin) && isExecutableAvailable(cachedBin)) {
    return cachedBin;
  }

  mkdirSync(binDir, { recursive: true });
  const downloadUrl = `https://github.com/cloudflare/cloudflared/releases/latest/download/${release.asset}`;
  console.log(`[MonaLauncher Proxy] cloudflared not found; downloading ${release.asset}...`);

  const tmpPath = path.join(binDir, `${release.asset}.tmp.${process.pid}`);
  try {
    const res = await fetch(downloadUrl, { redirect: 'follow' });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status} downloading ${downloadUrl}`);
    }
    await pipeline(Readable.fromWeb(res.body), createWriteStream(tmpPath));

    if (release.isTgz) {
      const extractDir = path.join(binDir, `extract-${process.pid}`);
      mkdirSync(extractDir, { recursive: true });
      try {
        execFileSync('tar', ['-xzf', tmpPath, '-C', extractDir], { stdio: 'pipe' });
        const extractedBin = path.join(extractDir, release.binName);
        if (!existsSync(extractedBin)) {
          throw new Error(`Expected ${release.binName} inside ${release.asset}`);
        }
        chmodSync(extractedBin, 0o755);
        renameSync(extractedBin, cachedBin);
      } finally {
        rmSync(extractDir, { recursive: true, force: true });
      }
      rmSync(tmpPath, { force: true });
    } else {
      if (process.platform !== 'win32') {
        chmodSync(tmpPath, 0o755);
      }
      renameSync(tmpPath, cachedBin);
    }

    console.log(`[MonaLauncher Proxy] Downloaded cloudflared -> ${cachedBin}`);
    return cachedBin;
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw new Error(
      `Failed to download cloudflared automatically: ${err instanceof Error ? err.message : String(err)}\n` +
        'Install cloudflared manually (macOS: brew install cloudflared, Windows: winget install Cloudflare.cloudflared) and re-run.',
    );
  }
}

function startCloudflareTunnel(cloudflaredBin, localHttpUrl) {
  return new Promise((resolve, reject) => {
    const child = spawn(cloudflaredBin, ['tunnel', '--url', localHttpUrl, '--no-autoupdate'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let settled = false;
    let foundUrl = null;
    let settleDelayTimer = null;
    const recentLogs = [];

    const finishSuccess = () => {
      if (settled || !foundUrl) return;
      settled = true;
      clearTimeout(startupTimer);
      if (settleDelayTimer) clearTimeout(settleDelayTimer);
      resolve({ child, httpsUrl: foundUrl });
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(startupTimer);
      if (settleDelayTimer) clearTimeout(settleDelayTimer);
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      reject(err);
    };

    const startupTimer = setTimeout(() => {
      const tail = recentLogs.slice(-6).join('\n');
      fail(new Error(`Timed out waiting for Cloudflare Quick Tunnel URL.${tail ? `\n${tail}` : ''}`));
    }, TUNNEL_STARTUP_TIMEOUT_MS);
    startupTimer.unref?.();

    const handleChunk = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        recentLogs.push(trimmed);
        if (recentLogs.length > 20) recentLogs.shift();

        if (!foundUrl) {
          const match = trimmed.match(/https:\/\/([a-zA-Z0-9-]+\.trycloudflare\.com)/);
          if (match) {
            foundUrl = `https://${match[1]}`;
            // Give cloudflared a short moment for edge connection registration
            settleDelayTimer = setTimeout(finishSuccess, 4_000);
            settleDelayTimer.unref?.();
          }
        }
        if (foundUrl && /Registered tunnel connection/i.test(trimmed)) {
          finishSuccess();
        }
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    child.once('error', (err) => {
      fail(new Error(`Failed to launch cloudflared: ${err.message}`));
    });

    child.once('exit', (code, signal) => {
      if (!settled) {
        const tail = recentLogs.slice(-6).join('\n');
        fail(
          new Error(
            `cloudflared exited before tunnel was ready (code=${code ?? 'null'}, signal=${signal ?? 'none'}).` +
              (tail ? `\n${tail}` : ''),
          ),
        );
      }
    });
  });
}

function openBrowserUrl(url) {
  try {
    let child;
    if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.unref();
  } catch {
    // Non-fatal
  }
}

function buildLauncherOpenUrl(appUrl, proxyWsUrl, token) {
  const u = new URL(appUrl);
  u.searchParams.set('proxy', proxyWsUrl);
  if (token) {
    u.searchParams.set('token', token);
  }
  return u.toString();
}

function printReadyBanner({ modeDesc, localWsUrl, publicWsUrl, token, tokenGenerated, originDesc, launchUrl }) {
  const lines = [
    '',
    '========================================================================',
    `  MonaLauncher Web WS<->TCP Proxy v${PROXY_VERSION} is ready!`,
    '========================================================================',
    `  Mode:        ${modeDesc}`,
    `  Local URL:   ${localWsUrl}`,
  ];
  if (publicWsUrl) {
    lines.push(`  Public URL:  ${publicWsUrl}`);
  }
  if (token) {
    lines.push(`  Token:       ${token}${tokenGenerated ? '  (auto-generated)' : ''}`);
  } else {
    lines.push('  Token:       (none)');
  }
  lines.push(`  Origins:     ${originDesc}`);
  lines.push('');
  lines.push('  Open in browser (auto-configures custom proxy):');
  lines.push(`    ${launchUrl}`);
  lines.push('');
  lines.push('  Press Ctrl+C to stop.');
  lines.push('========================================================================');
  lines.push('');
  console.log(lines.join('\n'));
}

const config = parseArgs(process.argv.slice(2));
if (config.help) {
  printHelp();
  process.exit(0);
}
if (config.version) {
  console.log(PROXY_VERSION);
  process.exit(0);
}

if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
  throw new Error(`Invalid --port: ${config.port}`);
}
if (!Number.isInteger(config.maxConns) || config.maxConns < 1) {
  throw new Error(`Invalid --max-conns: ${config.maxConns}`);
}

const originRules = parseOriginRules(config.origin);
if (!process.env.MINEWEB_PROXY_ORIGIN && config.origin === DEFAULT_ORIGINS) {
  try {
    const appOrigin = new URL(config.appUrl).origin;
    if (!isOriginAllowed(appOrigin, originRules)) {
      originRules.push(...parseOriginRules(appOrigin));
    }
  } catch {
    // Ignore malformed appUrl
  }
}
if (originRules.length === 0) {
  throw new Error(`No valid rules parsed from --origin: ${config.origin}`);
}
const allowAnyOrigin = originRules.some((r) => r.any);

let tokenGenerated = false;
if (config.noToken) {
  config.token = '';
} else if (config.token === 'auto') {
  config.token = generateToken();
  tokenGenerated = true;
} else if (!config.token && (config.tunnel || !isLoopbackHost(config.host))) {
  config.token = generateToken();
  tokenGenerated = true;
}

// Default to allowlist "*" unless --target is explicitly provided
const useFixedTarget = config.target !== null && config.allow === null;
const allowRules = useFixedTarget ? null : parseAllowedServers(config.allow !== null ? config.allow : '*');
const fixedTarget = useFixedTarget ? parseHostPort(config.target, 25565) : null;
if (useFixedTarget && !fixedTarget) {
  throw new Error(`Invalid --target host:port: ${config.target}`);
}
if (!useFixedTarget && (!allowRules || allowRules.length === 0)) {
  throw new Error(`No valid rules parsed from --allow: ${config.allow}`);
}

const allowedListLabels = fixedTarget
  ? [`${fixedTarget.host}:${fixedTarget.port}`]
  : allowRules.map((r) => (r.host === '*' && r.port === '*' ? '*' : `${r.host}:${r.port}`));

const blockPrivateHttpProxy = (config.tunnel || !isLoopbackHost(config.host)) && !config.allowPrivateHttp;

let activeConnections = 0;
let activeTunnelWsUrl = null;
let tunnelChild = null;

function applyCorsHeaders(req, res) {
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (reqOrigin) {
    if (!isOriginAllowed(reqOrigin, originRules)) {
      return false;
    }
    res.setHeader('Access-Control-Allow-Origin', allowAnyOrigin ? '*' : reqOrigin);
    if (!allowAnyOrigin) {
      res.setHeader('Vary', 'Origin');
    }
  } else if (allowAnyOrigin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Type, ETag, Last-Modified, Content-Disposition, X-MineWeb-Http-Proxy',
  );
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  res.setHeader('Cache-Control', 'no-store');
  return true;
}

async function fetchWithSafeRedirects(initialUrl, method, fwdHeaders, signal, blockPrivate) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_HTTP_REDIRECTS; hop++) {
    const blockedReason = await checkHttpProxyTargetSafety(currentUrl, blockPrivate);
    if (blockedReason) {
      const err = new Error(blockedReason);
      err.statusCode = 403;
      throw err;
    }
    const upstream = await fetch(currentUrl.toString(), {
      method,
      headers: fwdHeaders,
      redirect: 'manual',
      signal,
    });
    if (
      upstream.status >= 300 &&
      upstream.status < 400 &&
      upstream.headers.has('location') &&
      hop < MAX_HTTP_REDIRECTS
    ) {
      const nextUrl = new URL(upstream.headers.get('location'), currentUrl);
      if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') {
        const err = new Error('Redirect target must use http/https');
        err.statusCode = 400;
        throw err;
      }
      upstream.body?.cancel?.().catch(() => {});
      currentUrl = nextUrl;
      continue;
    }
    return upstream;
  }
  const err = new Error('Too many redirects');
  err.statusCode = 502;
  throw err;
}

const server = http.createServer((req, res) => {
  const parsedReqUrl = (() => {
    try {
      return new URL(req.url || '/', 'http://localhost');
    } catch {
      return null;
    }
  })();
  const pathname = parsedReqUrl ? parsedReqUrl.pathname : (req.url || '/').split('?')[0];

  if (pathname === '/healthz') {
    applyCorsHeaders(req, res);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('ok\n');
    return;
  }

  if (!applyCorsHeaders(req, res)) {
    res.statusCode = 403;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Origin not allowed\n');
    return;
  }

  if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (pathname === '/mc-tcp/info' || pathname === `${config.path}/info`) {
    const providedToken = parsedReqUrl?.searchParams.get('token') || '';
    const tokenValid = !config.token || tokensEqual(providedToken, config.token);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const payload = tokenValid
      ? {
          enabled: true,
          version: PROXY_VERSION,
          httpProxy: true,
          path: config.path,
          mode: fixedTarget ? 'fixed-target' : 'allowlist',
          allowedServers: allowedListLabels,
          requiresToken: Boolean(config.token),
          tokenValid: true,
          tunnelUrl: activeTunnelWsUrl,
          activeConnections,
        }
      : {
          enabled: true,
          version: PROXY_VERSION,
          httpProxy: true,
          path: config.path,
          requiresToken: true,
          tokenValid: false,
        };
    res.end(JSON.stringify(payload));
    return;
  }

  if (pathname === '/http-proxy') {
    res.setHeader('X-MineWeb-Http-Proxy', '1');
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.end('Method Not Allowed\n');
      return;
    }
    if (config.token) {
      const providedToken = parsedReqUrl?.searchParams.get('token') || '';
      if (!tokensEqual(providedToken, config.token)) {
        res.statusCode = 403;
        res.end('Invalid or missing proxy token\n');
        return;
      }
    }
    const targetRaw = (parsedReqUrl?.searchParams.get('url') || '').trim();
    let targetUrl;
    try {
      targetUrl = new URL(targetRaw);
    } catch {
      res.statusCode = 400;
      res.end('Invalid target URL\n');
      return;
    }
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      res.statusCode = 400;
      res.end('Only http/https URLs are allowed\n');
      return;
    }

    const fwdHeaders = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v !== 'string') continue;
      const lower = k.toLowerCase();
      if (lower === 'x-mineweb-user-agent') {
        fwdHeaders.set('user-agent', v);
      } else if (
        lower.startsWith('x-minecraft-') ||
        lower === 'accept' ||
        lower === 'if-none-match' ||
        lower === 'if-modified-since'
      ) {
        fwdHeaders.set(lower, v);
      }
    }
    if (!fwdHeaders.has('user-agent')) {
      fwdHeaders.set('user-agent', 'Minecraft Java/26.4');
    }

    const ac = new AbortController();
    const timeout = setTimeout(() => ac.abort(), 60_000);
    req.once('close', () => ac.abort());

    void (async () => {
      try {
        const upstream = await fetchWithSafeRedirects(
          targetUrl,
          method,
          fwdHeaders,
          ac.signal,
          blockPrivateHttpProxy,
        );
        clearTimeout(timeout);

        res.statusCode = upstream.status;
        for (const h of ['content-type', 'content-length', 'etag', 'last-modified', 'content-disposition']) {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        }

        if (method === 'HEAD' || !upstream.body) {
          res.end();
          return;
        }

        const reader = upstream.body.getReader();
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          total += value.byteLength;
          if (total > MAX_HTTP_PROXY_BYTES) {
            reader.cancel().catch(() => {});
            res.destroy(new Error('Upstream response exceeded 265 MiB limit'));
            return;
          }
          if (!res.write(value)) {
            await new Promise((resolve) => res.once('drain', resolve));
          }
        }
        res.end();
      } catch (err) {
        clearTimeout(timeout);
        if (!res.headersSent) {
          res.statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 502;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end(`HTTP proxy error: ${err instanceof Error ? err.message : String(err)}\n`);
        } else {
          res.destroy();
        }
      }
    })();
    return;
  }

  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end('MonaLauncher Web standalone WS-TCP proxy\n');
});

server.on('upgrade', (req, socket, head) => {
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  if (reqOrigin && !isOriginAllowed(reqOrigin, originRules)) {
    writeHttpReject(socket, 403, 'Forbidden', 'Origin not allowed');
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    writeHttpReject(socket, 400, 'Bad Request', 'Malformed upgrade URL');
    return;
  }

  const pathMatches =
    parsedUrl.pathname === config.path || (fixedTarget !== null && parsedUrl.pathname === '/');
  if (!pathMatches) {
    writeHttpReject(socket, 404, 'Not Found', `Unknown WebSocket path ${parsedUrl.pathname}`);
    return;
  }

  const upgradeHeader = req.headers.upgrade?.toLowerCase();
  const wsKeyHeader = req.headers['sec-websocket-key'];
  const wsKey = typeof wsKeyHeader === 'string' ? wsKeyHeader.trim() : '';
  if (upgradeHeader !== 'websocket' || !wsKey) {
    writeHttpReject(socket, 400, 'Bad Request', 'Invalid WebSocket upgrade headers');
    return;
  }

  if (config.token) {
    const providedToken = parsedUrl.searchParams.get('token') || '';
    if (!tokensEqual(providedToken, config.token)) {
      writeHttpReject(socket, 403, 'Forbidden', 'Invalid or missing proxy token');
      return;
    }
  }

  let targetHost;
  let targetPort;
  if (fixedTarget) {
    targetHost = fixedTarget.host;
    targetPort = fixedTarget.port;
  } else {
    targetHost = (parsedUrl.searchParams.get('host') || '').trim();
    const portRaw = (parsedUrl.searchParams.get('port') || '').trim();
    targetPort = /^\d+$/.test(portRaw) ? Number(portRaw) : NaN;
    if (!isValidTargetHost(targetHost) || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      writeHttpReject(socket, 400, 'Bad Request', 'Invalid target host or port');
      return;
    }
    if (!isTargetAllowed(targetHost, targetPort, allowRules)) {
      writeHttpReject(socket, 403, 'Forbidden', `Target ${targetHost}:${targetPort} not in allowlist`);
      return;
    }
  }

  if (activeConnections >= config.maxConns) {
    writeHttpReject(socket, 503, 'Service Unavailable', 'Max connections reached');
    return;
  }

  activeConnections++;
  let cleanedUp = false;
  let upstreamConnected = false;
  let clientAborted = false;
  let closeFrameSent = false;
  let keepaliveTimer = null;
  let tcp = null;

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    activeConnections = Math.max(0, activeConnections - 1);
    if (keepaliveTimer !== null) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (tcp && !tcp.destroyed) tcp.destroy();
    if (!socket.destroyed) socket.destroy();
  };

  const sendCloseAndCleanup = (code) => {
    if (!closeFrameSent && upstreamConnected && !socket.destroyed) {
      closeFrameSent = true;
      try {
        socket.end(buildCloseFrame(code));
      } catch {
        // ignore
      }
    }
    cleanup();
  };

  const connectTimer = setTimeout(() => {
    if (!upstreamConnected && !cleanedUp) {
      if (!socket.destroyed) {
        writeHttpReject(socket, 502, 'Bad Gateway', 'Upstream TCP connection timed out');
      }
      cleanup();
    }
  }, CONNECT_TIMEOUT_MS);

  const onPreConnectClientEnd = () => {
    clientAborted = true;
    clearTimeout(connectTimer);
    cleanup();
  };

  socket.once('close', onPreConnectClientEnd);
  socket.once('error', onPreConnectClientEnd);

  void (async () => {
    let connectHost = targetHost;
    let connectPort = targetPort;
    const srv = await resolveMinecraftSrv(targetHost, targetPort);
    if (srv) {
      if (fixedTarget !== null || isTargetAllowed(srv.host, srv.port, allowRules)) {
        connectHost = srv.host;
        connectPort = srv.port;
      }
    }

    if (cleanedUp || clientAborted || socket.destroyed) {
      clearTimeout(connectTimer);
      cleanup();
      return;
    }

    tcp = net.createConnection({ host: connectHost, port: connectPort });

    tcp.once('error', (err) => {
      clearTimeout(connectTimer);
      if (!upstreamConnected) {
        writeHttpReject(socket, 502, 'Bad Gateway', `Upstream TCP connect failed: ${err.message}`);
      }
      cleanup();
    });

    tcp.once('connect', () => {
      clearTimeout(connectTimer);
      socket.removeListener('close', onPreConnectClientEnd);
      socket.removeListener('error', onPreConnectClientEnd);

      if (cleanedUp || clientAborted || socket.destroyed) {
        cleanup();
        return;
      }

      upstreamConnected = true;
      tcp.setNoDelay(true);
      if (typeof socket.setNoDelay === 'function') {
        socket.setNoDelay(true);
      }

      const accept = createHash('sha1').update(wsKey + WS_MAGIC_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );

      let rxBuf = Buffer.alloc(0);
      let inFragmentedBinary = false;

      const writeTcpPayload = (payload) => {
        if (payload.length === 0 || tcp.destroyed) return;
        const ok = tcp.write(payload);
        if (!ok) {
          socket.pause();
          tcp.once('drain', () => {
            if (!cleanedUp && !socket.destroyed) {
              socket.resume();
            }
          });
        }
      };

      const processIncomingWsBytes = (chunk) => {
        if (cleanedUp) return;
        if (chunk.length > 0) {
          rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
        }

        let offset = 0;
        while (rxBuf.length - offset >= 2) {
          const b0 = rxBuf[offset];
          const b1 = rxBuf[offset + 1];
          const fin = (b0 & 0x80) !== 0;
          const rsv = b0 & 0x70;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;

          if (rsv !== 0 || !masked) {
            sendCloseAndCleanup(1002);
            return;
          }

          let headerLen = 2;
          let payloadLen = b1 & 0x7f;

          if (payloadLen === 126) {
            if (rxBuf.length - offset < 4) break;
            payloadLen = rxBuf.readUInt16BE(offset + 2);
            headerLen = 4;
          } else if (payloadLen === 127) {
            if (rxBuf.length - offset < 10) break;
            const hi = rxBuf.readUInt32BE(offset + 2);
            const lo = rxBuf.readUInt32BE(offset + 6);
            if (hi !== 0 || lo > MAX_FRAME_BYTES) {
              sendCloseAndCleanup(1009);
              return;
            }
            payloadLen = lo;
            headerLen = 10;
          }

          if (payloadLen > MAX_FRAME_BYTES) {
            sendCloseAndCleanup(1009);
            return;
          }

          const frameTotalLen = headerLen + 4 + payloadLen;
          if (rxBuf.length - offset < frameTotalLen) break;

          const maskOffset = offset + headerLen;
          const payloadOffset = maskOffset + 4;
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = rxBuf[payloadOffset + i] ^ rxBuf[maskOffset + (i & 3)];
          }
          offset += frameTotalLen;

          if (opcode >= 0x8) {
            if (!fin || payloadLen > 125) {
              sendCloseAndCleanup(1002);
              return;
            }
            if (opcode === 0x8) {
              if (!closeFrameSent && !socket.destroyed) {
                closeFrameSent = true;
                try {
                  socket.end(buildCloseFrame(1000));
                } catch {
                  // ignore
                }
              }
              if (!tcp.destroyed) tcp.end();
              cleanup();
              return;
            }
            if (opcode === 0x9) {
              if (!socket.destroyed) socket.write(buildWsFrame(0x0a, unmasked));
              continue;
            }
            if (opcode === 0x0a) continue;
            sendCloseAndCleanup(1002);
            return;
          }

          if (opcode === 0x2) {
            if (inFragmentedBinary) {
              sendCloseAndCleanup(1002);
              return;
            }
            writeTcpPayload(unmasked);
            inFragmentedBinary = !fin;
          } else if (opcode === 0x0) {
            if (!inFragmentedBinary) {
              sendCloseAndCleanup(1002);
              return;
            }
            writeTcpPayload(unmasked);
            inFragmentedBinary = !fin;
          } else {
            sendCloseAndCleanup(opcode === 0x1 ? 1003 : 1002);
            return;
          }
        }

        if (offset > 0) {
          rxBuf = offset >= rxBuf.length ? Buffer.alloc(0) : Buffer.from(rxBuf.subarray(offset));
        }
      };

      tcp.on('data', (dataChunk) => {
        if (cleanedUp || socket.destroyed) return;
        const frame = buildWsFrame(0x2, dataChunk);
        const ok = socket.write(frame);
        if (!ok) {
          tcp.pause();
          socket.once('drain', () => {
            if (!cleanedUp && !tcp.destroyed) tcp.resume();
          });
        }
      });

      tcp.once('end', () => sendCloseAndCleanup(1000));
      tcp.once('close', cleanup);
      socket.on('data', processIncomingWsBytes);
      socket.once('end', () => {
        if (!tcp.destroyed) tcp.end();
        cleanup();
      });
      socket.once('close', cleanup);
      socket.once('error', cleanup);

      keepaliveTimer = setInterval(() => {
        if (!cleanedUp && upstreamConnected && !socket.destroyed) {
          socket.write(Buffer.from([0x89, 0x00]));
        }
      }, KEEPALIVE_INTERVAL_MS);
      keepaliveTimer.unref?.();

      if (head.length > 0) {
        processIncomingWsBytes(head);
      }
    });
  })();
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (tunnelChild && !tunnelChild.killed) {
    try {
      tunnelChild.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  server.close(() => process.exit(code));
  setTimeout(() => process.exit(code), 1500).unref?.();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('exit', () => {
  if (tunnelChild && !tunnelChild.killed) {
    try {
      tunnelChild.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(
      `[MonaLauncher Proxy] Port ${config.port} is already in use on ${config.host}. ` +
        `Try another port with --port ${config.port + 1}.`,
    );
  } else {
    console.error(`[MonaLauncher Proxy] Server error: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(1);
});

function formatHostForUrl(host) {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

server.listen(config.port, config.host, () => {
  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : config.port;
  const displayHost = config.host === '0.0.0.0' || config.host === '::' ? '127.0.0.1' : config.host;
  const urlHost = formatHostForUrl(displayHost);
  const localWsUrl = `ws://${urlHost}:${boundPort}${config.path}`;
  const modeDesc = fixedTarget
    ? `Fixed target (${fixedTarget.host}:${fixedTarget.port})`
    : `Allowlist (${allowedListLabels.join(', ')})`;
  const originDesc = allowAnyOrigin ? '* (any browser origin)' : config.origin;

  if (!config.tunnel) {
    const launchUrl = buildLauncherOpenUrl(config.appUrl, localWsUrl, config.token);
    printReadyBanner({
      modeDesc,
      localWsUrl,
      publicWsUrl: null,
      token: config.token,
      tokenGenerated,
      originDesc,
      launchUrl,
    });
    if (config.open) {
      openBrowserUrl(launchUrl);
    }
    return;
  }

  console.log(`[MonaLauncher Proxy] Local listener ready on ${localWsUrl}`);
  console.log('[MonaLauncher Proxy] Starting Cloudflare Quick Tunnel (wss://)...');

  void (async () => {
    try {
      const cloudflaredBin = await resolveCloudflaredBinary();
      const { child, httpsUrl } = await startCloudflareTunnel(
        cloudflaredBin,
        `http://${urlHost}:${boundPort}`,
      );
      tunnelChild = child;
      activeTunnelWsUrl = `${httpsUrl.replace(/^https:/, 'wss:')}${config.path}`;

      child.once('exit', (code, signal) => {
        if (!shuttingDown) {
          console.error(
            `[MonaLauncher Proxy] Cloudflare Tunnel exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'none'}).`,
          );
          shutdown(1);
        }
      });

      const launchUrl = buildLauncherOpenUrl(config.appUrl, activeTunnelWsUrl, config.token);
      printReadyBanner({
        modeDesc,
        localWsUrl,
        publicWsUrl: activeTunnelWsUrl,
        token: config.token,
        tokenGenerated,
        originDesc,
        launchUrl,
      });
      if (config.open) {
        openBrowserUrl(launchUrl);
      }
    } catch (err) {
      console.error(
        `[MonaLauncher Proxy] Tunnel setup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      shutdown(1);
    }
  })();
});
