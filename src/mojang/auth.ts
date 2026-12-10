import { extensionFetch } from '../extension/bridge';
import { getDateLocale, L } from '../i18n';

export const DEFAULT_MS_CLIENT_ID = 'f8d68570-e721-4aba-9c3e-1052d41e431a';

const MS_PROFILE_STORAGE_KEY = 'monalauncher.auth.msProfile';
const LEGACY_MS_PROFILE_SESSION_KEY = 'mineweb.auth.msProfile';
const MS_CLIENT_ID_KEY = 'mineweb.auth.msClientId';
const OFFLINE_USERNAME_KEY = 'mineweb.auth.offlineUsername';
const NET_SETTINGS_KEY = 'mineweb.net.settings';
const NET_TOKEN_SESSION_KEY = 'mineweb.net.proxyToken';

export interface AuthProfile {
  mode: 'demo' | 'offline' | 'microsoft';
  username: string;
  uuid: string;
  accessToken: string;
  refreshToken?: string;
  xuid?: string;
  expiresAt?: number;
}

export interface NetworkSettings {
  proxyMode: 'direct' | 'custom';
  proxyUrl: string;
  proxyToken: string;
  serverAddress: string;
}

export interface DeviceCodeInfo {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
  message?: string;
}

export type AuthProgressCallback = (statusMessage: string) => void;

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = [
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];

function md5Bytes(input: Uint8Array): Uint8Array {
  const bitLen = input.length * 8;
  const paddedLen = (((input.length + 8) >>> 6) + 1) << 6;
  const msg = new Uint8Array(paddedLen);
  msg.set(input);
  msg[input.length] = 0x80;

  const dv = new DataView(msg.buffer);
  dv.setUint32(paddedLen - 8, bitLen >>> 0, true);
  dv.setUint32(paddedLen - 4, Math.floor(input.length / 0x20000000) >>> 0, true);

  let a0 = 0x67452301 | 0;
  let b0 = 0xefcdab89 | 0;
  let c0 = 0x98badcfe | 0;
  let d0 = 0x10325476 | 0;
  const m = new Uint32Array(16);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let j = 0; j < 16; j++) {
      m[j] = dv.getUint32(off + j * 4, true);
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f = 0;
      let g = 0;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) & 15;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) & 15;
      }

      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + MD5_K[i] + m[g]) | 0;
      const rot = MD5_S[i];
      b = (b + ((sum << rot) | (sum >>> (32 - rot)))) | 0;
      a = temp;
    }

    a0 = (a0 + a) | 0;
    b0 = (b0 + b) | 0;
    c0 = (c0 + c) | 0;
    d0 = (d0 + d) | 0;
  }

  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0 >>> 0, true);
  outDv.setUint32(4, b0 >>> 0, true);
  outDv.setUint32(8, c0 >>> 0, true);
  outDv.setUint32(12, d0 >>> 0, true);
  return out;
}

export function sanitizeOfflineUsername(raw: string): string {
  const clean = raw.replace(/[^A-Za-z0-9_]/g, '').slice(0, 16);
  return clean.length > 0 ? clean : 'Player';
}

export function computeOfflinePlayerUuid(username: string): string {
  const digest = md5Bytes(new TextEncoder().encode(`OfflinePlayer:${username}`));
  digest[6] = (digest[6] & 0x0f) | 0x30;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return formatDashedUuid(hex);
}

export function createOfflineProfile(username: string): AuthProfile {
  const cleanName = sanitizeOfflineUsername(username);
  return {
    mode: 'offline',
    username: cleanName,
    uuid: computeOfflinePlayerUuid(cleanName),
    accessToken: '0',
  };
}

export function getStoredOfflineUsername(): string {
  try {
    const raw = window.localStorage.getItem(OFFLINE_USERNAME_KEY);
    return raw ? sanitizeOfflineUsername(raw) : 'MonaPlayer';
  } catch {
    return 'MonaPlayer';
  }
}

export function setStoredOfflineUsername(username: string): void {
  try {
    const trimmed = username.trim();
    if (trimmed) {
      window.localStorage.setItem(OFFLINE_USERNAME_KEY, sanitizeOfflineUsername(trimmed));
    } else {
      window.localStorage.removeItem(OFFLINE_USERNAME_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
}

export function getStoredNetworkSettings(): NetworkSettings {
  let proxyMode: 'direct' | 'custom' = 'direct';
  let proxyUrl = '';
  let serverAddress = '';
  let proxyToken = '';

  try {
    const raw = window.localStorage.getItem(NET_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NetworkSettings>;
      if (parsed.proxyMode === 'custom') proxyMode = 'custom';
      if (typeof parsed.proxyUrl === 'string') proxyUrl = parsed.proxyUrl;
      if (typeof parsed.serverAddress === 'string') serverAddress = parsed.serverAddress;
    }
    proxyToken = window.sessionStorage.getItem(NET_TOKEN_SESSION_KEY) ?? '';
  } catch {
    // Ignore storage restriction
  }

  return { proxyMode, proxyUrl, proxyToken, serverAddress };
}

export function saveNetworkSettings(settings: NetworkSettings): void {
  try {
    window.localStorage.setItem(
      NET_SETTINGS_KEY,
      JSON.stringify({
        proxyMode: settings.proxyMode,
        proxyUrl: settings.proxyUrl,
        serverAddress: settings.serverAddress,
      }),
    );
    if (settings.proxyToken.trim()) {
      window.sessionStorage.setItem(NET_TOKEN_SESSION_KEY, settings.proxyToken.trim());
    } else {
      window.sessionStorage.removeItem(NET_TOKEN_SESSION_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
}

export function createDemoProfile(): AuthProfile {
  return {
    mode: 'demo',
    username: 'Player',
    uuid: '00000000-0000-0000-0000-000000000000',
    accessToken: '0',
  };
}

export function getStoredMsClientId(): string {
  try {
    const stored = window.localStorage.getItem(MS_CLIENT_ID_KEY)?.trim();
    return stored || DEFAULT_MS_CLIENT_ID;
  } catch {
    return DEFAULT_MS_CLIENT_ID;
  }
}

export function setStoredMsClientId(clientId: string): void {
  try {
    const trimmed = clientId.trim();
    if (trimmed) {
      window.localStorage.setItem(MS_CLIENT_ID_KEY, trimmed);
    } else {
      window.localStorage.removeItem(MS_CLIENT_ID_KEY);
    }
  } catch {
    // Ignore storage restriction
  }
}

function parseStoredProfile(raw: string | null): AuthProfile | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AuthProfile>;
    if (
      parsed.mode !== 'microsoft' ||
      !parsed.username ||
      !parsed.uuid ||
      !parsed.accessToken
    ) {
      return null;
    }
    const isExpired =
      typeof parsed.expiresAt === 'number' && Date.now() >= parsed.expiresAt - 60_000;
    if (isExpired && !parsed.refreshToken) {
      return null;
    }
    return parsed as AuthProfile;
  } catch {
    return null;
  }
}

export function getSavedMsProfile(): AuthProfile | null {
  try {
    const fromLocal = parseStoredProfile(window.localStorage.getItem(MS_PROFILE_STORAGE_KEY));
    if (fromLocal) {
      return fromLocal;
    }
    const fromLegacy = parseStoredProfile(
      window.sessionStorage.getItem(LEGACY_MS_PROFILE_SESSION_KEY),
    );
    if (fromLegacy) {
      saveMsProfile(fromLegacy);
      window.sessionStorage.removeItem(LEGACY_MS_PROFILE_SESSION_KEY);
      return fromLegacy;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveMsProfile(profile: AuthProfile): void {
  try {
    if (profile.mode === 'microsoft') {
      window.localStorage.setItem(MS_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage restriction
  }
}

export function clearSavedMsProfile(): void {
  try {
    window.localStorage.removeItem(MS_PROFILE_STORAGE_KEY);
    window.sessionStorage.removeItem(LEGACY_MS_PROFILE_SESSION_KEY);
  } catch {
    // Ignore storage restriction
  }
}

function formatDashedUuid(raw: string): string {
  const clean = raw.replace(/-/g, '').trim();
  if (clean.length !== 32) return raw;
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException(L('サインインがキャンセルされました', 'Sign-in aborted'), 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      window.clearTimeout(timer);
      reject(new DOMException(L('サインインがキャンセルされました', 'Sign-in aborted'), 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface ParsedJsonResult<T> {
  data: T | null;
  rawText: string;
  isHtml: boolean;
}

async function safeParseJson<T>(res: Response): Promise<ParsedJsonResult<T>> {
  const rawText = await res.text();
  const trimmed = rawText.trimStart();
  const isHtml =
    trimmed.startsWith('<!') || trimmed.toLowerCase().startsWith('<html');
  if (!trimmed) {
    return { data: null, rawText: '', isHtml: false };
  }
  try {
    return { data: JSON.parse(rawText) as T, rawText, isHtml };
  } catch {
    return { data: null, rawText, isHtml };
  }
}

interface MsDeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
  message?: string;
  error?: string;
  error_description?: string;
}

export async function requestMicrosoftDeviceCode(
  clientId = DEFAULT_MS_CLIENT_ID,
  signal?: AbortSignal,
): Promise<DeviceCodeInfo> {
  const effectiveClientId = clientId.trim() || DEFAULT_MS_CLIENT_ID;

  const body = new URLSearchParams({
    client_id: effectiveClientId,
    scope: 'XboxLive.signin offline_access',
  });

  const res = await extensionFetch(
    `https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode?mkt=${getDateLocale()}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
      signal,
    },
  );

  const { data } = await safeParseJson<MsDeviceCodeResponse>(res);
  if (!res.ok || !data?.device_code || !data.user_code || !data.verification_uri) {
    throw new Error(
      data?.error_description ||
        data?.error ||
        L(
          `Microsoft デバイスコード取得に失敗しました (HTTP ${res.status})`,
          `Failed to request Microsoft device code (HTTP ${res.status})`,
        ),
    );
  }

  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in ?? 900,
    interval: data.interval ?? 5,
    message: data.message,
  };
}

interface MsTokenResponse {
  access_token?: string;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

interface XboxAuthResponse {
  Token?: string;
  DisplayClaims?: {
    xui?: Array<{
      uhs?: string;
      xid?: string;
    }>;
  };
  XErr?: number;
  Message?: string;
}

interface McLoginResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  errorMessage?: string;
}

interface McProfileResponse {
  id?: string;
  name?: string;
  error?: string;
  errorMessage?: string;
}

function mapXstsError(xErr: number | undefined, fallback?: string): string {
  switch (xErr) {
    case 2148916233:
      return L(
        'この Microsoft アカウントには Xbox プロフィールがありません。先に Xbox アカウントを作成してください。',
        'This Microsoft account does not have an Xbox profile. Please create an Xbox profile first.',
      );
    case 2148916235:
      return L(
        'お住まいの地域では Xbox Live が利用できません。',
        'Xbox Live is not available in your region.',
      );
    case 2148916236:
    case 2148916237:
      return L(
        'Xbox アカウントで年齢確認が必要です。',
        'Adult verification is required on your Xbox account.',
      );
    case 2148916238:
      return L(
        '未成年アカウントのため、大人が Microsoft ファミリーグループへ追加する必要があります。',
        'This is a child account and must be added to a Microsoft Family group by an adult.',
      );
    default:
      return (
        fallback ||
        L(
          `XSTS 認証に失敗しました (XErr: ${String(xErr ?? 'unknown')})`,
          `XSTS authentication failed (XErr: ${String(xErr ?? 'unknown')})`,
        )
      );
  }
}

async function exchangeMicrosoftTokenForMinecraft(
  msAccessToken: string,
  msRefreshToken: string | undefined,
  onStatus?: AuthProgressCallback,
  signal?: AbortSignal,
): Promise<AuthProfile> {
  // Step 2: Xbox Live User Authentication
  onStatus?.(L('Xbox Live 認証を実行中...', 'Authenticating with Xbox Live...'));
  const xblRes = await extensionFetch('https://user.auth.xboxlive.com/user/authenticate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: `d=${msAccessToken}`,
      },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    }),
    signal,
  });

  const { data: xblData } = await safeParseJson<XboxAuthResponse>(xblRes);
  const xblToken = xblData?.Token;
  const uhs = xblData?.DisplayClaims?.xui?.[0]?.uhs;
  const xuid = xblData?.DisplayClaims?.xui?.[0]?.xid;
  if (!xblRes.ok || !xblToken || !uhs) {
    throw new Error(
      L(
        `Xbox Live 認証に失敗しました (HTTP ${xblRes.status})`,
        `Xbox Live authentication failed (HTTP ${xblRes.status})`,
      ),
    );
  }

  // Step 3: XSTS Token
  onStatus?.(L('XSTS トークンを取得中...', 'Fetching XSTS token...'));
  const xstsRes = await extensionFetch('https://xsts.auth.xboxlive.com/xsts/authorize', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      Properties: {
        SandboxId: 'RETAIL',
        UserTokens: [xblToken],
      },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    }),
    signal,
  });

  const { data: xstsData } = await safeParseJson<XboxAuthResponse>(xstsRes);
  if (!xstsRes.ok || !xstsData?.Token) {
    throw new Error(mapXstsError(xstsData?.XErr, xstsData?.Message));
  }
  const xstsUhs = xstsData.DisplayClaims?.xui?.[0]?.uhs ?? uhs;
  const xstsXuid = xstsData.DisplayClaims?.xui?.[0]?.xid ?? xuid;

  // Step 4: Minecraft Services Login
  onStatus?.(L('Minecraft Services にログイン中...', 'Signing in to Minecraft Services...'));
  const mcRes = await extensionFetch(
    'https://api.minecraftservices.com/authentication/login_with_xbox',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        identityToken: `XBL3.0 x=${xstsUhs};${xstsData.Token}`,
      }),
      signal,
    },
  );

  const mcParsed = await safeParseJson<McLoginResponse>(mcRes);
  if (mcParsed.isHtml && mcRes.status === 403) {
    throw new Error(
      L(
        'Minecraft Services への直接接続が一時的に拒否されました (HTTP 403)。MonaLauncher Web Helper 拡張機能が有効か確認して再試行してください。',
        'Direct connection to Minecraft Services was rejected (HTTP 403). Please ensure MonaLauncher Web Helper extension is enabled and try again.',
      ),
    );
  }
  if (!mcRes.ok || !mcParsed.data?.access_token) {
    throw new Error(
      mcParsed.data?.errorMessage ||
        mcParsed.data?.error ||
        L(
          `Minecraft ログインに失敗しました (HTTP ${mcRes.status})`,
          `Minecraft login failed (HTTP ${mcRes.status})`,
        ),
    );
  }

  // Step 5: Fetch Minecraft Profile (verifies Java Edition ownership)
  onStatus?.(
    L(
      'Minecraft プロフィールと所有権を確認中...',
      'Checking Minecraft profile and game ownership...',
    ),
  );
  const profileRes = await extensionFetch(
    'https://api.minecraftservices.com/minecraft/profile',
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${mcParsed.data.access_token}`,
        Accept: 'application/json',
      },
      signal,
    },
  );

  const profileParsed = await safeParseJson<McProfileResponse>(profileRes);
  if (profileParsed.isHtml && profileRes.status === 403) {
    throw new Error(
      L(
        'Minecraft プロフィール取得が一時的に拒否されました (HTTP 403)。MonaLauncher Web Helper 拡張機能が有効か確認して再試行してください。',
        'Fetching Minecraft profile was rejected (HTTP 403). Please ensure MonaLauncher Web Helper extension is enabled and try again.',
      ),
    );
  }
  if (profileRes.status === 404 || !profileParsed.data?.id || !profileParsed.data.name) {
    throw new Error(
      L(
        'この Microsoft アカウントには Minecraft: Java Edition の所有権が見つかりませんでした。Java Edition 所有アカウントを使用するか、「デモでプレイ」をご利用ください。',
        'No Minecraft: Java Edition license was found on this Microsoft account. Use an account that owns Java Edition, or choose "Play Demo".',
      ),
    );
  }
  if (!profileRes.ok) {
    throw new Error(
      profileParsed.data?.errorMessage ||
        profileParsed.data?.error ||
        L(
          `Minecraft プロフィール取得に失敗しました (HTTP ${profileRes.status})`,
          `Failed to fetch Minecraft profile (HTTP ${profileRes.status})`,
        ),
    );
  }

  const profile: AuthProfile = {
    mode: 'microsoft',
    username: profileParsed.data.name,
    uuid: formatDashedUuid(profileParsed.data.id),
    accessToken: mcParsed.data.access_token,
    refreshToken: msRefreshToken,
    xuid: xstsXuid,
    expiresAt: Date.now() + (mcParsed.data.expires_in ?? 86400) * 1000,
  };

  saveMsProfile(profile);
  onStatus?.(L(`サインイン完了: ${profile.username}`, `Signed in as ${profile.username}`));
  return profile;
}

export async function completeMicrosoftDeviceCodeAuth(
  deviceCode: DeviceCodeInfo,
  onStatus?: AuthProgressCallback,
  signal?: AbortSignal,
  clientId = DEFAULT_MS_CLIENT_ID,
): Promise<AuthProfile> {
  const effectiveClientId = clientId.trim() || DEFAULT_MS_CLIENT_ID;
  let pollIntervalSec = Math.max(2, deviceCode.interval || 5);
  const deadline = Date.now() + deviceCode.expiresIn * 1000;

  onStatus?.(
    L(
      `ブラウザで ${deviceCode.verificationUri} を開き、コード ${deviceCode.userCode} を入力してください...`,
      `Open ${deviceCode.verificationUri} in your browser and enter code ${deviceCode.userCode}...`,
    ),
  );

  let msAccessToken = '';
  let msRefreshToken: string | undefined;
  while (Date.now() < deadline) {
    await sleepAbortable(pollIntervalSec * 1000, signal);

    const tokenBody = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: effectiveClientId,
      device_code: deviceCode.deviceCode,
    });

    const tokenRes = await extensionFetch(
      'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: tokenBody.toString(),
        signal,
      },
    );

    const { data: tokenData } = await safeParseJson<MsTokenResponse>(tokenRes);
    if (tokenRes.ok && tokenData?.access_token) {
      msAccessToken = tokenData.access_token;
      msRefreshToken = tokenData.refresh_token;
      break;
    }

    if (tokenData?.error === 'authorization_pending') {
      continue;
    }
    if (tokenData?.error === 'slow_down') {
      pollIntervalSec += 5;
      continue;
    }
    if (tokenData?.error === 'expired_token' || tokenData?.error === 'bad_verification_code') {
      throw new Error(
        L(
          '認証コードの有効期限が切れました。もう一度お試しください。',
          'Verification code expired. Please try again.',
        ),
      );
    }
    if (tokenData?.error === 'access_denied' || tokenData?.error === 'authorization_declined') {
      throw new Error(
        L('Microsoft サインインがキャンセルされました。', 'Microsoft sign-in was canceled.'),
      );
    }

    throw new Error(
      tokenData?.error_description ||
        tokenData?.error ||
        L(
          `Microsoft トークン取得に失敗しました (HTTP ${tokenRes.status})`,
          `Failed to obtain Microsoft token (HTTP ${tokenRes.status})`,
        ),
    );
  }

  if (!msAccessToken) {
    throw new Error(L('Microsoft サインインがタイムアウトしました。', 'Microsoft sign-in timed out.'));
  }

  return await exchangeMicrosoftTokenForMinecraft(msAccessToken, msRefreshToken, onStatus, signal);
}

export async function refreshMicrosoftSession(
  profile: AuthProfile,
  onStatus?: AuthProgressCallback,
  signal?: AbortSignal,
  clientId = DEFAULT_MS_CLIENT_ID,
): Promise<AuthProfile> {
  if (profile.mode !== 'microsoft') {
    return profile;
  }
  if (!profile.refreshToken) {
    clearSavedMsProfile();
    throw new Error(
      L(
        'Microsoft セッションの有効期限が切れました。再度ログインしてください。',
        'Microsoft session expired. Please sign in again.',
      ),
    );
  }

  const effectiveClientId = clientId.trim() || DEFAULT_MS_CLIENT_ID;
  onStatus?.(L('Microsoft セッションを更新中...', 'Refreshing Microsoft session...'));
  const tokenBody = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: effectiveClientId,
    refresh_token: profile.refreshToken,
    scope: 'XboxLive.signin offline_access',
  });

  const tokenRes = await extensionFetch(
    'https://login.microsoftonline.com/consumers/oauth2/v2.0/token',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: tokenBody.toString(),
      signal,
    },
  );

  const { data: tokenData } = await safeParseJson<MsTokenResponse>(tokenRes);
  if (!tokenRes.ok || !tokenData?.access_token) {
    clearSavedMsProfile();
    throw new Error(
      L(
        'Microsoft セッションの有効期限が切れました。再度ログインしてください。',
        'Microsoft session expired. Please sign in again.',
      ),
    );
  }

  return await exchangeMicrosoftTokenForMinecraft(
    tokenData.access_token,
    tokenData.refresh_token || profile.refreshToken,
    onStatus,
    signal,
  );
}
