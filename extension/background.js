const extApi = typeof browser !== 'undefined' ? browser : chrome;

const EXT_VERSION = '1.0.0';
const SESSION_RULE_ID = 9001;

const ALLOWED_FETCH_ORIGINS = new Set([
  'https://login.microsoftonline.com',
  'https://user.auth.xboxlive.com',
  'https://xsts.auth.xboxlive.com',
  'https://api.minecraftservices.com',
  'https://sessionserver.mojang.com',
  'https://api.mojang.com',
  'https://discovery.minecraftservices.com',
]);

const ALLOWED_AUTH_DOMAINS = [
  'login.microsoftonline.com',
  'user.auth.xboxlive.com',
  'xsts.auth.xboxlive.com',
  'api.minecraftservices.com',
  'sessionserver.mojang.com',
  'api.mojang.com',
  'discovery.minecraftservices.com',
];

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

const ALLOWED_REQ_HEADERS = new Set([
  'content-type',
  'authorization',
  'accept',
  'accept-language',
  'if-none-match',
  'if-modified-since',
  'x-xbl-contract-version',
]);

const ALLOWED_SENDER_HOSTS = new Set([
  'monalauncher-web.lolipop-now.app',
  'localhost',
  '127.0.0.1',
]);

let sessionRuleEnsured = false;

function getRuntimeInitiatorDomain() {
  try {
    return new URL(extApi.runtime.getURL('/')).hostname || extApi.runtime.id;
  } catch {
    return extApi.runtime.id;
  }
}

async function ensureOriginStripRule() {
  if (sessionRuleEnsured) return;
  const dnr = extApi.declarativeNetRequest;
  if (!dnr || typeof dnr.updateSessionRules !== 'function') {
    return;
  }

  const initiatorDomain = getRuntimeInitiatorDomain();
  if (!initiatorDomain) return;

  try {
    await dnr.updateSessionRules({
      removeRuleIds: [SESSION_RULE_ID],
      addRules: [
        {
          id: SESSION_RULE_ID,
          priority: 2,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'origin', operation: 'remove' },
              { header: 'referer', operation: 'remove' },
            ],
          },
          condition: {
            initiatorDomains: [initiatorDomain],
            requestDomains: ALLOWED_AUTH_DOMAINS,
            resourceTypes: ['xmlhttprequest', 'other'],
          },
        },
      ],
    });
    sessionRuleEnsured = true;
  } catch {
    // Retry on future calls if DNR is temporarily unavailable
  }
}

function isAllowedSender(sender) {
  const candidates = [sender?.url, sender?.origin];
  for (const raw of candidates) {
    if (!raw || typeof raw !== 'string') continue;
    try {
      const parsed = new URL(raw);
      if (!ALLOWED_SENDER_HOSTS.has(parsed.hostname)) continue;
      if (parsed.hostname === 'monalauncher-web.lolipop-now.app') {
        if (parsed.protocol === 'https:') return true;
      } else if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return true;
      }
    } catch {
      // Ignore malformed candidate
    }
  }
  return false;
}

function decodeBase64(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64(bytes) {
  if (!bytes || bytes.byteLength === 0) return '';
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function handlePing() {
  await ensureOriginStripRule();
  return {
    ok: true,
    version: EXT_VERSION,
    capabilities: ['dnr', 'fetch'],
  };
}

async function handleFetch(msg) {
  if (typeof msg.url !== 'string') {
    return { ok: false, error: 'Missing URL' };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(msg.url);
  } catch {
    return { ok: false, error: `Invalid URL: ${msg.url}` };
  }

  if (!ALLOWED_FETCH_ORIGINS.has(parsedUrl.origin)) {
    return { ok: false, error: `Blocked disallowed origin: ${parsedUrl.origin}` };
  }

  const method = typeof msg.method === 'string' ? msg.method.toUpperCase() : 'GET';
  if (!ALLOWED_METHODS.has(method)) {
    return { ok: false, error: `Disallowed HTTP method: ${method}` };
  }

  const headers = new Headers();
  if (msg.headers && typeof msg.headers === 'object') {
    for (const [key, value] of Object.entries(msg.headers)) {
      if (typeof value !== 'string') continue;
      if (ALLOWED_REQ_HEADERS.has(key.toLowerCase())) {
        headers.set(key, value);
      }
    }
  }

  let body;
  if (method !== 'GET' && method !== 'HEAD' && typeof msg.bodyBase64 === 'string' && msg.bodyBase64.length > 0) {
    try {
      body = decodeBase64(msg.bodyBase64);
    } catch {
      return { ok: false, error: 'Invalid base64 request body' };
    }
  }

  await ensureOriginStripRule();

  try {
    const res = await fetch(parsedUrl.toString(), {
      method,
      headers,
      body,
      redirect: 'follow',
      credentials: 'omit',
    });

    const responseHeaders = [];
    res.headers.forEach((value, name) => {
      responseHeaders.push([name, value]);
    });

    let bodyBase64 = '';
    if (method !== 'HEAD' && res.status !== 204 && res.status !== 304) {
      const ab = await res.arrayBuffer();
      if (ab.byteLength > 0) {
        bodyBase64 = encodeBase64(new Uint8Array(ab));
      }
    }

    return {
      ok: true,
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders,
      bodyBase64,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

extApi.runtime.onInstalled?.addListener(() => {
  sessionRuleEnsured = false;
  void ensureOriginStripRule();
});

extApi.runtime.onStartup?.addListener(() => {
  sessionRuleEnsured = false;
  void ensureOriginStripRule();
});

extApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') {
    return false;
  }
  if (!isAllowedSender(sender)) {
    sendResponse({ ok: false, error: 'Unauthorized extension sender origin' });
    return false;
  }

  if (msg.type === 'MONALAUNCHER_PING') {
    void handlePing().then(sendResponse, (err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    return true;
  }

  if (msg.type === 'MONALAUNCHER_FETCH') {
    void handleFetch(msg).then(sendResponse, (err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
    return true;
  }

  return false;
});
