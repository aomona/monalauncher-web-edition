#!/usr/bin/env node
/**
 * Zero-dependency RFC 6455 WebSocket-to-TCP proxy for MineWeb.
 * Run directly next to any Minecraft server with Node >= 18:
 *   node scripts/ws-tcp-proxy.mjs --target 127.0.0.1:25565 --port 25566
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { resolveSrv } from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const KEEPALIVE_INTERVAL_MS = 25_000;
const CONNECT_TIMEOUT_MS = 10_000;
const SRV_TIMEOUT_MS = 2_000;

function printHelp() {
  console.log(`MineWeb Standalone WS<->TCP Proxy (zero dependencies)

Usage:
  node scripts/ws-tcp-proxy.mjs [options]

Options:
  --target <host:port>   Fixed upstream Minecraft TCP target (default: 127.0.0.1:25565)
  --allow <list>         Allowlist mode (overrides --target), e.g. "127.0.0.1:25565,*.local:25565" or "*"
  --port <port>          Listening port (default: 25566, or PORT env)
  --host <bindHost>      Bind address (default: 127.0.0.1)
  --path <wsPath>        WebSocket path (default: /mc-tcp; fixed target also accepts /)
  --token <secret>       Require ?token=<secret> query param (or MINEWEB_PROXY_TOKEN env)
  --max-conns <n>        Max concurrent connections (default: 64)
  -h, --help             Show this help message

HTTPS/WSS Reverse Proxy Examples (for public HTTPS MineWeb):
  Cloudflare Tunnel:
    cloudflared tunnel --url http://127.0.0.1:25566 --no-autoupdate
  Caddy:
    mc-ws.example.com {
      reverse_proxy 127.0.0.1:25566
    }
`);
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
    if (colonIdx <= 0 || colonIdx === entry.length - 1) continue;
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

function isIpLiteral(host) {
  return net.isIP(host) !== 0;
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

function parseArgs(argv) {
  const opts = {
    target: '127.0.0.1:25565',
    allow: null,
    port: Number(process.env.PORT || 25566),
    host: '127.0.0.1',
    path: '/mc-tcp',
    token: process.env.MINEWEB_PROXY_TOKEN || '',
    maxConns: 64,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    const next = argv[i + 1];
    if (arg === '--target' && next !== undefined) {
      opts.target = next;
      i++;
    } else if (arg === '--allow' && next !== undefined) {
      opts.allow = next;
      i++;
    } else if (arg === '--port' && next !== undefined) {
      opts.port = Number(next);
      i++;
    } else if (arg === '--host' && next !== undefined) {
      opts.host = next;
      i++;
    } else if (arg === '--path' && next !== undefined) {
      opts.path = next.startsWith('/') ? next : `/${next}`;
      i++;
    } else if (arg === '--token' && next !== undefined) {
      opts.token = next;
      i++;
    } else if (arg === '--max-conns' && next !== undefined) {
      opts.maxConns = Number(next);
      i++;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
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

const config = parseArgs(process.argv.slice(2));
if (config.help) {
  printHelp();
  process.exit(0);
}

if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  throw new Error(`Invalid --port: ${config.port}`);
}
if (!Number.isInteger(config.maxConns) || config.maxConns < 1) {
  throw new Error(`Invalid --max-conns: ${config.maxConns}`);
}

const allowRules = config.allow !== null ? parseAllowedServers(config.allow) : null;
const fixedTarget = allowRules === null ? parseHostPort(config.target, 25565) : null;
if (allowRules === null && !fixedTarget) {
  throw new Error(`Invalid --target host:port: ${config.target}`);
}
if (allowRules !== null && allowRules.length === 0) {
  throw new Error(`No valid rules parsed from --allow: ${config.allow}`);
}

const allowedListLabels = fixedTarget
  ? [`${fixedTarget.host}:${fixedTarget.port}`]
  : allowRules.map((r) => (r.host === '*' && r.port === '*' ? '*' : `${r.host}:${r.port}`));

let activeConnections = 0;

const server = http.createServer((req, res) => {
  const parsedReqUrl = (() => {
    try {
      return new URL(req.url || '/', 'http://localhost');
    } catch {
      return null;
    }
  })();
  const pathname = parsedReqUrl ? parsedReqUrl.pathname : (req.url || '/').split('?')[0];
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Length, Content-Type, ETag, Last-Modified, Content-Disposition, X-MineWeb-Http-Proxy',
  );
  res.setHeader('Cache-Control', 'no-store');

  if ((req.method || 'GET').toUpperCase() === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (pathname === '/healthz') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('ok\n');
    return;
  }

  if (pathname === '/mc-tcp/info' || pathname === `${config.path}/info`) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        enabled: true,
        httpProxy: true,
        path: config.path,
        mode: fixedTarget ? 'fixed-target' : 'allowlist',
        allowedServers: allowedListLabels,
        requiresToken: Boolean(config.token),
        activeConnections,
      }),
    );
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
        const upstream = await fetch(targetUrl.toString(), {
          method,
          headers: fwdHeaders,
          redirect: 'follow',
          signal: ac.signal,
        });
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
        const MAX_HTTP_PROXY_BYTES = 265 * 1024 * 1024;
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
          res.statusCode = 502;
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
  res.end('MineWeb standalone WS-TCP proxy\n');
});

server.on('upgrade', (req, socket, head) => {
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

server.listen(config.port, config.host, () => {
  const modeDesc = fixedTarget
    ? `fixed target ${fixedTarget.host}:${fixedTarget.port}`
    : `allowlist ${allowedListLabels.join(', ')}`;
  console.log(
    `[MineWeb WS-TCP Proxy] Listening on ws://${config.host}:${config.port}${config.path} -> ${modeDesc}` +
      (config.token ? ' (token required)' : ''),
  );
});
