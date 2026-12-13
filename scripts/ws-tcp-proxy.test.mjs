// Run with: node --test scripts/ws-tcp-proxy.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildProxyOneLiner,
  checkProxyHealth,
  deriveProxyInfoUrl,
  generateProxyToken,
} from '../src/ui/proxyHelper.ts';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const PROXY_SCRIPT = path.join(ROOT_DIR, 'scripts', 'ws-tcp-proxy.mjs');
const PUBLIC_PROXY_SCRIPT = path.join(ROOT_DIR, 'public', 'ws-tcp-proxy.mjs');
const PKG_PROXY_BIN = path.join(ROOT_DIR, 'packages', 'monalauncher-proxy', 'bin', 'monalauncher-proxy.mjs');
const PROXY_SH = path.join(ROOT_DIR, 'public', 'proxy.sh');

function startProxyProcess(args, envExtra = {}) {
  const child = spawn(process.execPath, [PROXY_SCRIPT, ...args], {
    env: { ...process.env, ...envExtra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  const waitReady = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Proxy did not become ready.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    }, 10_000);
    const onData = (buf, isErr) => {
      const text = buf.toString('utf8');
      if (isErr) stderr += text;
      else stdout += text;

      if (stdout.includes('Press Ctrl+C to stop.')) {
        clearTimeout(timer);
        const localMatch = stdout.match(/Local URL:\s+(ws:\/\/[^\s]+)/);
        const publicMatch = stdout.match(/Public URL:\s+(wss:\/\/[^\s]+)/);
        const tokenMatch = stdout.match(/Token:\s+([^\s(]+)/);
        const openMatch = stdout.match(/Open in browser[^\n]*\n\s+(https?:\/\/[^\s]+)/);
        resolve({
          localWsUrl: localMatch?.[1] ?? null,
          publicWsUrl: publicMatch?.[1] ?? null,
          token: tokenMatch?.[1] === '(none)' ? '' : (tokenMatch?.[1] ?? ''),
          launchUrl: openMatch?.[1] ?? null,
          getOutput: () => ({ stdout, stderr }),
        });
      }
    };
    child.stdout.on('data', (b) => onData(b, false));
    child.stderr.on('data', (b) => onData(b, true));
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Proxy exited early (code=${code}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
    });
  });

  const stop = async () => {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 2000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  };

  return { child, waitReady, stop };
}

function startTcpEchoServer() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer((sock) => {
      sock.on('data', (chunk) => sock.write(chunk));
    });
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        port: addr.port,
        close: () => new Promise((r) => srv.close(() => r())),
      });
    });
  });
}

function wsRoundTrip(wsUrl, payload, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers });
    ws.binaryType = 'arraybuffer';
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('WebSocket roundtrip timeout'));
    }, 5000);
    ws.addEventListener('open', () => {
      ws.send(payload);
    });
    ws.addEventListener('message', (ev) => {
      clearTimeout(timer);
      const out = new Uint8Array(ev.data);
      ws.close();
      resolve(out);
    });
    ws.addEventListener('error', (ev) => {
      clearTimeout(timer);
      reject(new Error(`WebSocket error: ${ev.message || 'failed'}`));
    });
  });
}

test('synced proxy files match scripts/ws-tcp-proxy.mjs byte-for-byte', () => {
  const canonical = readFileSync(PROXY_SCRIPT, 'utf8');
  assert.equal(readFileSync(PUBLIC_PROXY_SCRIPT, 'utf8'), canonical);
  assert.equal(readFileSync(PKG_PROXY_BIN, 'utf8'), canonical);
  const ver = execFileSync(process.execPath, [PKG_PROXY_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.match(ver, /^\d+\.\d+\.\d+$/);
});

test('default mode allows any server, enforces Origin + PNA CORS, and echoes binary WS<->TCP', async () => {
  const echo = await startTcpEchoServer();
  const proc = startProxyProcess(['--port', '0']);
  try {
    const ready = await proc.waitReady;
    assert.ok(ready.localWsUrl, 'expected localWsUrl');
    assert.equal(ready.token, '');
    assert.ok(ready.launchUrl?.includes('proxy=ws%3A%2F%2F127.0.0.1'));

    const httpBase = ready.localWsUrl.replace(/^ws:/, 'http:').replace(/\/mc-tcp$/, '');

    // Allowed origin + Private Network Access preflight
    const preflight = await fetch(`${httpBase}/mc-tcp/info`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://monalauncher-web.lolipop-now.app',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get('access-control-allow-origin'),
      'https://monalauncher-web.lolipop-now.app',
    );
    assert.equal(preflight.headers.get('access-control-allow-private-network'), 'true');

    // Disallowed evil origin is blocked
    const evilInfo = await fetch(`${httpBase}/mc-tcp/info`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilInfo.status, 403);

    // Health check helper works against live proxy
    const health = await checkProxyHealth(ready.localWsUrl);
    assert.equal(health.status, 'ok');
    assert.equal(health.mode, 'allowlist');
    assert.deepEqual(health.allowedServers, ['*']);

    // Binary WebSocket round-trip to TCP echo server
    const sent = new Uint8Array([0x10, 0x00, 0xfe, 0x42, 0x99]);
    const wsUrl = `${ready.localWsUrl}?host=127.0.0.1&port=${echo.port}`;
    const received = await wsRoundTrip(wsUrl, sent, {
      Origin: 'https://monalauncher-web.lolipop-now.app',
    });
    assert.deepEqual(received, sent);

    // Metadata IP is blocked on /http-proxy
    const ssrfRes = await fetch(
      `${httpBase}/http-proxy?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`,
    );
    assert.equal(ssrfRes.status, 403);
  } finally {
    await proc.stop();
    await echo.close();
  }
});

test('--token auto enforces auth on info, http-proxy, and WS upgrade', async () => {
  const echo = await startTcpEchoServer();
  const proc = startProxyProcess(['--port', '0', '--token', 'auto']);
  try {
    const ready = await proc.waitReady;
    assert.match(ready.token, /^ml_[A-Za-z0-9_-]+$/);
    assert.ok(ready.launchUrl?.includes(`token=${ready.token}`));

    const badHealth = await checkProxyHealth(ready.localWsUrl, 'wrong_token');
    assert.equal(badHealth.status, 'token_mismatch');

    const okHealth = await checkProxyHealth(ready.localWsUrl, ready.token);
    assert.equal(okHealth.status, 'ok');
    assert.equal(okHealth.requiresToken, true);

    const payload = new Uint8Array([1, 2, 3, 4]);
    const received = await wsRoundTrip(
      `${ready.localWsUrl}?host=127.0.0.1&port=${echo.port}&token=${ready.token}`,
      payload,
    );
    assert.deepEqual(received, payload);
  } finally {
    await proc.stop();
    await echo.close();
  }
});

test('--tunnel auto-generates token, parses trycloudflare URL, and shuts down cleanly', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'mona-fake-cf-'));
  const fakeCf = path.join(tmpDir, 'cloudflared');
  writeFileSync(
    fakeCf,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo "cloudflared version 2026.1.0"
  exit 0
fi
echo "INF +--------------------------------------------------------------------------------------------+" >&2
echo "INF |  https://demo-tunnel-test.trycloudflare.com                                                |" >&2
echo "INF +--------------------------------------------------------------------------------------------+" >&2
echo "INF Registered tunnel connection connIndex=0" >&2
while true; do sleep 1; done
`,
    'utf8',
  );
  chmodSync(fakeCf, 0o755);

  const proc = startProxyProcess(['--port', '0', '--tunnel'], { CLOUDFLARED_PATH: fakeCf });
  try {
    const ready = await proc.waitReady;
    assert.equal(ready.publicWsUrl, 'wss://demo-tunnel-test.trycloudflare.com/mc-tcp');
    assert.match(ready.token, /^ml_[A-Za-z0-9_-]+$/);
    assert.ok(
      ready.launchUrl?.includes(encodeURIComponent('wss://demo-tunnel-test.trycloudflare.com/mc-tcp')),
    );
    assert.ok(ready.launchUrl?.includes(`token=${ready.token}`));

    const health = await checkProxyHealth(ready.localWsUrl, ready.token);
    assert.equal(health.status, 'ok');
    assert.equal(health.tunnelUrl, 'wss://demo-tunnel-test.trycloudflare.com/mc-tcp');

    // In --tunnel mode, private/loopback /http-proxy targets are blocked by default
    const httpBase = ready.localWsUrl.replace(/^ws:/, 'http:').replace(/\/mc-tcp$/, '');
    const privRes = await fetch(
      `${httpBase}/http-proxy?url=${encodeURIComponent('http://127.0.0.1:80/')}&token=${ready.token}`,
    );
    assert.equal(privRes.status, 403);
  } finally {
    await proc.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('public/proxy.sh downloads ws-tcp-proxy.mjs and starts proxy via piped sh', async () => {
  const proxySource = readFileSync(PUBLIC_PROXY_SCRIPT);
  const staticServer = http.createServer((req, res) => {
    if (req.url === '/ws-tcp-proxy.mjs') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(proxySource);
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  await new Promise((r) => staticServer.listen(0, '127.0.0.1', r));
  const staticPort = staticServer.address().port;
  const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'mona-sh-cache-'));

  const child = spawn('sh', ['-s', '--', '--port', '0', '--token', 'sh_pipe_token'], {
    env: {
      ...process.env,
      MONA_PROXY_BASE_URL: `http://127.0.0.1:${staticPort}`,
      XDG_CACHE_HOME: cacheDir,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end(readFileSync(PROXY_SH));

  let stdout = '';
  let stderr = '';
  try {
    const localWsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`proxy.sh timed out.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      }, 10_000);
      child.stdout.on('data', (b) => {
        stdout += b.toString('utf8');
        if (stdout.includes('Press Ctrl+C to stop.')) {
          clearTimeout(timer);
          const m = stdout.match(/Local URL:\s+(ws:\/\/[^\s]+)/);
          resolve(m?.[1] ?? null);
        }
      });
      child.stderr.on('data', (b) => {
        stderr += b.toString('utf8');
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`proxy.sh exited early (code=${code}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
      });
    });

    assert.ok(localWsUrl);
    const health = await checkProxyHealth(localWsUrl, 'sh_pipe_token');
    assert.equal(health.status, 'ok');
    assert.equal(health.requiresToken, true);
  } finally {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
    await new Promise((r) => staticServer.close(r));
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('proxyHelper builds accurate one-liners across platforms, modes, and custom origins', () => {
  const prod = 'https://monalauncher-web.lolipop-now.app';

  assert.equal(
    buildProxyOneLiner({ platform: 'unix', mode: 'local', origin: prod, token: '' }),
    `curl -fsSL ${prod}/proxy.sh | sh`,
  );
  assert.equal(
    buildProxyOneLiner({ platform: 'unix', mode: 'local', origin: prod, token: 'ml_abc' }),
    `curl -fsSL ${prod}/proxy.sh | sh -s -- --token ml_abc`,
  );
  assert.equal(
    buildProxyOneLiner({ platform: 'unix', mode: 'tunnel', origin: prod, token: 'ml_abc' }),
    `curl -fsSL ${prod}/proxy.sh | sh -s -- --tunnel --token ml_abc`,
  );
  assert.equal(
    buildProxyOneLiner({ platform: 'windows', mode: 'local', origin: prod, token: '' }),
    `irm ${prod}/proxy.ps1 | iex`,
  );
  assert.equal(
    buildProxyOneLiner({ platform: 'windows', mode: 'tunnel', origin: prod, token: 'ml_abc' }),
    `& ([scriptblock]::Create((irm ${prod}/proxy.ps1))) --tunnel --token ml_abc`,
  );
  assert.equal(
    buildProxyOneLiner({ platform: 'npx', mode: 'tunnel', origin: prod, token: '' }),
    'npx -y monalauncher-proxy --tunnel',
  );
  assert.equal(
    buildProxyOneLiner({
      platform: 'unix',
      mode: 'local',
      origin: 'http://localhost:5173',
      token: "a'b c",
      port: 25577,
    }),
    `curl -fsSL http://localhost:5173/proxy.sh | MONA_PROXY_BASE_URL=http://localhost:5173 sh -s -- --port 25577 --token 'a'\\''b c'`,
  );

  assert.equal(
    deriveProxyInfoUrl('ws://127.0.0.1:25566/mc-tcp', 'ml_123'),
    'http://127.0.0.1:25566/mc-tcp/info?token=ml_123',
  );
  assert.equal(
    deriveProxyInfoUrl('wss://demo.trycloudflare.com/mc-tcp'),
    'https://demo.trycloudflare.com/mc-tcp/info',
  );
  assert.match(generateProxyToken(), /^ml_[A-Za-z0-9_-]{24}$/);
});
