import {
  detectExtension,
  EXTENSION_CHROME_STORE_PUBLISHED,
  EXTENSION_CHROME_STORE_URL,
  EXTENSION_DOWNLOAD_URL,
  EXTENSION_FIREFOX_AMO_URL,
  EXTENSION_FIREFOX_DOWNLOAD_URL,
  getExtensionStatus,
  hasExtensionDomMarker,
  subscribeExtensionStatus,
  type ExtensionStatus,
} from '../extension/bridge';
import {
  getDateLocale,
  getLocale,
  isEnglish,
  L,
  onLocaleChange,
  parseLocale,
  setLocale,
  toggleLocale,
} from '../i18n';
import { formatBytes, getActiveCacheBackend, type CacheStats } from '../mojang/cache';
import type { DownloadProgress, DownloadStage } from '../mojang/downloader';
import {
  clearSavedMsProfile,
  completeMicrosoftDeviceCodeAuth,
  createDemoProfile,
  createOfflineProfile,
  DEFAULT_MS_CLIENT_ID,
  getSavedMsProfile,
  getStoredNetworkSettings,
  getStoredOfflineUsername,
  requestMicrosoftDeviceCode,
  sanitizeOfflineUsername,
  saveNetworkSettings,
  setStoredOfflineUsername,
  type AuthProfile,
  type DeviceCodeInfo,
  type NetworkSettings,
} from '../mojang/auth';
import {
  getOptimizationModDescription,
  OPTIMIZATION_MOD_SPECS,
  OPTIMIZATION_PACK_ESTIMATE_BYTES,
} from '../mods/modrinth';
import {
  getStoredLoader,
  parseModLoader,
  setStoredLoader,
  type ModLoaderType,
} from '../mods/store';
import {
  acceptEula,
  buildEulaNoticeHtml,
  getEulaAcceptance,
  isEulaAccepted,
  revokeEula,
  type EulaAcceptance,
} from './eula';
import {
  getStoredGraphicsBackend,
  isWebGpuSupported,
  parseGraphicsBackend,
  setStoredGraphicsBackend,
  type GraphicsBackendPreference,
} from './graphicsBackend';
import {
  getStoredRenderScale,
  parseRenderScale,
  setRenderScale,
} from './renderScale';
import {
  getStoredThemePreference,
  parseThemePreference,
  setStoredThemePreference,
  type ThemePreference,
} from './theme';
import {
  createOnboardingWidget,
  getSavedOnboardingStep,
  isOnboardingCompleted,
  markOnboardingCompleted,
  type OnboardingStep,
  type OnboardingWidgetController,
} from './onboarding';
import {
  getStoredExecutionMode,
  isGameWorkerSupported,
  parseExecutionMode,
  setStoredExecutionMode,
  type ExecutionModePreference,
} from './workerMode';

export type ResolutionPreset = '854x480' | '1280x720' | 'auto';
type SettingsTab = 'general' | 'performance' | 'multiplayer' | 'storage';

export interface LaunchRequest {
  loader: ModLoaderType;
  graphicsBackend: GraphicsBackendPreference;
  executionMode: ExecutionModePreference;
  resolution: ResolutionPreset;
  auth: AuthProfile;
  network: NetworkSettings;
}

export interface LauncherViewOptions {
  eulaRecord: EulaAcceptance | null;
  onClearCache: () => Promise<void>;
  onLaunch: (request: LaunchRequest) => void;
  onAbortDownload: () => void;
}

export interface LauncherController {
  setCacheStats: (stats: CacheStats) => void;
  setProgress: (progress: DownloadProgress) => void;
  setBusy: (busy: boolean) => void;
  setError: (message: string | null) => void;
  setEulaRecord: (record: EulaAcceptance | null) => void;
  setAuthProfile: (profile: AuthProfile | null) => void;
  resetProgress: () => void;
}

const RESOLUTION_STORAGE_KEY = 'monalauncher.resolution';

// Approximate binary totals verified against Mojang 26.4 manifest & Fabric/Modrinth packages
const VANILLA_FULL_ESTIMATE_BYTES = Math.round(573.5 * 1024 * 1024);
const FABRIC_LOADER_ESTIMATE_BYTES = Math.round(2.1 * 1024 * 1024);

function getProgressPills(): Array<{ id: string; label: string; stages: DownloadStage[] }> {
  return [
    { id: 'fetch', label: L('1. Mojang 取得', '1. Mojang Files'), stages: ['manifest', 'version', 'client'] },
    { id: 'mods', label: '2. Fabric / Modrinth', stages: ['libraries'] },
    { id: 'assets', label: L('3. アセット検証', '3. Verify Assets'), stages: ['asset-index', 'assets'] },
    { id: 'boot', label: L('4. 起動', '4. Launch'), stages: ['complete'] },
  ];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getStoredResolution(): ResolutionPreset {
  try {
    const raw = window.localStorage.getItem(RESOLUTION_STORAGE_KEY);
    if (raw === '1280x720' || raw === 'auto') return raw;
  } catch {
    // Ignore storage restriction
  }
  return '854x480';
}

function setStoredResolution(res: ResolutionPreset): void {
  try {
    window.localStorage.setItem(RESOLUTION_STORAGE_KEY, res);
  } catch {
    // Ignore storage restriction
  }
}

export function createLauncherView(
  root: HTMLElement,
  options: LauncherViewOptions,
): LauncherController {
  const queryParams = new URLSearchParams(window.location.search);
  const queryMode = queryParams.get('mode');
  const queryUsername = queryParams.get('username');
  const queryServer = queryParams.get('server');
  const queryProxy = queryParams.get('proxy');
  const queryToken = queryParams.get('token');
  const queryScale = queryParams.get('scale');
  const queryLoader = queryParams.get('loader');
  const queryGraphics = queryParams.get('graphics');
  const queryWorker = queryParams.get('worker');

  if (queryLoader !== null) {
    setStoredLoader(parseModLoader(queryLoader));
  }
  if (queryGraphics !== null) {
    setStoredGraphicsBackend(parseGraphicsBackend(queryGraphics));
  }
  if (queryWorker !== null) {
    setStoredExecutionMode(parseExecutionMode(queryWorker));
  }
  if (queryScale !== null) {
    setRenderScale(parseRenderScale(queryScale));
  }

  let loader: ModLoaderType = getStoredLoader();
  let graphicsBackend: GraphicsBackendPreference = getStoredGraphicsBackend();
  let executionMode: ExecutionModePreference = getStoredExecutionMode();
  let resolution: ResolutionPreset = getStoredResolution();
  let themePref: ThemePreference = getStoredThemePreference();
  let eulaRecord: EulaAcceptance | null = options.eulaRecord ?? getEulaAcceptance();

  let msProfile: AuthProfile | null = getSavedMsProfile();
  let offlineUsername = queryUsername
    ? sanitizeOfflineUsername(queryUsername)
    : getStoredOfflineUsername();

  const network: NetworkSettings = getStoredNetworkSettings();
  if (queryServer !== null) {
    network.serverAddress = queryServer.trim();
  }
  if (queryProxy !== null && queryProxy.trim().length > 0) {
    network.proxyMode = 'custom';
    network.proxyUrl = queryProxy.trim();
  }
  if (queryToken !== null) {
    network.proxyToken = queryToken;
  }

  let authMode: 'demo' | 'offline' | 'microsoft' = 'demo';
  let enteredPlayScreen = false;
  if (queryMode === 'offline') {
    authMode = 'offline';
    enteredPlayScreen = true;
  } else if (queryMode === 'demo') {
    authMode = 'demo';
    enteredPlayScreen = true;
  } else if (msProfile) {
    authMode = 'microsoft';
    enteredPlayScreen = true;
  } else if (queryServer !== null && queryServer.trim().length > 0) {
    authMode = 'offline';
    enteredPlayScreen = true;
  }

  let cacheStats: CacheStats = {
    fileCount: 0,
    totalBytes: 0,
    oldestSavedAt: null,
    newestSavedAt: null,
  };
  let activeDeviceCode: DeviceCodeInfo | null = null;
  let msAuthAbort: AbortController | null = null;
  let msAuthStatusText = '';
  let msAuthBusy = false;
  let msAuthError: string | null = null;
  let isBusy = false;
  let hasProgressActivity = false;
  let lastProgress: DownloadProgress | null = null;
  let launcherError: string | null = null;
  let activeSettingsTab: SettingsTab = 'general';
  let settingsOpen = false;
  let eulaModalOpen = false;
  let launchAfterEula = false;
  let extStatus: ExtensionStatus = getExtensionStatus();
  const savedOnboardingStep = getSavedOnboardingStep();
  let inlineOnboardingStep: OnboardingStep = savedOnboardingStep ?? 1;
  let guideModalStep: OnboardingStep = 1;
  let showInlineOnboarding =
    !enteredPlayScreen &&
    !isOnboardingCompleted() &&
    (!hasExtensionDomMarker() || savedOnboardingStep !== null);
  let guideModalOpen = false;
  let lastTriggerEl: HTMLElement | null = null;

  let inlineOnboarding: OnboardingWidgetController | null = null;
  let guideModalWidget: OnboardingWidgetController | null = null;
  let cleanupKeydown: (() => void) | null = null;

  // Dynamic hooks rebound on every mount()
  let syncAllUIImpl: () => void = () => {};
  let applyProgressImpl: (progress: DownloadProgress) => void = () => {};
  let resetProgressImpl: () => void = () => {};
  let setEntryStatusTextImpl: (status: string) => void = () => {};

  const buildCurrentAuthProfile = (): AuthProfile => {
    if (authMode === 'microsoft' && msProfile) {
      return msProfile;
    }
    if (authMode === 'offline') {
      return createOfflineProfile(offlineUsername);
    }
    return createDemoProfile();
  };

  const handleRecheckExtension = (btn: HTMLButtonElement): void => {
    btn.disabled = true;
    void detectExtension(800).then((res) => {
      if (!res.installed) {
        window.location.reload();
      } else {
        btn.disabled = false;
      }
    });
  };

  const startMicrosoftSignIn = (): void => {
    if (msAuthBusy || isBusy || !extStatus.installed) return;
    void (async () => {
      msAuthError = null;
      msAuthAbort?.abort();
      msAuthAbort = new AbortController();
      msAuthBusy = true;
      activeDeviceCode = null;
      msAuthStatusText = L(
        'Microsoft 認証コードを準備しています...',
        'Preparing Microsoft verification code...',
      );
      syncAllUIImpl();

      try {
        const dc = await requestMicrosoftDeviceCode(DEFAULT_MS_CLIENT_ID, msAuthAbort.signal);
        activeDeviceCode = dc;
        msAuthStatusText = L(
          `${dc.verificationUri} で確認コードを入力してください...`,
          `Enter the verification code at ${dc.verificationUri}...`,
        );
        syncAllUIImpl();

        const profile = await completeMicrosoftDeviceCodeAuth(
          dc,
          (status) => {
            msAuthStatusText = status;
            setEntryStatusTextImpl(status);
          },
          msAuthAbort.signal,
          DEFAULT_MS_CLIENT_ID,
        );

        msProfile = profile;
        authMode = 'microsoft';
        activeDeviceCode = null;
        enteredPlayScreen = true;
      } catch (err) {
        if (!(err instanceof DOMException && err.name === 'AbortError')) {
          msAuthError = err instanceof Error ? err.message : String(err);
        }
        activeDeviceCode = null;
      } finally {
        msAuthBusy = false;
        syncAllUIImpl();
      }
    })();
  };

  const enterDemoMode = (): void => {
    if (!extStatus.installed || extStatus.checking || msAuthBusy || isBusy) return;
    msAuthAbort?.abort();
    msAuthBusy = false;
    activeDeviceCode = null;
    msAuthError = null;
    authMode = 'demo';
    enteredPlayScreen = true;
    showInlineOnboarding = false;
    markOnboardingCompleted();
    syncAllUIImpl();
  };

  const mount = (): void => {
    if (inlineOnboarding) {
      inlineOnboardingStep = inlineOnboarding.getStep();
    }
    if (guideModalWidget) {
      guideModalStep = guideModalWidget.getStep();
    }
    cleanupKeydown?.();
    cleanupKeydown = null;

    const progressPills = getProgressPills();
    const hasChromeStore = EXTENSION_CHROME_STORE_PUBLISHED && Boolean(EXTENSION_CHROME_STORE_URL);
    const firefoxAmoUrl = isEnglish()
      ? EXTENSION_FIREFOX_AMO_URL.replace('/ja/', '/en-US/')
      : EXTENSION_FIREFOX_AMO_URL;
    const langToggleLabel = isEnglish() ? '日本語' : 'English';

    const renderChromeGateActionHtml = (idAttr: string): string =>
      hasChromeStore
        ? `<a
            ${idAttr}
            href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
            target="_blank"
            rel="noopener noreferrer"
            class="ml-btn ml-btn-primary ml-btn-sm"
          >
            ${L('Chrome Web Store で追加 (Chrome / Edge)', 'Add from Chrome Web Store (Chrome / Edge)')} &#8599;
          </a>`
        : `<a
            ${idAttr}
            href="${EXTENSION_DOWNLOAD_URL}"
            download="monalauncher-web-helper.zip"
            class="ml-btn ml-btn-primary ml-btn-sm"
          >
            ${L('拡張機能をダウンロード (Chrome / Edge)', 'Download Extension (Chrome / Edge)')}
          </a>`;

    root.innerHTML = `
      <div id="ml-entry-view" class="ml-entry-wrap">
        <div id="ml-onboarding-inline" class="ml-onboarding-shell is-hidden"></div>

        <div id="ml-entry-classic" class="ml-entry-panel">
          <header class="ml-entry-header">
            <div class="ml-brand-title-row" style="justify-content:space-between;">
              <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
              <button
                id="ml-entry-lang-btn"
                type="button"
                class="ml-btn ml-btn-subtle ml-btn-sm"
                title="Switch language / 言語を切り替え"
                aria-label="Switch language"
              >
                ${langToggleLabel}
              </button>
            </div>
            <p class="ml-muted">
              ${L(
                'Minecraft: Java Edition 26.4 をブラウザだけで直接ダウンロードしてプレイできます（HTTP リレー不使用）。',
                'Download and play Minecraft: Java Edition 26.4 directly in your browser (no HTTP relay).',
              )}
            </p>
          </header>

          <section id="ml-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
            <div class="ml-ext-gate-head">
              <h2 class="ml-ext-gate-title">${L('ブラウザ拡張機能（MonaLauncher Web Helper）が必要です', 'Browser Extension Required (MonaLauncher Web Helper)')}</h2>
              <span class="ml-badge ml-badge-warning">${L('必須', 'Required')}</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              ${L(
                '公式サーバー（Mojang / Microsoft / Fabric / Modrinth）へ直接接続するため、HTTP リレーの代わりに専用の拡張機能を使用します。',
                'Uses our helper extension to connect directly to official servers (Mojang / Microsoft / Fabric / Modrinth) without an HTTP relay.',
              )}
            </p>
            <div class="ml-ext-gate-actions">
              ${renderChromeGateActionHtml('id="ml-ext-download-btn"')}
              <a
                id="ml-ext-download-ff-btn"
                href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
                download="monalauncher-web-helper-firefox.zip"
                class="ml-btn ml-btn-secondary ml-btn-sm"
              >
                ${L('Firefox 版', 'Firefox ZIP')}
              </a>
              <button id="ml-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                ${L('導入済み・再確認', 'Installed · Recheck')}
              </button>
            </div>
            <div class="ml-ext-gate-subactions">
              <button id="ml-ext-gate-guide-btn" type="button" class="ml-link-btn ml-caption">
                ${L('詳しい導入手順・ガイドを開く', 'Open Setup Guide')}
              </button>
              ${
                hasChromeStore
                  ? `<a
                      href="${EXTENSION_DOWNLOAD_URL}"
                      download="monalauncher-web-helper.zip"
                      class="ml-link-btn ml-caption"
                    >
                      ${L('手動 ZIP (Chrome / Edge)', 'Manual ZIP (Chrome / Edge)')}
                    </a>`
                  : ''
              }
              <a
                href="${escapeHtml(firefoxAmoUrl)}"
                target="_blank"
                rel="noopener noreferrer"
                class="ml-link-btn ml-caption"
              >
                ${L('Firefox Add-ons ストアページ（公開待ち）', 'Firefox Add-ons Page (Pending)')} &#8599;
              </a>
            </div>
            ${
              hasChromeStore
                ? `<ol class="ml-ext-steps">
                    <li>${L(
                      '上のボタンから Chrome Web Store を開き、「<strong>Chrome に追加</strong>」（Edge も対応）をクリックします。',
                      'Open the Chrome Web Store above and click <strong>Add to Chrome</strong> (also works on Edge).',
                    )}</li>
                    <li>${L(
                      '追加後このページへ戻ると自動認識されます（切り替わらない場合は「導入済み・再確認」を押してください）。',
                      'Return to this tab for automatic detection (or click "Installed · Recheck").',
                    )}</li>
                  </ol>`
                : `<ol class="ml-ext-steps">
                    <li>${L('ZIP をダウンロードしてフォルダに展開します。', 'Download and extract the ZIP into a folder.')}</li>
                    <li>${L(
                      '<code>chrome://extensions</code>（Edge は <code>edge://extensions</code>）で「デベロッパー モード」を ON にします。',
                      'Open <code>chrome://extensions</code> (or <code>edge://extensions</code>) and enable Developer mode.',
                    )}</li>
                    <li>${L(
                      '「パッケージ化されていない拡張機能を読み込む」から展開フォルダを選択し、「導入済み・再確認」を押します。',
                      'Click "Load unpacked", select the extracted folder, then click "Installed · Recheck".',
                    )}</li>
                  </ol>`
            }
          </section>

          <div id="ml-entry-ext-row" class="ml-ext-status-row">
            <span id="ml-entry-ext-badge" class="ml-badge ml-mono">${L('拡張機能を確認中...', 'Checking extension...')}</span>
          </div>

          <div class="ml-entry-actions">
            <button id="ml-entry-ms-btn" type="button" class="ml-btn ml-btn-primary ml-btn-auth-hero">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
                <rect x="1" y="1" width="6.2" height="6.2" rx="0.6"></rect>
                <rect x="8.8" y="1" width="6.2" height="6.2" rx="0.6"></rect>
                <rect x="1" y="8.8" width="6.2" height="6.2" rx="0.6"></rect>
                <rect x="8.8" y="8.8" width="6.2" height="6.2" rx="0.6"></rect>
              </svg>
              <span id="ml-entry-ms-label">${L('Microsoftでログイン', 'Sign in with Microsoft')}</span>
            </button>

            <button id="ml-entry-demo-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${L('デモでプレイ', 'Play Demo')}
            </button>
          </div>

          <div id="ml-entry-device-box" class="ml-device-panel is-hidden">
            <ol class="ml-device-steps">
              <li>${L('下の「認証コードをコピー」で 8 桁のコードをコピーします。', 'Click "Copy Code" below to copy the 8-character code.')}</li>
              <li>${L('「認証ページを開く」から <code>microsoft.com/link</code> を開き、コードを入力してサインインします。', 'Click "Open Sign-in Page" to open <code>microsoft.com/link</code> and enter the code.')}</li>
              <li>${L('サインインが完了すると、この画面が自動でランチャーへ切り替わります。', 'Once signed in, this page will switch to the launcher automatically.')}</li>
            </ol>
            <div class="ml-device-code-row">
              <div>
                <div class="ml-caption">${L('確認コード', 'Verification Code')}</div>
                <div id="ml-entry-user-code" class="ml-device-code"></div>
              </div>
              <button id="ml-entry-copy-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                ${L('認証コードをコピー', 'Copy Code')}
              </button>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <a
                id="ml-entry-verify-link"
                href="https://www.microsoft.com/link"
                target="_blank"
                rel="noopener noreferrer"
                class="ml-btn ml-btn-primary ml-btn-sm"
              >
                ${L('認証ページを開く', 'Open Sign-in Page')} &#8599;
              </a>
              <button id="ml-entry-cancel-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                ${L('キャンセル', 'Cancel')}
              </button>
            </div>
            <output id="ml-entry-status" class="ml-muted"></output>
          </div>

          <div id="ml-entry-error" class="ml-notice ml-notice-error is-hidden"></div>

          <footer class="ml-entry-footer">
            <p class="ml-caption" style="margin:0;">
              ${L(
                '非公式ブラウザランチャーです（Mojang AB / Microsoft 非提携）。ゲームファイルは拡張機能経由で公式ホストから直接ブラウザ内へ保存されます。',
                'Unofficial browser launcher (not affiliated with Mojang AB or Microsoft). Game files are downloaded directly from official hosts into browser storage via the helper extension.',
              )}
            </p>
            <div style="display:flex;gap:14px;flex-wrap:wrap;">
              <button id="ml-entry-guide-btn" type="button" class="ml-link-btn ml-caption">${L('使い方ガイド', 'Guide')}</button>
              <button id="ml-entry-eula-btn" type="button" class="ml-link-btn ml-caption">${L('EULA の確認', 'View EULA')}</button>
              <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">${L('プライバシーポリシー', 'Privacy Policy')}</a>
            </div>
          </footer>
        </div>
      </div>

      <div id="ml-main-view" class="ml-main-shell is-hidden">
        <header class="ml-topbar">
          <div class="ml-brand-block">
            <div class="ml-brand-title-row">
              <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
              <span class="ml-badge ml-mono">26.4</span>
              <span id="ml-main-ext-badge" class="ml-badge ml-mono">${L('拡張機能確認中', 'Checking Ext')}</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              ${L('拡張機能ダイレクト通信 · CheerpJ 5.0 + WebGPU / WebGL2', 'Direct Extension Bridge · CheerpJ 5.0 + WebGPU / WebGL2')}
            </p>
          </div>
          <div class="ml-account-bar">
            <button
              id="ml-main-lang-btn"
              type="button"
              class="ml-btn ml-btn-subtle ml-btn-sm"
              title="Switch language / 言語を切り替え"
              aria-label="Switch language"
            >
              ${langToggleLabel}
            </button>
            <button id="ml-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${L('使い方ガイド', 'Guide')}
            </button>
            <span id="ml-account-badge" class="ml-badge"></span>
            <button id="ml-switch-account-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${L('アカウント切替', 'Switch Account')}
            </button>
          </div>
        </header>

        <section id="ml-main-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
          <div class="ml-ext-gate-head">
            <h2 class="ml-ext-gate-title">${L('MonaLauncher Web Helper 拡張機能が検出されません', 'MonaLauncher Web Helper Extension Not Detected')}</h2>
            <span class="ml-badge ml-badge-warning">${L('必須', 'Required')}</span>
          </div>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'プレイを開始するには拡張機能の導入・有効化が必要です。導入後は再確認ボタンを押してください。',
              'Install and enable the helper extension to play, then click Recheck.',
            )}
          </p>
          <div class="ml-ext-gate-actions">
            ${renderChromeGateActionHtml('')}
            <a
              href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
              download="monalauncher-web-helper-firefox.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              ${L('Firefox 版', 'Firefox ZIP')}
            </a>
            <button id="ml-main-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
              ${L('導入済み・再確認', 'Installed · Recheck')}
            </button>
            <button id="ml-main-ext-gate-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${L('詳しい導入手順を見る', 'View Setup Guide')}
            </button>
          </div>
        </section>

        <section class="ml-section" aria-labelledby="ml-edition-heading">
          <h2 id="ml-edition-heading" class="ml-section-title">${L('起動構成', 'Launch Profile')}</h2>
          <div class="ml-row-list" role="radiogroup" aria-labelledby="ml-edition-heading">
            <label class="ml-edition-row" data-edition-row="fabric">
              <input type="radio" name="ml-edition" value="fabric" />
              <div class="ml-edition-body">
                <div class="ml-edition-title-line">
                  <span>${L('Fabric（軽量化Modあり）', 'Fabric (with Optimization Mods)')}</span>
                  <span class="ml-badge ml-badge-success">${L('推奨', 'Recommended')}</span>
                </div>
                <div class="ml-muted">
                  ${L(
                    `Minecraft 26.4 · Fabric 0.20.1 · Modrinth から ${OPTIMIZATION_MOD_SPECS.map((m) => escapeHtml(m.name)).join(' / ')} を自動ダウンロード・適用`,
                    `Minecraft 26.4 · Fabric 0.20.1 · Automatically downloads & applies ${OPTIMIZATION_MOD_SPECS.map((m) => escapeHtml(m.name)).join(' / ')} from Modrinth`,
                  )}
                </div>
              </div>
            </label>

            <label class="ml-edition-row" data-edition-row="vanilla">
              <input type="radio" name="ml-edition" value="vanilla" />
              <div class="ml-edition-body">
                <div class="ml-edition-title-line">
                  <span>Vanilla</span>
                </div>
                <div class="ml-muted">
                  ${L('Minecraft 26.4 · 公式バニラ構成（Mod なし）', 'Minecraft 26.4 · Official Vanilla (No Mods)')}
                </div>
              </div>
            </label>
          </div>
        </section>

        <div id="ml-launch-notice" class="ml-notice ml-notice-warning">
          <div id="ml-download-estimate-line"></div>
          <div id="ml-memory-warning-line">
            ${L(
              'メモリ使用量の目安: WebAssembly / JVM 実行のため、プレイ中は <strong>約 1.5〜3 GB</strong> 程度のメモリを使用する場合があります。',
              'Estimated memory usage: Running WebAssembly / JVM typically uses around <strong>1.5–3 GB</strong> of RAM while playing.',
            )}
          </div>
          <div id="ml-mp-demo-line" class="ml-caption is-hidden" style="color:inherit;">
            ${L(
              '※ デモモードではマルチプレイを利用できません（マルチプレイには Microsoft ログインが必要です）。',
              '* Multiplayer is unavailable in Demo mode (requires Microsoft sign-in).',
            )}
          </div>
        </div>

        <div class="ml-play-bar">
          <div class="ml-play-buttons">
            <button id="ml-play-btn" type="button" class="ml-btn ml-btn-primary" style="min-height:40px;padding:8px 20px;">
              ${L('ゲームをプレイ', 'Play')}
            </button>
            <button id="ml-settings-btn" type="button" class="ml-btn ml-btn-secondary" style="min-height:40px;">
              ${L('設定', 'Settings')}
            </button>
          </div>
          <span id="ml-cache-pill" class="ml-caption ml-mono"></span>
        </div>

        <section id="ml-progress-section" class="ml-progress-section is-hidden" aria-label="Download Progress">
          <div class="ml-progress-head">
            <div id="ml-stage-row" class="ml-stage-row">
              ${progressPills
                .map((pill) => `<span class="ml-stage-chip" data-pill="${pill.id}">${pill.label}</span>`)
                .join('')}
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span id="ml-origin-badge" class="ml-badge ml-mono">${L('待機中', 'Idle')}</span>
              <button id="ml-abort-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
                ${L('中止', 'Cancel')}
              </button>
            </div>
          </div>

          <div class="ml-progress-meta">
            <span id="ml-progress-file" class="ml-muted ml-mono">${L('待機中...', 'Idle...')}</span>
            <span id="ml-progress-numbers" class="ml-caption ml-mono ml-tabular">0 / 0 files · 0 B</span>
          </div>

          <div class="ml-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
            <div id="ml-progress-fill" class="ml-progress-fill" style="width:0%"></div>
          </div>

          <div id="ml-launcher-error" class="ml-notice ml-notice-error is-hidden"></div>
        </section>
      </div>

      <!-- Settings Dialog -->
      <div id="ml-settings-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-settings-title">
        <div class="ml-dialog">
          <header class="ml-dialog-header">
            <h2 id="ml-settings-title" class="ml-dialog-title">${L('設定', 'Settings')}</h2>
            <button id="ml-settings-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('設定を閉じる', 'Close Settings')}">
              &#10005;
            </button>
          </header>

          <div class="ml-tabs" role="tablist" aria-label="Settings Categories">
            <button type="button" class="ml-tab-btn is-active" data-tab="general">${L('一般', 'General')}</button>
            <button type="button" class="ml-tab-btn" data-tab="performance">${L('パフォーマンス', 'Performance')}</button>
            <button type="button" class="ml-tab-btn" data-tab="multiplayer">${L('マルチプレイ', 'Multiplayer')}</button>
            <button type="button" class="ml-tab-btn" data-tab="storage">${L('ストレージ', 'Storage')}</button>
          </div>

          <div class="ml-dialog-body">
            <div id="ml-tab-general" class="ml-setting-list">
              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('言語 / Language', 'Language')}</div>
                  <div class="ml-muted">${L('ランチャーの表示言語を切り替えます。', 'Choose the display language for the launcher UI.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-lang-select" class="ml-select">
                    <option value="ja">日本語</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('外観テーマ', 'Theme')}</div>
                  <div class="ml-muted">${L('OS 設定連動（System）、Light、または Dark を切り替えます。', 'Switch between System, Light, or Dark appearance.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-theme-select" class="ml-select">
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('画面解像度', 'Resolution')}</div>
                  <div class="ml-muted">${L('ゲームキャンバスの初期解像度を選択します。', 'Choose the initial resolution of the game canvas.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-resolution-select" class="ml-select">
                    <option value="854x480">${L('854 × 480 (標準)', '854 × 480 (Default)')}</option>
                    <option value="1280x720">1280 &times; 720 (HD 720p)</option>
                    <option value="auto">Auto Viewport</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">Minecraft EULA</div>
                  <div id="ml-settings-eula-status" class="ml-muted"></div>
                </div>
                <div>
                  <button id="ml-settings-eula-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                    ${L('EULA を確認', 'View EULA')}
                  </button>
                </div>
              </div>
            </div>

            <div id="ml-tab-performance" class="ml-setting-list is-hidden">
              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('描画バックエンド', 'Graphics Backend')}</div>
                  <div class="ml-muted">${L('WebGPU 優先（RenderPearl Direct）または WebGL2 を指定します。', 'Select WebGPU preferred (RenderPearl Direct) or WebGL2.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-graphics-select" class="ml-select">
                    <option value="auto">${L('Auto (WebGPU 優先)', 'Auto (Prefer WebGPU)')}</option>
                    <option value="webgpu">WebGPU${isWebGpuSupported() ? '' : L(' (未対応)', ' (Unsupported)')}</option>
                    <option value="webgl2">WebGL2</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('実行スレッド', 'Execution Thread')}</div>
                  <div class="ml-muted">${L('UI フリーズを防ぐため Dedicated Worker を推奨します。', 'Dedicated Worker is recommended to keep the browser UI responsive.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-worker-select" class="ml-select">
                    <option value="auto">${L('Auto (Dedicated Worker 優先)', 'Auto (Prefer Worker)')}</option>
                    <option value="worker">Dedicated Worker${isGameWorkerSupported() ? '' : L(' (未対応)', ' (Unsupported)')}</option>
                    <option value="main">Main Thread</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('描画スケール', 'Render Scale')}</div>
                  <div class="ml-muted">${L('FPS を優先する場合は 1.0x を選択してください。', 'Select 1.0x to prioritize higher FPS.')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-scale-select" class="ml-select">
                    <option value="auto">${L('Auto (最大 2x DPR)', 'Auto (Up to 2x DPR)')}</option>
                    <option value="1.5">${L('1.5x (バランス)', '1.5x (Balanced)')}</option>
                    <option value="1">${L('1.0x (高FPS)', '1.0x (High FPS)')}</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row is-stacked">
                <div>
                  <div class="ml-setting-label">${L('Modrinth 自動軽量化 Mod パック（完全ダウンロード専用）', 'Modrinth Optimization Mod Pack (Auto-Downloaded)')}</div>
                  <div class="ml-muted">
                    ${L(
                      '「Fabric（軽量化Modあり）」選択時に Modrinth から自動取得・SHA-1 検証して適用します（ローカルからの手動 JAR 追加はありません）。',
                      'Automatically fetched and SHA-1 verified from Modrinth when "Fabric (with Optimization Mods)" is selected (manual local JAR uploads are not used).',
                    )}
                  </div>
                </div>
                <div class="ml-kv-list">
                  ${OPTIMIZATION_MOD_SPECS.map(
                    (m) => `
                    <div class="ml-kv-row">
                      <span><strong>${escapeHtml(m.name)}</strong> <span class="ml-caption ml-mono">(${escapeHtml(m.slug)})</span></span>
                      <span class="ml-muted">${escapeHtml(getOptimizationModDescription(m))}</span>
                    </div>
                  `,
                  ).join('')}
                </div>
              </div>
            </div>

            <div id="ml-tab-multiplayer" class="ml-setting-list is-hidden">
              <div class="ml-setting-row is-stacked">
                <div>
                  <div class="ml-setting-label">${L('ダイレクト接続サーバー (任意)', 'Direct Connect Server (Optional)')}</div>
                  <div class="ml-muted">${L(
                    '指定すると起動直後に <code>--quickPlayMultiplayer</code> で接続します（<code>wss://</code> URL の直接入力も可）。空欄ならゲーム内のマルチプレイ画面を使用します。',
                    'If set, joins immediately via <code>--quickPlayMultiplayer</code> (direct <code>wss://</code> URLs supported). Leave blank to use the in-game Multiplayer screen.',
                  )}</div>
                </div>
                <input
                  id="ml-server-address"
                  type="text"
                  class="ml-input ml-mono"
                  placeholder="${L('例: play.example.com または wss://play.example.com/mc-ws', 'e.g. play.example.com or wss://play.example.com/mc-ws')}"
                  autocomplete="off"
                />
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('マルチプレイ接続方式', 'Multiplayer Transport')}</div>
                  <div id="ml-relay-status-line" class="ml-muted">${L(
                    'WebSocket 対応 Mod / プラグインを導入した Minecraft サーバーへ直接接続します（中央中継なし）。',
                    'Connects directly to WebSocket-enabled Minecraft servers (no central relay).',
                  )}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-proxy-mode" class="ml-select">
                    <option value="direct">${L('直接 WebSocket 接続（WS 対応サーバー向け・推奨）', 'Direct WebSocket (Recommended)')}</option>
                    <option value="custom">${L('カスタムプロキシ（自前 WS↔TCP）', 'Custom Proxy (WS↔TCP)')}</option>
                  </select>
                </div>
              </div>

              <div id="ml-proxy-url-row" class="ml-setting-row is-stacked is-hidden">
                <div class="ml-setting-label">${L('カスタムプロキシ URL', 'Custom Proxy URL')}</div>
                <input
                  id="ml-proxy-url"
                  type="text"
                  class="ml-input ml-mono"
                  placeholder="${L('例: ws://127.0.0.1:25566/mc-tcp または wss://proxy.example.com/mc-tcp', 'e.g. ws://127.0.0.1:25566/mc-tcp or wss://proxy.example.com/mc-tcp')}"
                  autocomplete="off"
                />
              </div>

              <div id="ml-proxy-token-row" class="ml-setting-row is-stacked is-hidden">
                <div>
                  <div class="ml-setting-label">${L('プロキシトークン (設定時のみ)', 'Proxy Token (Optional)')}</div>
                </div>
                <input
                  id="ml-proxy-token"
                  type="password"
                  class="ml-input ml-mono"
                  placeholder="${L('未設定時は空欄', 'Leave blank if unset')}"
                  autocomplete="off"
                />
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('サーバー側 WebSocket 対応 Mod (Fabric 26.4)', 'Server-Side WebSocket Mod (Fabric 26.4)')}</div>
                  <div class="ml-muted">${L(
                    'Minecraft 26.4 Fabric サーバーの <code>mods</code> フォルダに入れるだけで同一ポート (25565) で WebSocket 接続を受け付けます。',
                    'Drop into a Minecraft 26.4 Fabric server <code>mods</code> folder to accept WebSocket connections on the same port (25565).',
                  )}</div>
                </div>
                <div>
                  <a
                    id="ml-server-mod-download"
                    href="/monalauncher-ws-server-fabric-26.4.jar"
                    download="monalauncher-ws-server-fabric-26.4.jar"
                    class="ml-btn ml-btn-secondary ml-btn-sm"
                  >
                    Server Mod JAR
                  </a>
                </div>
              </div>

              <div id="ml-offline-row" class="ml-setting-row is-stacked ${authMode === 'offline' ? '' : 'is-hidden'}">
                <div>
                  <div class="ml-setting-label">${L('オフラインプレイヤー名', 'Offline Player Name')}</div>
                  <div class="ml-muted">${L('<code>?mode=offline</code> 指定時のみ使用されます。', 'Used only when launched with <code>?mode=offline</code>.')}</div>
                </div>
                <input
                  id="ml-offline-username"
                  type="text"
                  maxlength="16"
                  class="ml-input ml-mono"
                  autocomplete="off"
                />
              </div>
            </div>

            <div id="ml-tab-storage" class="ml-setting-list is-hidden">
              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('現在のアカウント', 'Current Account')}</div>
                  <div id="ml-storage-account-info" class="ml-muted ml-mono"></div>
                </div>
                <div>
                  <button id="ml-storage-signout-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                    ${L('ログアウト / 切替', 'Sign Out / Switch')}
                  </button>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('ダウンロードキャッシュ', 'Download Cache')}</div>
                  <div id="ml-storage-cache-info" class="ml-muted ml-mono"></div>
                </div>
                <div>
                  <button id="ml-clear-cache-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm">
                    ${L('キャッシュを削除', 'Clear Cache')}
                  </button>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('ブラウザ拡張機能 (MonaLauncher Web Helper)', 'Browser Extension (MonaLauncher Web Helper)')}</div>
                  <div id="ml-storage-ext-status" class="ml-muted ml-mono"></div>
                </div>
                <div>
                  ${
                    hasChromeStore
                      ? `<a
                          id="ml-storage-ext-download"
                          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
                          target="_blank"
                          rel="noopener noreferrer"
                          class="ml-btn ml-btn-secondary ml-btn-sm"
                        >
                          Chrome Web Store &#8599;
                        </a>`
                      : `<a
                          id="ml-storage-ext-download"
                          href="${EXTENSION_DOWNLOAD_URL}"
                          download="monalauncher-web-helper.zip"
                          class="ml-btn ml-btn-secondary ml-btn-sm"
                        >
                          ${L('拡張機能 ZIP', 'Extension ZIP')}
                        </a>`
                  }
                </div>
              </div>

              <div class="ml-setting-row is-stacked">
                <div class="ml-setting-label">${L('通信方式', 'Architecture')}</div>
                <div class="ml-caption">${L('完全サーバーレス（拡張機能ダイレクト通信 + 直接 WebSocket）', '100% Serverless (Direct Extension Bridge + Direct WebSocket)')}</div>
              </div>
            </div>
          </div>

          <footer class="ml-dialog-footer">
            <button id="ml-settings-done-btn" type="button" class="ml-btn ml-btn-primary">${L('完了', 'Done')}</button>
          </footer>
        </div>
      </div>

      <!-- EULA Confirmation Dialog -->
      <div id="ml-eula-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-eula-dialog-title">
        <div class="ml-dialog ml-dialog-compact">
          <header class="ml-dialog-header">
            <h2 id="ml-eula-dialog-title" class="ml-dialog-title">${L('Minecraft EULA の確認', 'Minecraft EULA')}</h2>
            <button id="ml-eula-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('閉じる', 'Close')}">
              &#10005;
            </button>
          </header>

          <div class="ml-dialog-body">
            <div id="ml-eula-notice-host" style="display:flex;flex-direction:column;gap:12px;"></div>
            <label class="ml-checkbox-row" for="ml-eula-modal-checkbox">
              <input id="ml-eula-modal-checkbox" class="ml-checkbox" type="checkbox" />
              <span>
                ${L(
                  '公式の <strong>Minecraft EULA</strong> および <strong>Usage Guidelines</strong> を確認し、内容に同意します。',
                  'I have read and agree to the official <strong>Minecraft EULA</strong> and <strong>Usage Guidelines</strong>.',
                )}
              </span>
            </label>
          </div>

          <footer class="ml-dialog-footer">
            <button id="ml-eula-revoke-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
              ${L('同意を取り消す', 'Revoke')}
            </button>
            <button id="ml-eula-cancel-btn" type="button" class="ml-btn ml-btn-secondary">
              ${L('キャンセル', 'Cancel')}
            </button>
            <button id="ml-eula-confirm-btn" type="button" class="ml-btn ml-btn-primary" disabled>
              ${L('同意して続行', 'Agree & Continue')}
            </button>
          </footer>
        </div>
      </div>

      <!-- Usage Guide & Onboarding Modal -->
      <div id="ml-guide-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-guide-dialog-title">
        <div class="ml-dialog">
          <header class="ml-dialog-header">
            <h2 id="ml-guide-dialog-title" class="ml-dialog-title">${L('使い方ガイド', 'Usage Guide')}</h2>
            <button id="ml-guide-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('ガイドを閉じる', 'Close Guide')}">
              &#10005;
            </button>
          </header>
          <div id="ml-guide-modal-host" class="ml-dialog-body"></div>
        </div>
      </div>
    `;

    // Stage 1 elements
    const entryView = root.querySelector<HTMLElement>('#ml-entry-view')!;
    const inlineOnboardingHost = root.querySelector<HTMLElement>('#ml-onboarding-inline')!;
    const entryClassicPanel = root.querySelector<HTMLElement>('#ml-entry-classic')!;
    const entryLangBtn = root.querySelector<HTMLButtonElement>('#ml-entry-lang-btn')!;
    const extGateEl = root.querySelector<HTMLElement>('#ml-ext-gate')!;
    const extRecheckBtn = root.querySelector<HTMLButtonElement>('#ml-ext-recheck-btn')!;
    const extGateGuideBtn = root.querySelector<HTMLButtonElement>('#ml-ext-gate-guide-btn')!;
    const entryExtRow = root.querySelector<HTMLElement>('#ml-entry-ext-row')!;
    const entryExtBadge = root.querySelector<HTMLElement>('#ml-entry-ext-badge')!;
    const entryMsBtn = root.querySelector<HTMLButtonElement>('#ml-entry-ms-btn')!;
    const entryMsLabel = root.querySelector<HTMLElement>('#ml-entry-ms-label')!;
    const entryDemoBtn = root.querySelector<HTMLButtonElement>('#ml-entry-demo-btn')!;
    const entryDeviceBox = root.querySelector<HTMLElement>('#ml-entry-device-box')!;
    const entryUserCodeEl = root.querySelector<HTMLElement>('#ml-entry-user-code')!;
    const entryCopyBtn = root.querySelector<HTMLButtonElement>('#ml-entry-copy-btn')!;
    const entryVerifyLink = root.querySelector<HTMLAnchorElement>('#ml-entry-verify-link')!;
    const entryCancelBtn = root.querySelector<HTMLButtonElement>('#ml-entry-cancel-btn')!;
    const entryStatusEl = root.querySelector<HTMLElement>('#ml-entry-status')!;
    const entryErrorEl = root.querySelector<HTMLElement>('#ml-entry-error')!;
    const entryGuideBtn = root.querySelector<HTMLButtonElement>('#ml-entry-guide-btn')!;
    const entryEulaBtn = root.querySelector<HTMLButtonElement>('#ml-entry-eula-btn')!;

    // Stage 2 elements
    const mainView = root.querySelector<HTMLElement>('#ml-main-view')!;
    const mainLangBtn = root.querySelector<HTMLButtonElement>('#ml-main-lang-btn')!;
    const mainExtBadge = root.querySelector<HTMLElement>('#ml-main-ext-badge')!;
    const mainExtGateEl = root.querySelector<HTMLElement>('#ml-main-ext-gate')!;
    const mainExtRecheckBtn = root.querySelector<HTMLButtonElement>('#ml-main-ext-recheck-btn')!;
    const mainExtGateGuideBtn = root.querySelector<HTMLButtonElement>('#ml-main-ext-gate-guide-btn')!;
    const mainGuideBtn = root.querySelector<HTMLButtonElement>('#ml-guide-btn')!;
    const accountBadgeEl = root.querySelector<HTMLElement>('#ml-account-badge')!;
    const switchAccountBtn = root.querySelector<HTMLButtonElement>('#ml-switch-account-btn')!;
    const editionRows = root.querySelectorAll<HTMLElement>('[data-edition-row]');
    const editionRadios = root.querySelectorAll<HTMLInputElement>('input[name="ml-edition"]');
    const downloadEstimateLine = root.querySelector<HTMLElement>('#ml-download-estimate-line')!;
    const mpDemoLine = root.querySelector<HTMLElement>('#ml-mp-demo-line')!;
    const playBtn = root.querySelector<HTMLButtonElement>('#ml-play-btn')!;
    const settingsBtn = root.querySelector<HTMLButtonElement>('#ml-settings-btn')!;
    const cachePillEl = root.querySelector<HTMLElement>('#ml-cache-pill')!;

    // Progress elements
    const progressSection = root.querySelector<HTMLElement>('#ml-progress-section')!;
    const stageChips = root.querySelectorAll<HTMLElement>('.ml-stage-chip');
    const originBadge = root.querySelector<HTMLElement>('#ml-origin-badge')!;
    const abortBtn = root.querySelector<HTMLButtonElement>('#ml-abort-btn')!;
    const progressFileEl = root.querySelector<HTMLElement>('#ml-progress-file')!;
    const progressNumbersEl = root.querySelector<HTMLElement>('#ml-progress-numbers')!;
    const progressTrackEl = root.querySelector<HTMLElement>('.ml-progress-track')!;
    const progressFillEl = root.querySelector<HTMLElement>('#ml-progress-fill')!;
    const launcherErrorEl = root.querySelector<HTMLElement>('#ml-launcher-error')!;

    // Settings Modal elements
    const settingsBackdrop = root.querySelector<HTMLElement>('#ml-settings-backdrop')!;
    const settingsCloseBtn = root.querySelector<HTMLButtonElement>('#ml-settings-close-btn')!;
    const settingsDoneBtn = root.querySelector<HTMLButtonElement>('#ml-settings-done-btn')!;
    const tabBtns = root.querySelectorAll<HTMLButtonElement>('.ml-tab-btn');
    const tabPanels: Record<SettingsTab, HTMLElement> = {
      general: root.querySelector<HTMLElement>('#ml-tab-general')!,
      performance: root.querySelector<HTMLElement>('#ml-tab-performance')!,
      multiplayer: root.querySelector<HTMLElement>('#ml-tab-multiplayer')!,
      storage: root.querySelector<HTMLElement>('#ml-tab-storage')!,
    };

    const langSelect = root.querySelector<HTMLSelectElement>('#ml-lang-select')!;
    const themeSelect = root.querySelector<HTMLSelectElement>('#ml-theme-select')!;
    const resolutionSelect = root.querySelector<HTMLSelectElement>('#ml-resolution-select')!;
    const settingsEulaStatusEl = root.querySelector<HTMLElement>('#ml-settings-eula-status')!;
    const settingsEulaBtn = root.querySelector<HTMLButtonElement>('#ml-settings-eula-btn')!;

    const graphicsSelect = root.querySelector<HTMLSelectElement>('#ml-graphics-select')!;
    const workerSelect = root.querySelector<HTMLSelectElement>('#ml-worker-select')!;
    const scaleSelect = root.querySelector<HTMLSelectElement>('#ml-scale-select')!;

    const serverAddrInput = root.querySelector<HTMLInputElement>('#ml-server-address')!;
    const relayStatusLine = root.querySelector<HTMLElement>('#ml-relay-status-line')!;
    const proxyModeSelect = root.querySelector<HTMLSelectElement>('#ml-proxy-mode')!;
    const proxyUrlRow = root.querySelector<HTMLElement>('#ml-proxy-url-row')!;
    const proxyTokenRow = root.querySelector<HTMLElement>('#ml-proxy-token-row')!;
    const proxyUrlInput = root.querySelector<HTMLInputElement>('#ml-proxy-url')!;
    const proxyTokenInput = root.querySelector<HTMLInputElement>('#ml-proxy-token')!;
    const offlineUsernameInput = root.querySelector<HTMLInputElement>('#ml-offline-username')!;

    const storageAccountInfoEl = root.querySelector<HTMLElement>('#ml-storage-account-info')!;
    const storageSignOutBtn = root.querySelector<HTMLButtonElement>('#ml-storage-signout-btn')!;
    const storageCacheInfoEl = root.querySelector<HTMLElement>('#ml-storage-cache-info')!;
    const storageExtStatusEl = root.querySelector<HTMLElement>('#ml-storage-ext-status')!;
    const clearCacheBtn = root.querySelector<HTMLButtonElement>('#ml-clear-cache-btn')!;

    // EULA Modal elements
    const eulaBackdrop = root.querySelector<HTMLElement>('#ml-eula-backdrop')!;
    const eulaCloseBtn = root.querySelector<HTMLButtonElement>('#ml-eula-close-btn')!;
    const eulaNoticeHost = root.querySelector<HTMLElement>('#ml-eula-notice-host')!;
    const eulaModalCheckbox = root.querySelector<HTMLInputElement>('#ml-eula-modal-checkbox')!;
    const eulaRevokeBtn = root.querySelector<HTMLButtonElement>('#ml-eula-revoke-btn')!;
    const eulaCancelBtn = root.querySelector<HTMLButtonElement>('#ml-eula-cancel-btn')!;
    const eulaConfirmBtn = root.querySelector<HTMLButtonElement>('#ml-eula-confirm-btn')!;

    // Usage Guide Modal elements
    const guideBackdrop = root.querySelector<HTMLElement>('#ml-guide-backdrop')!;
    const guideCloseBtn = root.querySelector<HTMLButtonElement>('#ml-guide-close-btn')!;
    const guideModalHost = root.querySelector<HTMLElement>('#ml-guide-modal-host')!;

    langSelect.value = getLocale();
    themeSelect.value = themePref;
    resolutionSelect.value = resolution;
    graphicsSelect.value = graphicsBackend;
    workerSelect.value = executionMode;
    scaleSelect.value = getStoredRenderScale();
    serverAddrInput.value = network.serverAddress;
    proxyModeSelect.value = network.proxyMode;
    proxyUrlInput.value = network.proxyUrl;
    proxyTokenInput.value = network.proxyToken;
    offlineUsernameInput.value = offlineUsername;

    const syncDownloadNotice = (): void => {
      const baseBytes = VANILLA_FULL_ESTIMATE_BYTES;
      const loaderExtraBytes =
        loader === 'fabric'
          ? FABRIC_LOADER_ESTIMATE_BYTES + OPTIMIZATION_PACK_ESTIMATE_BYTES
          : 0;
      const totalEstimateBytes = baseBytes + loaderExtraBytes;
      const totalMb = Math.round(totalEstimateBytes / (1024 * 1024));
      const cachedMb = Math.round(cacheStats.totalBytes / (1024 * 1024));
      const remainingMb = Math.max(
        0,
        Math.round((totalEstimateBytes - cacheStats.totalBytes) / (1024 * 1024)),
      );

      if (cacheStats.totalBytes === 0) {
        downloadEstimateLine.innerHTML = L(
          `ボタンを押すと <strong>約 ${totalMb} MB</strong> のダウンロードが発生します（公式ファイルはブラウザにキャッシュされます）。`,
          `Clicking Play will download <strong>~${totalMb} MB</strong> (official files are cached locally in your browser).`,
        );
      } else if (remainingMb > 0) {
        downloadEstimateLine.innerHTML = L(
          `ボタンを押すと追加で <strong>約 ${remainingMb} MB</strong> のダウンロードが発生します（キャッシュ済み: ${cachedMb} MB / 全体目安: ${totalMb} MB）。`,
          `Clicking Play will download an additional <strong>~${remainingMb} MB</strong> (Cached: ${cachedMb} MB / Est. total: ${totalMb} MB).`,
        );
      } else {
        downloadEstimateLine.innerHTML = L(
          `必要ファイル（約 ${cachedMb} MB）はキャッシュ済みです（起動時に最新メタデータのみ確認します）。`,
          `Required files (~${cachedMb} MB) are cached (only metadata will be checked on launch).`,
        );
      }

      mpDemoLine.classList.toggle(
        'is-hidden',
        !(authMode === 'demo' && network.serverAddress.trim().length > 0),
      );
    };

    const syncNetworkUI = (): void => {
      const isCustom = network.proxyMode === 'custom';
      proxyUrlRow.classList.toggle('is-hidden', !isCustom);
      proxyTokenRow.classList.toggle('is-hidden', !isCustom);
      if (isCustom) {
        relayStatusLine.textContent = network.proxyUrl.trim()
          ? L(
              `カスタム WS↔TCP プロキシ: ${network.proxyUrl.trim()}`,
              `Custom WS↔TCP proxy: ${network.proxyUrl.trim()}`,
            )
          : L(
              '自前で起動した WS↔TCP プロキシ URL（例: ws://127.0.0.1:25566/mc-tcp）を入力してください',
              'Enter your self-hosted WS↔TCP proxy URL (e.g. ws://127.0.0.1:25566/mc-tcp)',
            );
      } else {
        relayStatusLine.textContent = L(
          'WebSocket 対応 Mod / プラグインを導入した Minecraft サーバーへ直接接続します（中央中継なし）。',
          'Connects directly to WebSocket-enabled Minecraft servers (no central relay).',
        );
      }
    };

    const syncAllUI = (): void => {
      const showMain = enteredPlayScreen;
      entryView.classList.toggle('is-hidden', showMain);
      mainView.classList.toggle('is-hidden', !showMain);
      inlineOnboardingHost.classList.toggle('is-hidden', showMain || !showInlineOnboarding);
      entryClassicPanel.classList.toggle('is-hidden', showMain || showInlineOnboarding);
      inlineOnboarding?.setExtensionStatus(extStatus);
      guideModalWidget?.setExtensionStatus(extStatus);

      // Extension status sync
      const extMissing = !extStatus.checking && !extStatus.installed;
      extGateEl.classList.toggle('is-hidden', !extMissing);
      entryExtRow.classList.toggle('is-hidden', extMissing);
      if (extStatus.installed) {
        const ver = extStatus.version ?? '1.0.0';
        entryExtBadge.textContent = L(`拡張機能 v${ver} · ダイレクト通信`, `Extension v${ver} · Direct`);
        entryExtBadge.className = 'ml-badge ml-badge-success ml-mono';
        mainExtBadge.textContent = L(`拡張機能 v${ver}`, `Ext v${ver}`);
        mainExtBadge.className = 'ml-badge ml-badge-success ml-mono';
        storageExtStatusEl.textContent = L(
          `接続済み (MonaLauncher Web Helper v${ver})`,
          `Connected (MonaLauncher Web Helper v${ver})`,
        );
      } else if (extStatus.checking) {
        entryExtBadge.textContent = L('拡張機能を確認中...', 'Checking extension...');
        entryExtBadge.className = 'ml-badge ml-mono';
        mainExtBadge.textContent = L('拡張機能確認中', 'Checking Ext');
        mainExtBadge.className = 'ml-badge ml-mono';
        storageExtStatusEl.textContent = L('確認中...', 'Checking...');
      } else {
        mainExtBadge.textContent = L('拡張機能未導入', 'Ext Missing');
        mainExtBadge.className = 'ml-badge ml-badge-warning ml-mono';
        storageExtStatusEl.textContent = L(
          '未検出 — インストールして再読み込みしてください',
          'Not detected — install and reload the page',
        );
      }
      mainExtGateEl.classList.toggle('is-hidden', !extMissing);

      // Stage 1 sync
      const entryDisabled = !extStatus.installed || extStatus.checking || msAuthBusy || isBusy;
      entryMsBtn.disabled = entryDisabled;
      entryDemoBtn.disabled = entryDisabled;
      entryMsLabel.textContent = msAuthBusy
        ? L('Microsoft アカウントの認証を待っています...', 'Waiting for Microsoft sign-in...')
        : L('Microsoftでログイン', 'Sign in with Microsoft');
      entryDeviceBox.classList.toggle('is-hidden', activeDeviceCode === null);
      if (activeDeviceCode) {
        entryUserCodeEl.textContent = activeDeviceCode.userCode;
        entryVerifyLink.href = activeDeviceCode.verificationUri;
        entryStatusEl.textContent = msAuthStatusText;
      }
      if (msAuthError) {
        entryErrorEl.textContent = msAuthError;
        entryErrorEl.classList.remove('is-hidden');
      } else {
        entryErrorEl.textContent = '';
        entryErrorEl.classList.add('is-hidden');
      }

      // Stage 2 account badge
      if (authMode === 'microsoft' && msProfile) {
        accountBadgeEl.textContent = `Microsoft: ${msProfile.username}`;
        accountBadgeEl.className = 'ml-badge ml-badge-success';
        switchAccountBtn.textContent = L('サインアウト', 'Sign Out');
        storageAccountInfoEl.textContent = `Microsoft: ${msProfile.username} (${msProfile.uuid})`;
      } else if (authMode === 'offline') {
        accountBadgeEl.textContent = L(`オフライン: ${offlineUsername}`, `Offline: ${offlineUsername}`);
        accountBadgeEl.className = 'ml-badge';
        switchAccountBtn.textContent = L('ログイン画面へ', 'Sign In');
        storageAccountInfoEl.textContent = `Offline: ${offlineUsername}`;
      } else {
        accountBadgeEl.textContent = L('デモモード', 'Demo Mode');
        accountBadgeEl.className = 'ml-badge';
        switchAccountBtn.textContent = L('ログイン画面へ', 'Sign In');
        storageAccountInfoEl.textContent = L('公式デモモード (--demo)', 'Official Demo Mode (--demo)');
      }

      switchAccountBtn.disabled = isBusy;
      storageSignOutBtn.disabled = isBusy;

      // Edition rows
      for (const radio of editionRadios) {
        radio.checked = radio.value === loader;
        radio.disabled = isBusy;
      }
      for (const row of editionRows) {
        row.classList.toggle('is-selected', row.dataset.editionRow === loader);
      }

      // Buttons & settings inputs
      playBtn.disabled = !extStatus.installed || isBusy;
      playBtn.textContent = isBusy
        ? L('ダウンロード・起動中...', 'Downloading & Launching...')
        : L('ゲームをプレイ', 'Play');
      settingsBtn.disabled = isBusy;
      abortBtn.classList.toggle('is-hidden', !isBusy);
      clearCacheBtn.disabled = isBusy;
      langSelect.disabled = isBusy;
      themeSelect.disabled = isBusy;
      resolutionSelect.disabled = isBusy;
      graphicsSelect.disabled = isBusy;
      workerSelect.disabled = isBusy;
      scaleSelect.disabled = isBusy;
      serverAddrInput.disabled = isBusy;
      proxyModeSelect.disabled = isBusy;
      proxyUrlInput.disabled = isBusy;
      proxyTokenInput.disabled = isBusy;
      offlineUsernameInput.disabled = isBusy;

      // Cache stats
      const cacheText =
        cacheStats.fileCount > 0
          ? L(
              `キャッシュ (${getActiveCacheBackend()}): ${cacheStats.fileCount.toLocaleString()} 件 · ${formatBytes(cacheStats.totalBytes)}`,
              `Cache (${getActiveCacheBackend()}): ${cacheStats.fileCount.toLocaleString()} files · ${formatBytes(cacheStats.totalBytes)}`,
            )
          : L(
              `キャッシュ (${getActiveCacheBackend()}): 0 件`,
              `Cache (${getActiveCacheBackend()}): 0 files`,
            );
      cachePillEl.textContent =
        cacheStats.totalBytes > 0
          ? L(`キャッシュ済み ${formatBytes(cacheStats.totalBytes)}`, `Cached ${formatBytes(cacheStats.totalBytes)}`)
          : '';
      storageCacheInfoEl.textContent = cacheText;

      // EULA status
      settingsEulaStatusEl.textContent = eulaRecord
        ? L(
            `同意済み (${new Date(eulaRecord.acceptedAt).toLocaleDateString(getDateLocale())})`,
            `Accepted (${new Date(eulaRecord.acceptedAt).toLocaleDateString(getDateLocale())})`,
          )
        : L(
            '未同意（初回プレイ時に確認ダイアログが表示されます）',
            'Not accepted (confirmation dialog will appear on first launch)',
          );

      // Progress & errors
      progressSection.classList.toggle('is-hidden', !(isBusy || hasProgressActivity || launcherError));
      if (launcherError) {
        launcherErrorEl.innerHTML = `<strong>${L('エラー:', 'Error:')}</strong> ${escapeHtml(launcherError)}`;
        launcherErrorEl.classList.remove('is-hidden');
      } else {
        launcherErrorEl.textContent = '';
        launcherErrorEl.classList.add('is-hidden');
      }

      syncDownloadNotice();
      syncNetworkUI();
    };

    const setActiveSettingsTab = (tab: SettingsTab): void => {
      activeSettingsTab = tab;
      for (const btn of tabBtns) {
        btn.classList.toggle('is-active', btn.dataset.tab === tab);
      }
      for (const [k, panel] of Object.entries(tabPanels) as Array<[SettingsTab, HTMLElement]>) {
        panel.classList.toggle('is-hidden', k !== tab);
      }
    };

    const openSettingsModal = (tab: SettingsTab = activeSettingsTab): void => {
      lastTriggerEl = document.activeElement as HTMLElement | null;
      setActiveSettingsTab(tab);
      settingsOpen = true;
      settingsBackdrop.classList.remove('is-hidden');
      settingsCloseBtn.focus();
    };

    const closeSettingsModal = (): void => {
      if (!settingsOpen) return;
      settingsOpen = false;
      settingsBackdrop.classList.add('is-hidden');
      lastTriggerEl?.focus();
      lastTriggerEl = null;
    };

    const populateEulaModal = (autoLaunchAfterAccept: boolean): void => {
      eulaNoticeHost.innerHTML = buildEulaNoticeHtml(eulaRecord);
      const accepted = eulaRecord !== null;
      eulaModalCheckbox.checked = accepted;
      eulaConfirmBtn.disabled = !accepted;
      eulaConfirmBtn.textContent = autoLaunchAfterAccept
        ? L('同意してダウンロードを開始', 'Agree & Start Download')
        : L('同意して続行', 'Agree & Continue');
      eulaRevokeBtn.classList.toggle('is-hidden', !accepted);
    };

    const openEulaModal = (autoLaunchAfterAccept: boolean): void => {
      lastTriggerEl = document.activeElement as HTMLElement | null;
      launchAfterEula = autoLaunchAfterAccept;
      eulaModalOpen = true;
      populateEulaModal(autoLaunchAfterAccept);
      eulaBackdrop.classList.remove('is-hidden');
      if (eulaRecord !== null) {
        eulaConfirmBtn.focus();
      } else {
        eulaModalCheckbox.focus();
      }
    };

    const closeEulaModal = (): void => {
      if (!eulaModalOpen) return;
      eulaModalOpen = false;
      launchAfterEula = false;
      eulaBackdrop.classList.add('is-hidden');
      lastTriggerEl?.focus();
      lastTriggerEl = null;
    };

    const openGuideModal = (step?: OnboardingStep): void => {
      lastTriggerEl = document.activeElement as HTMLElement | null;
      guideModalOpen = true;
      guideModalWidget?.refreshDiagnostics();
      guideModalWidget?.setExtensionStatus(extStatus);
      if (step) {
        guideModalStep = step;
        guideModalWidget?.goToStep(step);
      }
      guideBackdrop.classList.remove('is-hidden');
      guideCloseBtn.focus();
    };

    const closeGuideModal = (): void => {
      if (!guideModalOpen) return;
      guideModalOpen = false;
      guideBackdrop.classList.add('is-hidden');
      lastTriggerEl?.focus();
      lastTriggerEl = null;
    };

    const triggerLaunch = (): void => {
      if (isBusy || !extStatus.installed) return;
      const finalNetwork: NetworkSettings = {
        proxyMode: proxyModeSelect.value === 'custom' ? 'custom' : 'direct',
        proxyUrl: proxyUrlInput.value.trim(),
        proxyToken: proxyTokenInput.value.trim(),
        serverAddress: serverAddrInput.value.trim(),
      };
      saveNetworkSettings(finalNetwork);
      hasProgressActivity = true;
      launcherError = null;
      syncAllUI();

      options.onLaunch({
        loader,
        graphicsBackend,
        executionMode,
        resolution,
        auth: buildCurrentAuthProfile(),
        network: finalNetwork,
      });
    };

    const applyProgress = (progress: DownloadProgress): void => {
      hasProgressActivity = true;
      lastProgress = progress;
      progressSection.classList.remove('is-hidden');

      const allStages: DownloadStage[] = [
        'manifest',
        'version',
        'client',
        'libraries',
        'asset-index',
        'assets',
        'complete',
      ];
      const currentIdx = allStages.indexOf(progress.stage);

      for (const chip of stageChips) {
        const pill = progressPills.find((p) => p.id === chip.dataset.pill);
        if (!pill) continue;
        const indices = pill.stages.map((s) => allStages.indexOf(s));
        const minIdx = Math.min(...indices);
        const maxIdx = Math.max(...indices);
        chip.classList.toggle('is-active', currentIdx >= minIdx && currentIdx <= maxIdx);
        chip.classList.toggle('is-done', currentIdx > maxIdx || progress.stage === 'complete');
      }

      const filePct =
        progress.totalFiles > 0 ? Math.min(100, (progress.completedFiles / progress.totalFiles) * 100) : 0;
      const bytePct =
        progress.totalBytes > 0 ? Math.min(100, (progress.downloadedBytes / progress.totalBytes) * 100) : 0;
      const pct = progress.stage === 'complete' ? 100 : Math.round(progress.totalBytes > 0 ? bytePct : filePct);

      progressFillEl.style.width = `${pct}%`;
      progressTrackEl.setAttribute('aria-valuenow', String(pct));
      progressFileEl.textContent = progress.message || progress.currentFile;

      const bytesPart =
        progress.totalBytes > 0
          ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
          : formatBytes(progress.downloadedBytes);
      progressNumbersEl.textContent = `${progress.completedFiles.toLocaleString()} / ${progress.totalFiles.toLocaleString()} files · ${bytesPart} (${pct}%)`;

      originBadge.textContent =
        progress.sourceOrigin === 'cache'
          ? `${getActiveCacheBackend()} Cache`
          : progress.sourceOrigin;
      originBadge.className =
        progress.sourceOrigin === 'cache'
          ? 'ml-badge ml-badge-success ml-mono'
          : 'ml-badge ml-mono';
    };

    const resetProgress = (): void => {
      hasProgressActivity = false;
      lastProgress = null;
      for (const chip of stageChips) {
        chip.classList.remove('is-active', 'is-done');
      }
      progressFillEl.style.width = '0%';
      progressTrackEl.setAttribute('aria-valuenow', '0');
      progressFileEl.textContent = L('待機中...', 'Idle...');
      progressNumbersEl.textContent = '0 / 0 files · 0 B';
      originBadge.textContent = L('待機中', 'Idle');
      originBadge.className = 'ml-badge ml-mono';
      syncAllUI();
    };

    inlineOnboarding = createOnboardingWidget(inlineOnboardingHost, {
      variant: 'inline',
      initialStep: inlineOnboardingStep,
      initialExtStatus: extStatus,
      onSkipOrFinish: () => {
        showInlineOnboarding = false;
        syncAllUI();
      },
      onChooseMicrosoft: () => {
        showInlineOnboarding = false;
        syncAllUI();
        startMicrosoftSignIn();
      },
      onChooseDemo: () => {
        enterDemoMode();
      },
      onRecheckExtension: handleRecheckExtension,
    });

    guideModalWidget = createOnboardingWidget(guideModalHost, {
      variant: 'modal',
      initialStep: guideModalStep,
      initialExtStatus: extStatus,
      onSkipOrFinish: closeGuideModal,
      onRecheckExtension: handleRecheckExtension,
    });

    entryLangBtn.addEventListener('click', () => {
      toggleLocale();
    });
    mainLangBtn.addEventListener('click', () => {
      toggleLocale();
    });

    extRecheckBtn.addEventListener('click', () => handleRecheckExtension(extRecheckBtn));
    mainExtRecheckBtn.addEventListener('click', () => handleRecheckExtension(mainExtRecheckBtn));
    extGateGuideBtn.addEventListener('click', () => openGuideModal(2));
    entryGuideBtn.addEventListener('click', () => openGuideModal(1));
    mainGuideBtn.addEventListener('click', () => openGuideModal(1));
    mainExtGateGuideBtn.addEventListener('click', () => openGuideModal(2));

    guideCloseBtn.addEventListener('click', closeGuideModal);
    guideBackdrop.addEventListener('click', (ev) => {
      if (ev.target === guideBackdrop) {
        closeGuideModal();
      }
    });

    // Stage 1 listeners
    entryMsBtn.addEventListener('click', startMicrosoftSignIn);

    entryCancelBtn.addEventListener('click', () => {
      msAuthAbort?.abort();
      msAuthBusy = false;
      activeDeviceCode = null;
      msAuthError = null;
      syncAllUI();
    });

    entryCopyBtn.addEventListener('click', () => {
      if (!activeDeviceCode) return;
      void navigator.clipboard?.writeText(activeDeviceCode.userCode).then(() => {
        entryCopyBtn.textContent = L('コピー済み', 'Copied');
        window.setTimeout(() => {
          entryCopyBtn.textContent = L('認証コードをコピー', 'Copy Code');
        }, 1500);
      });
    });

    entryDemoBtn.addEventListener('click', enterDemoMode);

    entryEulaBtn.addEventListener('click', () => openEulaModal(false));

    // Stage 2 listeners
    switchAccountBtn.addEventListener('click', () => {
      if (isBusy) return;
      if (authMode === 'microsoft') {
        clearSavedMsProfile();
        msProfile = null;
      }
      enteredPlayScreen = false;
      msAuthError = null;
      activeDeviceCode = null;
      hasProgressActivity = false;
      lastProgress = null;
      launcherError = null;
      syncAllUI();
    });

    for (const radio of editionRadios) {
      radio.addEventListener('change', () => {
        if (radio.checked) {
          loader = parseModLoader(radio.value);
          setStoredLoader(loader);
          syncAllUI();
        }
      });
    }

    playBtn.addEventListener('click', () => {
      if (isBusy || !extStatus.installed) return;
      if (!isEulaAccepted()) {
        openEulaModal(true);
        return;
      }
      triggerLaunch();
    });

    settingsBtn.addEventListener('click', () => {
      if (!isBusy) {
        openSettingsModal();
      }
    });

    abortBtn.addEventListener('click', () => {
      options.onAbortDownload();
    });

    // Settings Modal listeners
    settingsCloseBtn.addEventListener('click', closeSettingsModal);
    settingsDoneBtn.addEventListener('click', closeSettingsModal);
    settingsBackdrop.addEventListener('click', (ev) => {
      if (ev.target === settingsBackdrop) {
        closeSettingsModal();
      }
    });

    for (const btn of tabBtns) {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as SettingsTab | undefined;
        if (tab) setActiveSettingsTab(tab);
      });
    }

    langSelect.addEventListener('change', () => {
      const parsed = parseLocale(langSelect.value);
      if (parsed) {
        setLocale(parsed);
      }
    });

    themeSelect.addEventListener('change', () => {
      themePref = parseThemePreference(themeSelect.value);
      setStoredThemePreference(themePref);
    });

    resolutionSelect.addEventListener('change', () => {
      const val = resolutionSelect.value;
      resolution = val === '1280x720' || val === 'auto' ? val : '854x480';
      setStoredResolution(resolution);
    });

    settingsEulaBtn.addEventListener('click', () => {
      closeSettingsModal();
      openEulaModal(false);
    });

    graphicsSelect.addEventListener('change', () => {
      graphicsBackend = parseGraphicsBackend(graphicsSelect.value);
      setStoredGraphicsBackend(graphicsBackend);
    });

    workerSelect.addEventListener('change', () => {
      executionMode = parseExecutionMode(workerSelect.value);
      setStoredExecutionMode(executionMode);
    });

    scaleSelect.addEventListener('change', () => {
      setRenderScale(parseRenderScale(scaleSelect.value));
    });

    serverAddrInput.addEventListener('input', () => {
      network.serverAddress = serverAddrInput.value.trim();
      saveNetworkSettings(network);
      syncDownloadNotice();
    });

    proxyModeSelect.addEventListener('change', () => {
      network.proxyMode = proxyModeSelect.value === 'custom' ? 'custom' : 'direct';
      saveNetworkSettings(network);
      syncNetworkUI();
    });

    proxyUrlInput.addEventListener('input', () => {
      network.proxyUrl = proxyUrlInput.value.trim();
      saveNetworkSettings(network);
      syncNetworkUI();
    });

    proxyTokenInput.addEventListener('input', () => {
      network.proxyToken = proxyTokenInput.value.trim();
      saveNetworkSettings(network);
    });

    offlineUsernameInput.addEventListener('input', () => {
      offlineUsername = sanitizeOfflineUsername(offlineUsernameInput.value);
      setStoredOfflineUsername(offlineUsernameInput.value);
      syncAllUI();
    });

    storageSignOutBtn.addEventListener('click', () => {
      if (isBusy) return;
      closeSettingsModal();
      if (authMode === 'microsoft') {
        clearSavedMsProfile();
        msProfile = null;
      }
      enteredPlayScreen = false;
      hasProgressActivity = false;
      lastProgress = null;
      launcherError = null;
      syncAllUI();
    });

    clearCacheBtn.addEventListener('click', () => {
      if (isBusy) return;
      void (async () => {
        clearCacheBtn.disabled = true;
        try {
          await options.onClearCache();
        } finally {
          clearCacheBtn.disabled = false;
        }
      })();
    });

    // EULA Modal listeners
    eulaModalCheckbox.addEventListener('change', () => {
      eulaConfirmBtn.disabled = !eulaModalCheckbox.checked;
    });

    eulaConfirmBtn.addEventListener('click', () => {
      if (!eulaModalCheckbox.checked) return;
      const record = acceptEula();
      eulaRecord = record;
      const shouldLaunch = launchAfterEula;
      closeEulaModal();
      syncAllUI();
      if (shouldLaunch) {
        triggerLaunch();
      }
    });

    eulaRevokeBtn.addEventListener('click', () => {
      revokeEula();
      eulaRecord = null;
      eulaNoticeHost.innerHTML = buildEulaNoticeHtml(null);
      eulaModalCheckbox.checked = false;
      eulaConfirmBtn.disabled = true;
      eulaRevokeBtn.classList.add('is-hidden');
      syncAllUI();
    });

    eulaCancelBtn.addEventListener('click', closeEulaModal);
    eulaCloseBtn.addEventListener('click', closeEulaModal);
    eulaBackdrop.addEventListener('click', (ev) => {
      if (ev.target === eulaBackdrop) {
        closeEulaModal();
      }
    });

    const onDocKeydown = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      if (eulaModalOpen) {
        closeEulaModal();
      } else if (guideModalOpen) {
        closeGuideModal();
      } else if (settingsOpen) {
        closeSettingsModal();
      }
    };
    document.addEventListener('keydown', onDocKeydown);
    cleanupKeydown = () => document.removeEventListener('keydown', onDocKeydown);

    syncAllUIImpl = syncAllUI;
    applyProgressImpl = applyProgress;
    resetProgressImpl = resetProgress;
    setEntryStatusTextImpl = (status: string) => {
      entryStatusEl.textContent = status;
    };

    syncAllUI();

    // Restore open modal states across live locale re-mount
    if (settingsOpen) {
      setActiveSettingsTab(activeSettingsTab);
      settingsBackdrop.classList.remove('is-hidden');
    }
    if (eulaModalOpen) {
      populateEulaModal(launchAfterEula);
      eulaBackdrop.classList.remove('is-hidden');
    }
    if (guideModalOpen) {
      guideBackdrop.classList.remove('is-hidden');
    }
    if (hasProgressActivity && lastProgress) {
      applyProgress(lastProgress);
    }
  };

  mount();

  subscribeExtensionStatus((nextStatus) => {
    extStatus = nextStatus;
    syncAllUIImpl();
  });
  onLocaleChange(() => {
    mount();
  });
  void detectExtension(1500);

  return {
    setCacheStats(stats) {
      cacheStats = stats;
      syncAllUIImpl();
    },
    setProgress(progress) {
      applyProgressImpl(progress);
    },
    setBusy(busy) {
      isBusy = busy;
      syncAllUIImpl();
    },
    setError(message) {
      launcherError = message;
      if (message) {
        hasProgressActivity = true;
      }
      syncAllUIImpl();
    },
    setEulaRecord(record) {
      eulaRecord = record;
      syncAllUIImpl();
    },
    setAuthProfile(profile) {
      if (profile?.mode === 'microsoft') {
        msProfile = profile;
        authMode = 'microsoft';
      } else if (profile === null && authMode === 'microsoft') {
        msProfile = null;
        enteredPlayScreen = false;
      }
      syncAllUIImpl();
    },
    resetProgress() {
      resetProgressImpl();
    },
  };
}
