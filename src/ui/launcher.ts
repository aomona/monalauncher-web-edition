import {
  detectBrowserInfo,
  detectExtension,
  EXTENSION_CHROME_STORE_PUBLISHED,
  EXTENSION_CHROME_STORE_URL,
  EXTENSION_DOWNLOAD_URL,
  EXTENSION_FIREFOX_AMO_PUBLISHED,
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
import type { DownloadProgress } from '../mojang/downloader';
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
  getDisabledOptimizationModSlugs,
  getStoredLoader,
  isOptimizationModOverriddenByUser,
  listMods,
  parseModLoader,
  setStoredLoader,
  subscribeModsChange,
  type ModLoaderType,
  type StoredModMeta,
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
  buildProxyOneLiner,
  checkProxyHealth,
  DEFAULT_LOCAL_PROXY_URL,
  detectDefaultProxyPlatform,
  extractLocalProxyPort,
  generateProxyToken,
  isLoopbackProxyUrl,
  type ProxyCommandPlatform,
  type ProxyHealthResult,
  type ProxyQuickMode,
} from './proxyHelper';
import {
  getStoredRenderScale,
  parseRenderScale,
  setRenderScale,
} from './renderScale';
import {
  getStoredThemePreference,
  parseThemePreference,
  resolveTheme,
  setStoredThemePreference,
  type ThemePreference,
} from './theme';
import {
  brandMarkSvg,
  buildPixelAvatarDataUri,
  icoBookOpen,
  icoBox,
  icoCheck,
  icoCopy,
  icoCpu,
  icoGlobe,
  icoLogOut,
  icoMoon,
  icoPackage,
  icoPlay,
  icoServer,
  icoSettings,
  icoSliders,
  icoSparkles,
  icoSun,
  icoX,
} from './icons';
import { showToast } from './toast';
import {
  createModManagerView,
  type ModManagerController,
  type ModManagerStateSnapshot,
  type ModManagerTab,
} from './modManager';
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
type SettingsTab = 'general' | 'performance' | 'multiplayer';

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
    if (raw === '854x480' || raw === '1280x720' || raw === 'auto') return raw;
  } catch {
    // Ignore storage restriction
  }
  return 'auto';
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
  const queryView = queryParams.get('view');
  const queryModTab = queryParams.get('modTab');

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
  let configuredProxyFromQuery = false;
  if (queryServer !== null) {
    network.serverAddress = queryServer.trim();
  }
  if (queryProxy !== null && queryProxy.trim().length > 0) {
    network.proxyMode = 'custom';
    network.proxyUrl = queryProxy.trim();
    configuredProxyFromQuery = true;
  }
  if (queryToken !== null) {
    network.proxyToken = queryToken;
    configuredProxyFromQuery = true;
  }
  if (configuredProxyFromQuery) {
    saveNetworkSettings(network);
    try {
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('proxy');
      cleanUrl.searchParams.delete('token');
      window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    } catch {
      // Ignore history restriction
    }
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
  let modsViewOpen = enteredPlayScreen && queryView === 'mods';
  let savedModManagerState: Partial<ModManagerStateSnapshot> = {
    tab: queryModTab === 'browse' ? 'browse' : 'installed',
  };
  let modManagerRef: ModManagerController | null = null;
  let cachedUserMods: StoredModMeta[] = [];
  let userModsLoaded = false;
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
  let proxyPlatform: ProxyCommandPlatform = detectDefaultProxyPlatform();
  let proxyQuickMode: ProxyQuickMode =
    network.proxyUrl && !isLoopbackProxyUrl(network.proxyUrl) ? 'tunnel' : 'local';
  let proxyHealth: ProxyHealthResult | { status: 'idle' } | { status: 'checking' } = {
    status: 'idle',
  };
  let proxyCheckAbort: AbortController | null = null;
  let proxyPollTimer: number | null = null;
  let proxyPollAttempts = 0;

  const stopProxyPolling = (): void => {
    if (proxyPollTimer !== null) {
      window.clearTimeout(proxyPollTimer);
      proxyPollTimer = null;
    }
    proxyPollAttempts = 0;
    proxyCheckAbort?.abort();
    proxyCheckAbort = null;
  };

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
        '認証コードを準備中...',
        'Preparing verification code...',
      );
      syncAllUIImpl();

      try {
        const dc = await requestMicrosoftDeviceCode(DEFAULT_MS_CLIENT_ID, msAuthAbort.signal);
        activeDeviceCode = dc;
        msAuthStatusText = L(
          `${dc.verificationUri} で確認コードを入力してください`,
          `Enter the code at ${dc.verificationUri}`,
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
    if (modManagerRef) {
      savedModManagerState = modManagerRef.getState();
      modManagerRef.dispose();
      modManagerRef = null;
    }
    cleanupKeydown?.();
    cleanupKeydown = null;
    stopProxyPolling();

    const browserInfo = detectBrowserInfo();
    const hasChromeStore = EXTENSION_CHROME_STORE_PUBLISHED && Boolean(EXTENSION_CHROME_STORE_URL);
    const hasFirefoxAmo = EXTENSION_FIREFOX_AMO_PUBLISHED && Boolean(EXTENSION_FIREFOX_AMO_URL);
    const firefoxAmoUrl = isEnglish()
      ? EXTENSION_FIREFOX_AMO_URL.replace('/ja/', '/en-US/')
      : EXTENSION_FIREFOX_AMO_URL;
    const langToggleLabel = isEnglish() ? '日本語' : 'English';

    const renderPrimaryExtCtaHtml = (idAttr: string): string => {
      if (browserInfo.family === 'firefox' || browserInfo.isAndroid) {
        if (hasFirefoxAmo) {
          return `<a
            ${idAttr}
            href="${escapeHtml(firefoxAmoUrl)}"
            target="_blank"
            rel="noopener noreferrer"
            class="ml-btn ml-btn-primary ml-btn-sm"
          >
            ${L('Firefox Add-ons で追加', 'Add from Firefox Add-ons')} &#8599;
          </a>`;
        }
        return `<a
          ${idAttr}
          href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
          download="monalauncher-web-helper-firefox.zip"
          class="ml-btn ml-btn-primary ml-btn-sm"
        >
          ${L('Firefox 版 ZIP をダウンロード', 'Download Firefox ZIP')}
        </a>`;
      }
      if (hasChromeStore) {
        return `<a
          ${idAttr}
          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary ml-btn-sm"
        >
          ${L('Chrome Web Store で追加', 'Add from Chrome Web Store')} &#8599;
        </a>`;
      }
      return `<a
        ${idAttr}
        href="${EXTENSION_DOWNLOAD_URL}"
        download="monalauncher-web-helper.zip"
        class="ml-btn ml-btn-primary ml-btn-sm"
      >
        ${L('拡張機能 ZIP をダウンロード', 'Download Extension ZIP')}
      </a>`;
    };

    const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
    const settingsShortcutLabel = isMac ? '⌘,' : 'Ctrl+,';
    const renderThemeIconHtml = (): string =>
      resolveTheme(themePref) === 'dark' ? icoSun(15) : icoMoon(15);

    root.innerHTML = `
      <div id="ml-entry-view" class="ml-entry-wrap">
        <div id="ml-onboarding-inline" class="ml-onboarding-shell is-hidden"></div>

        <div id="ml-entry-classic" class="ml-entry-panel">
          <header class="ml-entry-header">
            <div class="ml-brand-title-row" style="justify-content:space-between;">
              <div class="ml-brand-title-row">
                ${brandMarkSvg(22)}
                <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
              </div>
              <div style="display:flex;align-items:center;gap:4px;">
                <button
                  id="ml-entry-theme-btn"
                  type="button"
                  class="ml-btn ml-btn-subtle ml-btn-icon"
                  title="${L('テーマを切り替え', 'Toggle theme')}"
                  aria-label="${L('テーマを切り替え', 'Toggle theme')}"
                >
                  ${renderThemeIconHtml()}
                </button>
                <button
                  id="ml-entry-lang-btn"
                  type="button"
                  class="ml-btn ml-btn-subtle ml-btn-sm"
                  title="Switch language / 言語を切り替え"
                  aria-label="Switch language"
                >
                  ${icoGlobe(14)}
                  <span>${langToggleLabel}</span>
                </button>
              </div>
            </div>
            <p class="ml-muted" style="margin:0;">
              ${L(
                'ブラウザで Minecraft: Java Edition 26.4 をプレイ',
                'Play Minecraft: Java Edition 26.4 in your browser',
              )}
            </p>
          </header>

          <section id="ml-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
            <div class="ml-ext-gate-head">
              <h2 class="ml-ext-gate-title">${L('拡張機能（MonaLauncher Web Helper）が必要です', 'Extension Required (MonaLauncher Web Helper)')}</h2>
              <span class="ml-badge ml-badge-warning">${L('必須', 'Required')}</span>
            </div>
            <div class="ml-ext-gate-actions">
              ${renderPrimaryExtCtaHtml('id="ml-ext-download-btn"')}
              <button id="ml-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                ${L('再確認', 'Recheck')}
              </button>
              <button id="ml-ext-gate-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
                ${L('導入手順', 'Setup Guide')}
              </button>
            </div>
          </section>

          <div id="ml-entry-ext-row" class="ml-ext-status-row is-hidden">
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
              <span id="ml-entry-ms-label">${L('Microsoft でログイン', 'Sign in with Microsoft')}</span>
            </button>

            <button id="ml-entry-demo-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${L('デモでプレイ', 'Play Demo')}
            </button>
          </div>

          <div id="ml-entry-device-box" class="ml-device-panel is-hidden">
            <div class="ml-device-code-row">
              <div>
                <div class="ml-caption">${L('確認コード', 'Verification Code')}</div>
                <div id="ml-entry-user-code" class="ml-device-code"></div>
              </div>
              <button id="ml-entry-copy-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                <span class="ml-ico-swap" id="ml-entry-copy-swap">
                  ${icoCopy(14).replace('class="ml-ico"', 'class="ml-ico ml-ico-default"')}
                  ${icoCheck(14).replace('class="ml-ico"', 'class="ml-ico ml-ico-alt"')}
                </span>
                <span id="ml-entry-copy-label">${L('コードをコピー', 'Copy Code')}</span>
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
                '非公式ランチャー（Mojang AB / Microsoft 非提携）',
                'Unofficial launcher (not affiliated with Mojang AB or Microsoft)',
              )}
            </p>
            <div style="display:flex;gap:14px;flex-wrap:wrap;">
              <button id="ml-entry-guide-btn" type="button" class="ml-link-btn ml-caption">${L('ガイド', 'Guide')}</button>
              <button id="ml-entry-eula-btn" type="button" class="ml-link-btn ml-caption">EULA</button>
              <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">${L('プライバシー', 'Privacy')}</a>
            </div>
          </footer>
        </div>
      </div>

      <div id="ml-main-view" class="ml-main-shell is-hidden">
        <div class="ml-main-card">
          <header class="ml-topbar">
            <div class="ml-brand-block">
              <div class="ml-brand-title-row">
                ${brandMarkSvg(22)}
                <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
                <span class="ml-badge ml-mono ml-tabular">26.4</span>
                <span id="ml-main-ext-badge" class="ml-badge ml-badge-warning ml-mono is-hidden">${L('拡張機能未導入', 'Ext Missing')}</span>
              </div>
            </div>
            <div class="ml-account-bar">
              <button
                id="ml-main-theme-btn"
                type="button"
                class="ml-btn ml-btn-subtle ml-btn-icon"
                title="${L('テーマを切り替え', 'Toggle theme')}"
                aria-label="${L('テーマを切り替え', 'Toggle theme')}"
              >
                ${renderThemeIconHtml()}
              </button>
              <button
                id="ml-main-lang-btn"
                type="button"
                class="ml-btn ml-btn-subtle ml-btn-sm"
                title="Switch language / 言語を切り替え"
                aria-label="Switch language"
              >
                ${icoGlobe(14)}
                <span>${langToggleLabel}</span>
              </button>
              <button
                id="ml-guide-btn"
                type="button"
                class="ml-btn ml-btn-subtle ml-btn-sm"
                title="${L('使い方ガイド', 'Usage Guide')}"
              >
                ${icoBookOpen(14)}
                <span>${L('ガイド', 'Guide')}</span>
              </button>
              <span id="ml-account-pill" class="ml-account-pill">
                <img id="ml-account-avatar" class="ml-account-avatar" width="22" height="22" alt="" />
                <span id="ml-account-badge"></span>
                <span class="ml-account-dot" aria-hidden="true"></span>
              </span>
              <button
                id="ml-switch-account-btn"
                type="button"
                class="ml-btn ml-btn-subtle ml-btn-sm"
              >
                ${icoLogOut(14)}
                <span id="ml-switch-account-label">${L('切替', 'Switch')}</span>
              </button>
            </div>
          </header>

          <section id="ml-main-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
            <div class="ml-ext-gate-head">
              <h2 class="ml-ext-gate-title">${L('拡張機能（MonaLauncher Web Helper）が必要です', 'Extension Required (MonaLauncher Web Helper)')}</h2>
              <span class="ml-badge ml-badge-warning">${L('必須', 'Required')}</span>
            </div>
            <div class="ml-ext-gate-actions">
              ${renderPrimaryExtCtaHtml('')}
              <button id="ml-main-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                ${L('再確認', 'Recheck')}
              </button>
              <button id="ml-main-ext-gate-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
                ${L('導入手順', 'Setup Guide')}
              </button>
            </div>
          </section>

          <section class="ml-section" aria-labelledby="ml-edition-heading">
            <h2 id="ml-edition-heading" class="ml-section-title">${L('起動構成', 'Launch Profile')}</h2>
            <div class="ml-row-list" role="radiogroup" aria-labelledby="ml-edition-heading">
              <label class="ml-edition-row" data-edition-row="fabric">
                <input type="radio" name="ml-edition" value="fabric" />
                <span class="ml-radio-dot" aria-hidden="true"></span>
                <div class="ml-edition-body">
                  <div class="ml-edition-title-line">
                    ${icoSparkles(14)}
                    <span>Fabric</span>
                    <span class="ml-badge ml-badge-success">${L('推奨', 'Recommended')}</span>
                  </div>
                  <div id="ml-fabric-mods-summary" class="ml-muted">
                    ${L('Fabric 0.20.1 · 軽量化 Mod 自動適用', 'Fabric 0.20.1 · Auto optimization mods')}
                  </div>
                </div>
              </label>

              <label class="ml-edition-row" data-edition-row="vanilla">
                <input type="radio" name="ml-edition" value="vanilla" />
                <span class="ml-radio-dot" aria-hidden="true"></span>
                <div class="ml-edition-body">
                  <div class="ml-edition-title-line">
                    ${icoBox(14)}
                    <span>Vanilla</span>
                  </div>
                  <div class="ml-muted">
                    ${L('公式バニラ（Mod なし）', 'Official Vanilla (No mods)')}
                  </div>
                </div>
              </label>
            </div>
          </section>

          <div class="ml-quick-strip">
            <div class="ml-quick-chips">
              <button id="ml-chip-graphics" type="button" class="ml-quick-chip" title="${L('パフォーマンス設定を開く', 'Open Performance settings')}">
                ${icoCpu(13)}
                <span id="ml-chip-graphics-text">WebGPU</span>
              </button>
              <button id="ml-chip-res" type="button" class="ml-quick-chip" title="${L('画面解像度を変更', 'Change resolution')}">
                ${icoSliders(13)}
                <span id="ml-chip-res-text">Auto Viewport</span>
              </button>
              <button id="ml-chip-server" type="button" class="ml-quick-chip" title="${L('マルチプレイ設定を開く', 'Open Multiplayer settings')}">
                ${icoServer(13)}
                <span id="ml-chip-server-text"></span>
              </button>
            </div>
            <span id="ml-cache-pill" class="ml-caption ml-mono ml-tabular"></span>
          </div>

          <div id="ml-mp-demo-line" class="ml-notice ml-notice-warning is-hidden">
            ${L(
              'デモモードではマルチプレイを利用できません（Microsoft ログインが必要です）。',
              'Multiplayer is unavailable in Demo mode (Microsoft sign-in required).',
            )}
          </div>

          <div class="ml-play-bar">
            <div class="ml-play-buttons">
              <button id="ml-play-btn" type="button" class="ml-btn ml-btn-primary ml-play-cta">
                <span id="ml-play-btn-icon">${icoPlay(15)}</span>
                <span id="ml-play-btn-label">${L('プレイ', 'Play')}</span>
              </button>
              <button id="ml-mods-btn" type="button" class="ml-btn ml-btn-secondary" style="min-height:42px;">
                ${icoPackage(15)}
                <span>${L('Mod 管理', 'Mods')}</span>
                <span id="ml-mods-btn-count" class="ml-btn-count-pill is-hidden"></span>
              </button>
              <button id="ml-settings-btn" type="button" class="ml-btn ml-btn-secondary" style="min-height:42px;">
                ${icoSettings(15)}
                <span>${L('設定', 'Settings')}</span>
                <span class="ml-kbd-hint">${settingsShortcutLabel}</span>
              </button>
            </div>
          </div>

          <section id="ml-progress-section" class="ml-progress-section is-hidden" aria-label="Download Progress">
            <div class="ml-progress-meta">
              <span id="ml-progress-file" class="ml-muted ml-mono ml-progress-file">${L('待機中...', 'Idle...')}</span>
              <div class="ml-progress-right">
                <span id="ml-progress-numbers" class="ml-caption ml-mono ml-tabular">0%</span>
                <button id="ml-abort-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
                  ${L('中止', 'Cancel')}
                </button>
              </div>
            </div>

            <div class="ml-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
              <div id="ml-progress-fill" class="ml-progress-fill" style="width:0%"></div>
            </div>

            <div id="ml-launcher-error" class="ml-notice ml-notice-error is-hidden"></div>
          </section>
        </div>

        <footer class="ml-main-footer">
          <span class="ml-caption">
            ${L(
              '非公式ランチャー（Mojang AB / Microsoft 非提携）',
              'Unofficial launcher (not affiliated with Mojang AB or Microsoft)',
            )}
          </span>
          <div style="display:flex;gap:14px;flex-wrap:wrap;">
            <button id="ml-main-eula-btn" type="button" class="ml-link-btn ml-caption">EULA</button>
            <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">${L('プライバシー', 'Privacy')}</a>
          </div>
        </footer>
      </div>

      <div id="ml-mods-view" class="is-hidden"></div>

      <!-- Settings Dialog -->
      <div id="ml-settings-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-settings-title">
        <div class="ml-dialog">
          <header class="ml-dialog-header">
            <h2 id="ml-settings-title" class="ml-dialog-title">${L('設定', 'Settings')}</h2>
            <button id="ml-settings-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('閉じる', 'Close')}">
              ${icoX(16)}
            </button>
          </header>

          <div class="ml-tabs" role="tablist" aria-label="Settings Categories">
            <button type="button" class="ml-tab-btn is-active" data-tab="general">${L('一般', 'General')}</button>
            <button type="button" class="ml-tab-btn" data-tab="performance">${L('パフォーマンス', 'Performance')}</button>
            <button type="button" class="ml-tab-btn" data-tab="multiplayer">${L('マルチプレイ', 'Multiplayer')}</button>
          </div>

          <div class="ml-dialog-body">
            <div id="ml-tab-general" class="ml-setting-list">
              <div class="ml-setting-row">
                <div class="ml-setting-label">${L('言語 / Language', 'Language')}</div>
                <div class="ml-setting-control">
                  <select id="ml-lang-select" class="ml-select">
                    <option value="ja">日本語</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div class="ml-setting-label">${L('外観テーマ', 'Theme')}</div>
                <div class="ml-setting-control">
                  <select id="ml-theme-select" class="ml-select">
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                  </select>
                </div>
              </div>

              <div class="ml-setting-row">
                <div class="ml-setting-label">${L('画面解像度', 'Resolution')}</div>
                <div class="ml-setting-control">
                  <select id="ml-resolution-select" class="ml-select">
                    <option value="auto">Auto Viewport</option>
                    <option value="1280x720">1280 &times; 720</option>
                    <option value="854x480">854 &times; 480</option>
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
                    ${L('確認', 'View')}
                  </button>
                </div>
              </div>

              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('キャッシュ', 'Cache')}</div>
                  <div id="ml-storage-cache-info" class="ml-muted ml-mono"></div>
                </div>
                <div>
                  <button id="ml-clear-cache-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm">
                    ${L('削除', 'Clear')}
                  </button>
                </div>
              </div>
            </div>

            <div id="ml-tab-performance" class="ml-setting-list is-hidden">
              <div class="ml-setting-row">
                <div>
                  <div class="ml-setting-label">${L('描画スケール', 'Render Scale')}</div>
                  <div class="ml-muted">${L('FPS 優先時は 1.0x', 'Choose 1.0x for higher FPS')}</div>
                </div>
                <div class="ml-setting-control">
                  <select id="ml-scale-select" class="ml-select">
                    <option value="auto">${L('Auto (PC最大2x / モバイル1x)', 'Auto (2x Desktop / 1x Mobile)')}</option>
                    <option value="1.5">${L('1.5x (バランス)', '1.5x (Balanced)')}</option>
                    <option value="1">${L('1.0x (高FPS)', '1.0x (High FPS)')}</option>
                    <option value="0.75">${L('0.75x (軽量 / モバイル向け)', '0.75x (Performance / Mobile)')}</option>
                  </select>
                </div>
              </div>

              <details class="ml-onboarding-details" style="margin-top:8px;">
                <summary>${L('詳細設定（開発者向け）', 'Advanced (Developer)')}</summary>
                <div class="ml-onboarding-details-body" style="display:flex;flex-direction:column;gap:4px;">
                  <div class="ml-setting-row">
                    <div class="ml-setting-label">${L('描画バックエンド', 'Graphics Backend')}</div>
                    <div class="ml-setting-control">
                      <select id="ml-graphics-select" class="ml-select">
                        <option value="auto">${L('Auto (WebGPU 優先)', 'Auto (Prefer WebGPU)')}</option>
                        <option value="webgpu">WebGPU${isWebGpuSupported() ? '' : L(' (未対応)', ' (Unsupported)')}</option>
                        <option value="webgl2">WebGL2</option>
                      </select>
                    </div>
                  </div>

                  <div class="ml-setting-row">
                    <div class="ml-setting-label">${L('実行スレッド', 'Execution Thread')}</div>
                    <div class="ml-setting-control">
                      <select id="ml-worker-select" class="ml-select">
                        <option value="auto">${L('Auto (Worker 優先)', 'Auto (Prefer Worker)')}</option>
                        <option value="worker">Dedicated Worker${isGameWorkerSupported() ? '' : L(' (未対応)', ' (Unsupported)')}</option>
                        <option value="main">Main Thread</option>
                      </select>
                    </div>
                  </div>

                  <div class="ml-setting-row is-stacked">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <div class="ml-setting-label">${L('Fabric 軽量化 Mod', 'Fabric Optimization Mods')}</div>
                      <button id="ml-settings-open-mods-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                        ${icoPackage(13)}
                        <span>${L('Mod マネージャーで管理', 'Manage in Mod Manager')}</span>
                      </button>
                    </div>
                    <div class="ml-kv-list">
                      ${OPTIMIZATION_MOD_SPECS.map(
                        (m) => `
                        <div class="ml-kv-row">
                          <strong>${escapeHtml(m.name)}</strong>
                          <span class="ml-muted">${escapeHtml(getOptimizationModDescription(m))}</span>
                        </div>
                      `,
                      ).join('')}
                    </div>
                  </div>
                </div>
              </details>
            </div>

            <div id="ml-tab-multiplayer" class="ml-setting-list is-hidden">
              <div class="ml-setting-row is-stacked">
                <div class="ml-setting-label">${L('ダイレクト接続サーバー (任意)', 'Direct Connect Server (Optional)')}</div>
                <input
                  id="ml-server-address"
                  type="text"
                  class="ml-input ml-mono"
                  placeholder="${L('例: play.example.com / wss://play.example.com/mc-ws', 'e.g. play.example.com or wss://play.example.com/mc-ws')}"
                  autocomplete="off"
                />
              </div>

              <div class="ml-setting-row">
                <div class="ml-setting-label">${L('接続方式', 'Connection')}</div>
                <div class="ml-setting-control">
                  <select id="ml-proxy-mode" class="ml-select">
                    <option value="direct">${L('直接 WebSocket (推奨)', 'Direct WebSocket (Recommended)')}</option>
                    <option value="custom">${L('カスタムプロキシ (WS↔TCP)', 'Custom Proxy (WS↔TCP)')}</option>
                  </select>
                </div>
              </div>

              <div id="ml-proxy-quickstart" class="ml-proxy-quickstart is-hidden">
                <div class="ml-proxy-qs-head">
                  <div class="ml-proxy-qs-title">${L('ワンコマンドで起動', 'One-Command Setup')}</div>
                  <div class="ml-proxy-seg" role="group" aria-label="${L('プロキシ公開範囲', 'Proxy visibility')}">
                    <button
                      type="button"
                      class="ml-proxy-seg-btn"
                      data-proxy-mode-tab="local"
                    >${L('ローカル', 'Local')}</button>
                    <button
                      type="button"
                      class="ml-proxy-seg-btn"
                      data-proxy-mode-tab="tunnel"
                    >${L('外部公開 (--tunnel)', 'Public (--tunnel)')}</button>
                  </div>
                </div>

                <div class="ml-proxy-plat-row" role="tablist" aria-label="${L('実行環境', 'Platform')}">
                  <button type="button" class="ml-proxy-plat-btn" role="tab" data-proxy-plat="unix">macOS / Linux</button>
                  <button type="button" class="ml-proxy-plat-btn" role="tab" data-proxy-plat="windows">Windows</button>
                  <button type="button" class="ml-proxy-plat-btn" role="tab" data-proxy-plat="npx">npx</button>
                </div>

                <div class="ml-proxy-cmd-box">
                  <code id="ml-proxy-cmd-code" class="ml-proxy-cmd-code"></code>
                  <button
                    id="ml-proxy-cmd-copy"
                    type="button"
                    class="ml-btn ml-btn-secondary ml-btn-sm ml-proxy-cmd-copy"
                    aria-label="${L('コマンドをコピー', 'Copy command')}"
                  >
                    <span class="ml-ico-swap" id="ml-proxy-copy-swap">
                      ${icoCopy(14).replace('class="ml-ico"', 'class="ml-ico ml-ico-default"')}
                      ${icoCheck(14).replace('class="ml-ico"', 'class="ml-ico ml-ico-alt"')}
                    </span>
                    <span id="ml-proxy-copy-label">${L('コピー', 'Copy')}</span>
                  </button>
                </div>

                <div id="ml-proxy-cmd-hint" class="ml-proxy-cmd-hint"></div>
              </div>

              <div id="ml-proxy-url-row" class="ml-setting-row is-stacked is-hidden">
                <div class="ml-setting-label">${L('プロキシ URL', 'Proxy URL')}</div>
                <div class="ml-input-with-action">
                  <input
                    id="ml-proxy-url"
                    type="text"
                    class="ml-input ml-mono"
                    placeholder="ws://127.0.0.1:25566/mc-tcp"
                    autocomplete="off"
                  />
                  <button
                    id="ml-proxy-test-btn"
                    type="button"
                    class="ml-btn ml-btn-secondary ml-btn-sm"
                  >${L('接続確認', 'Test')}</button>
                </div>
                <output id="ml-proxy-status" class="ml-proxy-status is-hidden" aria-live="polite"></output>
              </div>

              <div id="ml-proxy-token-row" class="ml-setting-row is-stacked is-hidden">
                <div class="ml-setting-label">${L('プロキシトークン (任意)', 'Proxy Token (Optional)')}</div>
                <div class="ml-input-with-action">
                  <input
                    id="ml-proxy-token"
                    type="password"
                    class="ml-input ml-mono"
                    autocomplete="off"
                  />
                  <button
                    id="ml-proxy-token-gen-btn"
                    type="button"
                    class="ml-btn ml-btn-secondary ml-btn-sm"
                  >${L('生成', 'Generate')}</button>
                </div>
              </div>

              <div id="ml-offline-row" class="ml-setting-row is-stacked ${authMode === 'offline' ? '' : 'is-hidden'}">
                <div class="ml-setting-label">${L('オフラインプレイヤー名', 'Offline Player Name')}</div>
                <input
                  id="ml-offline-username"
                  type="text"
                  maxlength="16"
                  class="ml-input ml-mono"
                  autocomplete="off"
                />
              </div>

              <details class="ml-onboarding-details" style="margin-top:8px;">
                <summary>${L('サーバー管理者向け', 'For Server Admins')}</summary>
                <div class="ml-onboarding-details-body">
                  <div class="ml-setting-row" style="border:none;padding:4px 0;">
                    <div>
                      <div class="ml-setting-label">WebSocket Server Mod (Fabric 26.4)</div>
                      <div class="ml-muted">${L('サーバーの mods フォルダに入れるだけで WS 接続に対応します。', 'Drop into server mods folder to enable WebSocket connections.')}</div>
                    </div>
                    <a
                      id="ml-server-mod-download"
                      href="/monalauncher-ws-server-fabric-26.4.jar"
                      download="monalauncher-ws-server-fabric-26.4.jar"
                      class="ml-btn ml-btn-secondary ml-btn-sm"
                    >
                      Server Mod JAR
                    </a>
                  </div>
                  <div class="ml-setting-row" style="border:none;padding:4px 0;">
                    <div>
                      <div class="ml-setting-label">WebSocket Plugin (Calcite)</div>
                      <div class="ml-muted">${L('plugins/ へ配置し calcite.properties の trusted-plugins=monalauncher-ws を設定します。', 'Place in plugins/ and add trusted-plugins=monalauncher-ws to calcite.properties.')}</div>
                    </div>
                    <a
                      id="ml-calcite-plugin-download"
                      href="/monalauncher-ws-calcite.calcite"
                      download="monalauncher-ws.calcite"
                      class="ml-btn ml-btn-secondary ml-btn-sm"
                    >
                      Calcite Plugin
                    </a>
                  </div>
                </div>
              </details>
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
            <h2 id="ml-eula-dialog-title" class="ml-dialog-title">Minecraft EULA</h2>
            <button id="ml-eula-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('閉じる', 'Close')}">
              ${icoX(16)}
            </button>
          </header>

          <div class="ml-dialog-body">
            <div id="ml-eula-notice-host" style="display:flex;flex-direction:column;gap:12px;"></div>
            <label class="ml-checkbox-row" for="ml-eula-modal-checkbox">
              <input id="ml-eula-modal-checkbox" class="ml-checkbox" type="checkbox" />
              <span>
                ${L(
                  '<strong>Minecraft EULA</strong> および <strong>Usage Guidelines</strong> に同意します。',
                  'I agree to the <strong>Minecraft EULA</strong> and <strong>Usage Guidelines</strong>.',
                )}
              </span>
            </label>
          </div>

          <footer class="ml-dialog-footer">
            <button id="ml-eula-revoke-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
              ${L('取り消し', 'Revoke')}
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
            <h2 id="ml-guide-dialog-title" class="ml-dialog-title">${L('ガイド', 'Guide')}</h2>
            <button id="ml-guide-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('閉じる', 'Close')}">
              ${icoX(16)}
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
    const entryThemeBtn = root.querySelector<HTMLButtonElement>('#ml-entry-theme-btn')!;
    const entryLangBtn = root.querySelector<HTMLButtonElement>('#ml-entry-lang-btn')!;
    const extGateEl = root.querySelector<HTMLElement>('#ml-ext-gate')!;
    const extRecheckBtn = root.querySelector<HTMLButtonElement>('#ml-ext-recheck-btn')!;
    const extGateGuideBtn = root.querySelector<HTMLButtonElement>('#ml-ext-gate-guide-btn')!;
    const entryExtRow = root.querySelector<HTMLElement>('#ml-entry-ext-row')!;
    const entryMsBtn = root.querySelector<HTMLButtonElement>('#ml-entry-ms-btn')!;
    const entryMsLabel = root.querySelector<HTMLElement>('#ml-entry-ms-label')!;
    const entryDemoBtn = root.querySelector<HTMLButtonElement>('#ml-entry-demo-btn')!;
    const entryDeviceBox = root.querySelector<HTMLElement>('#ml-entry-device-box')!;
    const entryUserCodeEl = root.querySelector<HTMLElement>('#ml-entry-user-code')!;
    const entryCopyBtn = root.querySelector<HTMLButtonElement>('#ml-entry-copy-btn')!;
    const entryCopySwap = root.querySelector<HTMLElement>('#ml-entry-copy-swap')!;
    const entryCopyLabel = root.querySelector<HTMLElement>('#ml-entry-copy-label')!;
    const entryVerifyLink = root.querySelector<HTMLAnchorElement>('#ml-entry-verify-link')!;
    const entryCancelBtn = root.querySelector<HTMLButtonElement>('#ml-entry-cancel-btn')!;
    const entryStatusEl = root.querySelector<HTMLElement>('#ml-entry-status')!;
    const entryErrorEl = root.querySelector<HTMLElement>('#ml-entry-error')!;
    const entryGuideBtn = root.querySelector<HTMLButtonElement>('#ml-entry-guide-btn')!;
    const entryEulaBtn = root.querySelector<HTMLButtonElement>('#ml-entry-eula-btn')!;

    // Stage 2 elements
    const mainView = root.querySelector<HTMLElement>('#ml-main-view')!;
    const modsViewEl = root.querySelector<HTMLElement>('#ml-mods-view')!;
    const mainThemeBtn = root.querySelector<HTMLButtonElement>('#ml-main-theme-btn')!;
    const mainLangBtn = root.querySelector<HTMLButtonElement>('#ml-main-lang-btn')!;
    const mainExtBadge = root.querySelector<HTMLElement>('#ml-main-ext-badge')!;
    const mainExtGateEl = root.querySelector<HTMLElement>('#ml-main-ext-gate')!;
    const mainExtRecheckBtn = root.querySelector<HTMLButtonElement>('#ml-main-ext-recheck-btn')!;
    const mainExtGateGuideBtn = root.querySelector<HTMLButtonElement>('#ml-main-ext-gate-guide-btn')!;
    const mainGuideBtn = root.querySelector<HTMLButtonElement>('#ml-guide-btn')!;
    const mainEulaBtn = root.querySelector<HTMLButtonElement>('#ml-main-eula-btn')!;
    const accountPillEl = root.querySelector<HTMLElement>('#ml-account-pill')!;
    const accountAvatarEl = root.querySelector<HTMLImageElement>('#ml-account-avatar')!;
    const accountBadgeEl = root.querySelector<HTMLElement>('#ml-account-badge')!;
    const switchAccountBtn = root.querySelector<HTMLButtonElement>('#ml-switch-account-btn')!;
    const switchAccountLabel = root.querySelector<HTMLElement>('#ml-switch-account-label')!;
    const editionRows = root.querySelectorAll<HTMLElement>('[data-edition-row]');
    const editionRadios = root.querySelectorAll<HTMLInputElement>('input[name="ml-edition"]');
    const fabricModsSummaryEl = root.querySelector<HTMLElement>('#ml-fabric-mods-summary')!;
    const chipGraphicsBtn = root.querySelector<HTMLButtonElement>('#ml-chip-graphics')!;
    const chipGraphicsText = root.querySelector<HTMLElement>('#ml-chip-graphics-text')!;
    const chipResBtn = root.querySelector<HTMLButtonElement>('#ml-chip-res')!;
    const chipResText = root.querySelector<HTMLElement>('#ml-chip-res-text')!;
    const chipServerBtn = root.querySelector<HTMLButtonElement>('#ml-chip-server')!;
    const chipServerText = root.querySelector<HTMLElement>('#ml-chip-server-text')!;
    const mpDemoLine = root.querySelector<HTMLElement>('#ml-mp-demo-line')!;
    const playBtn = root.querySelector<HTMLButtonElement>('#ml-play-btn')!;
    const playBtnIcon = root.querySelector<HTMLElement>('#ml-play-btn-icon')!;
    const playBtnLabel = root.querySelector<HTMLElement>('#ml-play-btn-label')!;
    const modsBtn = root.querySelector<HTMLButtonElement>('#ml-mods-btn')!;
    const modsBtnCountEl = root.querySelector<HTMLElement>('#ml-mods-btn-count')!;
    const settingsBtn = root.querySelector<HTMLButtonElement>('#ml-settings-btn')!;
    const settingsOpenModsBtn = root.querySelector<HTMLButtonElement>('#ml-settings-open-mods-btn')!;
    const cachePillEl = root.querySelector<HTMLElement>('#ml-cache-pill')!;

    // Progress elements
    const progressSection = root.querySelector<HTMLElement>('#ml-progress-section')!;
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
    };

    const langSelect = root.querySelector<HTMLSelectElement>('#ml-lang-select')!;
    const themeSelect = root.querySelector<HTMLSelectElement>('#ml-theme-select')!;
    const resolutionSelect = root.querySelector<HTMLSelectElement>('#ml-resolution-select')!;
    const settingsEulaStatusEl = root.querySelector<HTMLElement>('#ml-settings-eula-status')!;
    const settingsEulaBtn = root.querySelector<HTMLButtonElement>('#ml-settings-eula-btn')!;
    const storageCacheInfoEl = root.querySelector<HTMLElement>('#ml-storage-cache-info')!;
    const clearCacheBtn = root.querySelector<HTMLButtonElement>('#ml-clear-cache-btn')!;

    const graphicsSelect = root.querySelector<HTMLSelectElement>('#ml-graphics-select')!;
    const workerSelect = root.querySelector<HTMLSelectElement>('#ml-worker-select')!;
    const scaleSelect = root.querySelector<HTMLSelectElement>('#ml-scale-select')!;

    const serverAddrInput = root.querySelector<HTMLInputElement>('#ml-server-address')!;
    const proxyModeSelect = root.querySelector<HTMLSelectElement>('#ml-proxy-mode')!;
    const proxyQuickstartEl = root.querySelector<HTMLElement>('#ml-proxy-quickstart')!;
    const proxyModeTabBtns = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[data-proxy-mode-tab]'),
    );
    const proxyPlatBtns = Array.from(
      root.querySelectorAll<HTMLButtonElement>('[data-proxy-plat]'),
    );
    const proxyCmdCodeEl = root.querySelector<HTMLElement>('#ml-proxy-cmd-code')!;
    const proxyCmdCopyBtn = root.querySelector<HTMLButtonElement>('#ml-proxy-cmd-copy')!;
    const proxyCopySwap = root.querySelector<HTMLElement>('#ml-proxy-copy-swap')!;
    const proxyCopyLabel = root.querySelector<HTMLElement>('#ml-proxy-copy-label')!;
    const proxyCmdHintEl = root.querySelector<HTMLElement>('#ml-proxy-cmd-hint')!;
    const proxyUrlRow = root.querySelector<HTMLElement>('#ml-proxy-url-row')!;
    const proxyTokenRow = root.querySelector<HTMLElement>('#ml-proxy-token-row')!;
    const proxyUrlInput = root.querySelector<HTMLInputElement>('#ml-proxy-url')!;
    const proxyTestBtn = root.querySelector<HTMLButtonElement>('#ml-proxy-test-btn')!;
    const proxyStatusEl = root.querySelector<HTMLElement>('#ml-proxy-status')!;
    const proxyTokenInput = root.querySelector<HTMLInputElement>('#ml-proxy-token')!;
    const proxyTokenGenBtn = root.querySelector<HTMLButtonElement>('#ml-proxy-token-gen-btn')!;
    const offlineUsernameInput = root.querySelector<HTMLInputElement>('#ml-offline-username')!;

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

    const syncCacheAndNotices = (): void => {
      const totalEstimateBytes =
        VANILLA_FULL_ESTIMATE_BYTES +
        (loader === 'fabric'
          ? FABRIC_LOADER_ESTIMATE_BYTES + OPTIMIZATION_PACK_ESTIMATE_BYTES
          : 0);
      const totalMb = Math.round(totalEstimateBytes / (1024 * 1024));

      if (cacheStats.totalBytes > 0) {
        cachePillEl.textContent = L(
          `キャッシュ済み ${formatBytes(cacheStats.totalBytes)}`,
          `Cached ${formatBytes(cacheStats.totalBytes)}`,
        );
      } else {
        cachePillEl.textContent = L(
          `初回約 ${totalMb} MB ダウンロード`,
          `~${totalMb} MB initial download`,
        );
      }

      storageCacheInfoEl.textContent =
        cacheStats.fileCount > 0
          ? L(
              `${cacheStats.fileCount.toLocaleString()} 件 · ${formatBytes(cacheStats.totalBytes)} (${getActiveCacheBackend()})`,
              `${cacheStats.fileCount.toLocaleString()} files · ${formatBytes(cacheStats.totalBytes)} (${getActiveCacheBackend()})`,
            )
          : L(`0 件 (${getActiveCacheBackend()})`, `0 files (${getActiveCacheBackend()})`);

      mpDemoLine.classList.toggle(
        'is-hidden',
        !(authMode === 'demo' && network.serverAddress.trim().length > 0),
      );
    };

    const getCurrentProxyCommand = (): string =>
      buildProxyOneLiner({
        platform: proxyPlatform,
        mode: proxyQuickMode,
        origin: window.location.origin,
        token: network.proxyToken,
        port: extractLocalProxyPort(network.proxyUrl),
      });

    const renderProxyStatus = (): void => {
      proxyStatusEl.classList.remove('is-ok', 'is-warn', 'is-error', 'is-checking', 'is-hidden');
      if (proxyHealth.status === 'idle') {
        proxyStatusEl.textContent = '';
        proxyStatusEl.classList.add('is-hidden');
        return;
      }
      if (proxyHealth.status === 'checking') {
        proxyStatusEl.textContent = L('接続を確認中...', 'Checking connection...');
        proxyStatusEl.classList.add('is-checking');
        return;
      }
      if (proxyHealth.status === 'ok') {
        const scope =
          proxyHealth.mode === 'fixed-target'
            ? proxyHealth.allowedServers[0] || 'fixed'
            : proxyHealth.allowedServers.join(', ');
        proxyStatusEl.textContent = L(
          `接続 OK · ${scope} · 接続中 ${proxyHealth.activeConnections}`,
          `Connected · ${scope} · ${proxyHealth.activeConnections} active`,
        );
        proxyStatusEl.classList.add('is-ok');
        return;
      }
      if (proxyHealth.status === 'token_mismatch') {
        proxyStatusEl.textContent = L(
          'プロキシは稼働中ですが、トークンが一致しません。',
          'Proxy is reachable, but the token does not match.',
        );
        proxyStatusEl.classList.add('is-warn');
        return;
      }
      proxyStatusEl.textContent = L(
        'プロキシに接続できません。上のコマンドを実行して起動してください。',
        'Could not reach proxy. Run the command above to start it.',
      );
      proxyStatusEl.classList.add('is-error');
    };

    const runProxyHealthCheck = async (quiet = false): Promise<ProxyHealthResult> => {
      proxyCheckAbort?.abort();
      const ac = new AbortController();
      proxyCheckAbort = ac;
      if (!quiet) {
        proxyHealth = { status: 'checking' };
        proxyTestBtn.disabled = true;
        renderProxyStatus();
      }
      const res = await checkProxyHealth(network.proxyUrl, network.proxyToken, ac.signal);
      if (proxyCheckAbort === ac) {
        proxyCheckAbort = null;
      }
      if (ac.signal.aborted) {
        return res;
      }
      proxyTestBtn.disabled = isBusy;
      if (res.status === 'ok') {
        if (!network.proxyUrl.trim()) {
          network.proxyUrl = res.proxyUrl;
          proxyUrlInput.value = res.proxyUrl;
          saveNetworkSettings(network);
        }
        proxyHealth = res;
        renderProxyStatus();
      } else if (res.status === 'token_mismatch') {
        proxyHealth = res;
        renderProxyStatus();
      } else if (!quiet) {
        proxyHealth = res;
        renderProxyStatus();
      }
      return res;
    };

    const startLocalProxyAutoDetect = (): void => {
      stopProxyPolling();
      if (
        !settingsOpen ||
        activeSettingsTab !== 'multiplayer' ||
        network.proxyMode !== 'custom' ||
        proxyQuickMode !== 'local'
      ) {
        return;
      }
      const targetUrl = network.proxyUrl.trim() || DEFAULT_LOCAL_PROXY_URL;
      if (!isLoopbackProxyUrl(targetUrl)) return;

      const tick = (): void => {
        if (
          !settingsOpen ||
          activeSettingsTab !== 'multiplayer' ||
          network.proxyMode !== 'custom' ||
          proxyQuickMode !== 'local'
        ) {
          stopProxyPolling();
          return;
        }
        proxyPollAttempts++;
        void runProxyHealthCheck(true).then((res) => {
          if (res.status === 'ok' || res.status === 'token_mismatch') {
            stopProxyPolling();
            if (res.status === 'ok') {
              showToast(L('ローカルプロキシを検出しました', 'Local proxy detected'));
            }
            return;
          }
          if (proxyPollAttempts >= 15) {
            stopProxyPolling();
            return;
          }
          proxyPollTimer = window.setTimeout(tick, 2000);
        });
      };

      proxyPollTimer = window.setTimeout(tick, 1500);
    };

    const syncNetworkUI = (): void => {
      const isCustom = network.proxyMode === 'custom';
      proxyQuickstartEl.classList.toggle('is-hidden', !isCustom);
      proxyUrlRow.classList.toggle('is-hidden', !isCustom);
      proxyTokenRow.classList.toggle('is-hidden', !isCustom);

      if (isCustom) {
        for (const btn of proxyModeTabBtns) {
          const active = btn.dataset.proxyModeTab === proxyQuickMode;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
        for (const btn of proxyPlatBtns) {
          const active = btn.dataset.proxyPlat === proxyPlatform;
          btn.classList.toggle('is-active', active);
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
        }
        proxyCmdCodeEl.textContent = getCurrentProxyCommand();
        proxyCmdHintEl.textContent =
          proxyQuickMode === 'tunnel'
            ? L(
                '起動後に表示される接続 URL を開くと wss:// とトークンが自動設定されます（cloudflared 未導入時は自動取得・Node.js 18+ 必須）。',
                'Open the printed URL after launch to auto-fill wss:// and token (downloads cloudflared automatically; requires Node.js 18+).',
              )
            : L(
                'Node.js 18 以上が必要です。ターミナルで実行すると自動で接続を検出します。',
                'Requires Node.js 18+. Run in your terminal and the launcher will auto-detect it.',
              );
        renderProxyStatus();
      }
    };

    const syncAllUI = (): void => {
      const showMain = enteredPlayScreen;
      const showMods = showMain && modsViewOpen;
      entryView.classList.toggle('is-hidden', showMain);
      mainView.classList.toggle('is-hidden', !showMain || showMods);
      modsViewEl.classList.toggle('is-hidden', !showMods);
      inlineOnboardingHost.classList.toggle('is-hidden', showMain || !showInlineOnboarding);
      entryClassicPanel.classList.toggle('is-hidden', showMain || showInlineOnboarding);
      inlineOnboarding?.setExtensionStatus(extStatus);
      guideModalWidget?.setExtensionStatus(extStatus);
      modManagerRef?.setLoader(loader);
      modManagerRef?.setBusy(isBusy);

      // Extension status sync (only show badge/gate when checking or missing)
      const extMissing = !extStatus.checking && !extStatus.installed;
      extGateEl.classList.toggle('is-hidden', !extMissing);
      entryExtRow.classList.toggle('is-hidden', !extStatus.checking);
      mainExtBadge.classList.toggle('is-hidden', !extMissing);
      mainExtGateEl.classList.toggle('is-hidden', !extMissing);

      // Stage 1 sync
      const entryDisabled = !extStatus.installed || extStatus.checking || msAuthBusy || isBusy;
      entryMsBtn.disabled = entryDisabled;
      entryDemoBtn.disabled = entryDisabled;
      entryMsLabel.textContent = msAuthBusy
        ? L('認証を待っています...', 'Waiting for sign-in...')
        : L('Microsoft でログイン', 'Sign in with Microsoft');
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

      // Stage 2 account badge + pixel avatar
      let avatarKey = '';
      if (authMode === 'microsoft' && msProfile) {
        accountBadgeEl.textContent = msProfile.username;
        accountPillEl.className = 'ml-account-pill is-ms';
        switchAccountLabel.textContent = L('サインアウト', 'Sign Out');
        avatarKey = `ms:${msProfile.uuid}`;
        if (accountAvatarEl.dataset.avatarKey !== avatarKey) {
          accountAvatarEl.dataset.avatarKey = avatarKey;
          const fallbackUri = buildPixelAvatarDataUri(msProfile.username);
          accountAvatarEl.onerror = () => {
            accountAvatarEl.onerror = null;
            accountAvatarEl.src = fallbackUri;
          };
          accountAvatarEl.src = `https://mc-heads.net/avatar/${encodeURIComponent(msProfile.uuid)}/28`;
        }
      } else if (authMode === 'offline') {
        accountBadgeEl.textContent = offlineUsername;
        accountPillEl.className = 'ml-account-pill';
        switchAccountLabel.textContent = L('切替', 'Switch');
        avatarKey = `off:${offlineUsername}`;
        if (accountAvatarEl.dataset.avatarKey !== avatarKey) {
          accountAvatarEl.dataset.avatarKey = avatarKey;
          accountAvatarEl.onerror = null;
          accountAvatarEl.src = buildPixelAvatarDataUri(offlineUsername);
        }
      } else {
        accountBadgeEl.textContent = L('デモ', 'Demo');
        accountPillEl.className = 'ml-account-pill';
        switchAccountLabel.textContent = L('ログイン', 'Sign In');
        avatarKey = 'demo';
        if (accountAvatarEl.dataset.avatarKey !== avatarKey) {
          accountAvatarEl.dataset.avatarKey = avatarKey;
          accountAvatarEl.onerror = null;
          accountAvatarEl.src = buildPixelAvatarDataUri('DemoPlayer');
        }
      }

      // Quick config summary chips
      const gfxLabel =
        graphicsBackend === 'webgl2'
          ? 'WebGL2'
          : isWebGpuSupported()
            ? 'WebGPU'
            : 'WebGL2';
      const scaleVal = getStoredRenderScale();
      chipGraphicsText.textContent =
        scaleVal === 'auto' ? gfxLabel : `${gfxLabel} · ${scaleVal}x`;
      chipResText.textContent =
        resolution === 'auto'
          ? 'Auto Viewport'
          : resolution === '1280x720'
            ? '1280×720'
            : '854×480';
      const trimmedSrv = network.serverAddress.trim();
      if (trimmedSrv) {
        chipServerText.textContent = trimmedSrv.length > 24 ? `${trimmedSrv.slice(0, 22)}…` : trimmedSrv;
        chipServerBtn.classList.add('is-highlight');
      } else {
        chipServerText.textContent =
          network.proxyMode === 'custom'
            ? L('カスタムプロキシ', 'Custom Proxy')
            : L('サーバー未指定', 'No Direct Server');
        chipServerBtn.classList.remove('is-highlight');
      }
      chipGraphicsBtn.disabled = isBusy;
      chipResBtn.disabled = isBusy;
      chipServerBtn.disabled = isBusy;

      switchAccountBtn.disabled = isBusy;

      // Edition rows & active mods summary
      for (const radio of editionRadios) {
        radio.checked = radio.value === loader;
        radio.disabled = isBusy;
      }
      for (const row of editionRows) {
        row.classList.toggle('is-selected', row.dataset.editionRow === loader);
      }

      const disabledOptSlugs = getDisabledOptimizationModSlugs();
      const activeOptCount = OPTIMIZATION_MOD_SPECS.filter(
        (s) => !disabledOptSlugs.has(s.slug) && !isOptimizationModOverriddenByUser(s.slug, cachedUserMods),
      ).length;
      const enabledUserModCount = cachedUserMods.filter((m) => m.enabled).length;
      if (enabledUserModCount > 0) {
        fabricModsSummaryEl.textContent =
          activeOptCount > 0
            ? L(
                `Fabric 0.20.1 · ユーザー Mod ${enabledUserModCount} 件 + 軽量化 ${activeOptCount} 件`,
                `Fabric 0.20.1 · ${enabledUserModCount} custom mod${enabledUserModCount === 1 ? '' : 's'} + ${activeOptCount} optimization`,
              )
            : L(
                `Fabric 0.20.1 · ユーザー Mod ${enabledUserModCount} 件`,
                `Fabric 0.20.1 · ${enabledUserModCount} custom mod${enabledUserModCount === 1 ? '' : 's'}`,
              );
      } else if (activeOptCount === OPTIMIZATION_MOD_SPECS.length) {
        fabricModsSummaryEl.textContent = L(
          'Fabric 0.20.1 · 軽量化 Mod 自動適用',
          'Fabric 0.20.1 · Auto optimization mods',
        );
      } else {
        fabricModsSummaryEl.textContent = L(
          `Fabric 0.20.1 · 軽量化 Mod ${activeOptCount}/${OPTIMIZATION_MOD_SPECS.length} 件`,
          `Fabric 0.20.1 · ${activeOptCount}/${OPTIMIZATION_MOD_SPECS.length} optimization mods`,
        );
      }

      if (userModsLoaded && enabledUserModCount > 0) {
        modsBtnCountEl.textContent = String(enabledUserModCount);
        modsBtnCountEl.classList.remove('is-hidden');
      } else {
        modsBtnCountEl.classList.add('is-hidden');
      }

      // Buttons & settings inputs
      playBtn.disabled = !extStatus.installed || isBusy;
      playBtnIcon.innerHTML = isBusy
        ? '<span class="ml-btn-spinner" aria-hidden="true"></span>'
        : icoPlay(15);
      playBtnLabel.textContent = isBusy
        ? L('準備中...', 'Preparing...')
        : L('プレイ', 'Play');
      modsBtn.disabled = isBusy;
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
      proxyTestBtn.disabled = isBusy || proxyHealth.status === 'checking';
      proxyTokenInput.disabled = isBusy;
      proxyTokenGenBtn.disabled = isBusy;
      offlineUsernameInput.disabled = isBusy;

      // EULA status
      settingsEulaStatusEl.textContent = eulaRecord
        ? L(
            `同意済み (${new Date(eulaRecord.acceptedAt).toLocaleDateString(getDateLocale())})`,
            `Accepted (${new Date(eulaRecord.acceptedAt).toLocaleDateString(getDateLocale())})`,
          )
        : L('未同意', 'Not accepted');

      // Progress & errors
      progressSection.classList.toggle('is-hidden', !(isBusy || hasProgressActivity || launcherError));
      if (launcherError) {
        launcherErrorEl.innerHTML = `<strong>${L('エラー:', 'Error:')}</strong> ${escapeHtml(launcherError)}`;
        launcherErrorEl.classList.remove('is-hidden');
      } else {
        launcherErrorEl.textContent = '';
        launcherErrorEl.classList.add('is-hidden');
      }

      syncCacheAndNotices();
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
      if (tab === 'multiplayer' && settingsOpen && network.proxyMode === 'custom') {
        const probeUrl = network.proxyUrl.trim() || DEFAULT_LOCAL_PROXY_URL;
        if (isLoopbackProxyUrl(probeUrl)) {
          void runProxyHealthCheck(true);
        }
      } else {
        stopProxyPolling();
      }
    };

    const openSettingsModal = (tab: SettingsTab = activeSettingsTab): void => {
      lastTriggerEl = document.activeElement as HTMLElement | null;
      settingsOpen = true;
      setActiveSettingsTab(tab);
      settingsBackdrop.classList.remove('is-hidden');
      settingsCloseBtn.focus();
    };

    const closeSettingsModal = (): void => {
      if (!settingsOpen) return;
      settingsOpen = false;
      stopProxyPolling();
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
        ? L('同意して開始', 'Agree & Play')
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

      const filePct =
        progress.totalFiles > 0 ? Math.min(100, (progress.completedFiles / progress.totalFiles) * 100) : 0;
      const bytePct =
        progress.totalBytes > 0 ? Math.min(100, (progress.downloadedBytes / progress.totalBytes) * 100) : 0;
      const pct = progress.stage === 'complete' ? 100 : Math.round(progress.totalBytes > 0 ? bytePct : filePct);

      progressFillEl.style.width = `${pct}%`;
      progressTrackEl.setAttribute('aria-valuenow', String(pct));
      const label = progress.message || progress.currentFile;
      progressFileEl.textContent = label;
      progressFileEl.title = label;

      const bytesPart =
        progress.totalBytes > 0
          ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)}`
          : formatBytes(progress.downloadedBytes);
      progressNumbersEl.textContent = `${pct}% · ${bytesPart}`;
    };

    const resetProgress = (): void => {
      hasProgressActivity = false;
      lastProgress = null;
      progressFillEl.style.width = '0%';
      progressTrackEl.setAttribute('aria-valuenow', '0');
      progressFileEl.textContent = L('待機中...', 'Idle...');
      progressNumbersEl.textContent = '0%';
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
      onRecheckExtension: handleRecheckExtension,
    });

    guideModalWidget = createOnboardingWidget(guideModalHost, {
      variant: 'modal',
      initialStep: guideModalStep,
      initialExtStatus: extStatus,
      onSkipOrFinish: closeGuideModal,
      onRecheckExtension: handleRecheckExtension,
    });

    const syncThemeButtons = (): void => {
      const html = renderThemeIconHtml();
      entryThemeBtn.innerHTML = html;
      mainThemeBtn.innerHTML = html;
      themeSelect.value = themePref;
      modManagerRef?.setThemeResolved(resolveTheme(themePref));
    };

    const toggleThemeQuick = (): void => {
      const next: ThemePreference = resolveTheme(themePref) === 'dark' ? 'light' : 'dark';
      themePref = next;
      setStoredThemePreference(next);
      syncThemeButtons();
      showToast(
        next === 'dark'
          ? L('ダークテーマに切り替えました', 'Switched to Dark theme')
          : L('ライトテーマに切り替えました', 'Switched to Light theme'),
        1800,
      );
    };

    const ensureModManagerMounted = (): ModManagerController => {
      if (modManagerRef) return modManagerRef;
      modManagerRef = createModManagerView(modsViewEl, {
        loader,
        themeResolved: resolveTheme(themePref),
        initialState: savedModManagerState,
        onBack: () => {
          closeModsView();
        },
        onSwitchToFabric: () => {
          loader = 'fabric';
          setStoredLoader('fabric');
          syncAllUI();
          showToast(L('起動構成を Fabric に切り替えました', 'Switched launch profile to Fabric'));
        },
        onToggleTheme: toggleThemeQuick,
        onToggleLocale: () => {
          toggleLocale();
        },
      });
      modManagerRef.setBusy(isBusy);
      return modManagerRef;
    };

    const openModsView = (tab?: ModManagerTab): void => {
      if (isBusy) return;
      modsViewOpen = true;
      const mgr = ensureModManagerMounted();
      mgr.openTab(tab);
      syncAllUI();
      window.scrollTo({ top: 0, behavior: 'auto' });
    };

    const closeModsView = (): void => {
      if (!modsViewOpen) return;
      if (modManagerRef) {
        savedModManagerState = modManagerRef.getState();
      }
      modsViewOpen = false;
      syncAllUI();
    };

    entryThemeBtn.addEventListener('click', toggleThemeQuick);
    mainThemeBtn.addEventListener('click', toggleThemeQuick);

    entryLangBtn.addEventListener('click', () => {
      toggleLocale();
    });
    mainLangBtn.addEventListener('click', () => {
      toggleLocale();
    });

    mainEulaBtn.addEventListener('click', () => openEulaModal(false));
    chipGraphicsBtn.addEventListener('click', () => {
      if (!isBusy) openSettingsModal('performance');
    });
    chipResBtn.addEventListener('click', () => {
      if (!isBusy) openSettingsModal('general');
    });
    chipServerBtn.addEventListener('click', () => {
      if (!isBusy) openSettingsModal('multiplayer');
    });

    extRecheckBtn.addEventListener('click', () => handleRecheckExtension(extRecheckBtn));
    mainExtRecheckBtn.addEventListener('click', () => handleRecheckExtension(mainExtRecheckBtn));
    extGateGuideBtn.addEventListener('click', () => openGuideModal(1));
    entryGuideBtn.addEventListener('click', () => openGuideModal(1));
    mainGuideBtn.addEventListener('click', () => openGuideModal(extStatus.installed ? 2 : 1));
    mainExtGateGuideBtn.addEventListener('click', () => openGuideModal(1));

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
        entryCopySwap.classList.add('is-swapped');
        entryCopyLabel.textContent = L('コピー済み', 'Copied');
        showToast(L('確認コードをコピーしました', 'Verification code copied'));
        window.setTimeout(() => {
          entryCopySwap.classList.remove('is-swapped');
          entryCopyLabel.textContent = L('コードをコピー', 'Copy Code');
        }, 1600);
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

    modsBtn.addEventListener('click', () => {
      openModsView();
    });

    settingsOpenModsBtn.addEventListener('click', () => {
      closeSettingsModal();
      openModsView('installed');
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
      syncThemeButtons();
    });

    resolutionSelect.addEventListener('change', () => {
      const val = resolutionSelect.value;
      resolution = val === '854x480' || val === '1280x720' || val === 'auto' ? val : 'auto';
      setStoredResolution(resolution);
      syncAllUI();
    });

    settingsEulaBtn.addEventListener('click', () => {
      closeSettingsModal();
      openEulaModal(false);
    });

    clearCacheBtn.addEventListener('click', () => {
      if (isBusy) return;
      void (async () => {
        clearCacheBtn.disabled = true;
        try {
          await options.onClearCache();
          showToast(L('キャッシュを削除しました', 'Cache cleared'));
        } finally {
          clearCacheBtn.disabled = false;
        }
      })();
    });

    graphicsSelect.addEventListener('change', () => {
      graphicsBackend = parseGraphicsBackend(graphicsSelect.value);
      setStoredGraphicsBackend(graphicsBackend);
      syncAllUI();
    });

    workerSelect.addEventListener('change', () => {
      executionMode = parseExecutionMode(workerSelect.value);
      setStoredExecutionMode(executionMode);
    });

    scaleSelect.addEventListener('change', () => {
      setRenderScale(parseRenderScale(scaleSelect.value));
      syncAllUI();
    });

    serverAddrInput.addEventListener('input', () => {
      network.serverAddress = serverAddrInput.value.trim();
      saveNetworkSettings(network);
      syncAllUI();
    });

    proxyModeSelect.addEventListener('change', () => {
      network.proxyMode = proxyModeSelect.value === 'custom' ? 'custom' : 'direct';
      proxyHealth = { status: 'idle' };
      stopProxyPolling();
      if (network.proxyMode === 'custom') {
        if (!network.proxyUrl.trim()) {
          network.proxyUrl = DEFAULT_LOCAL_PROXY_URL;
          proxyUrlInput.value = network.proxyUrl;
        }
        if (!network.proxyToken.trim() && isLoopbackProxyUrl(network.proxyUrl)) {
          network.proxyToken = generateProxyToken();
          proxyTokenInput.value = network.proxyToken;
        }
      }
      saveNetworkSettings(network);
      syncAllUI();
      if (network.proxyMode === 'custom' && isLoopbackProxyUrl(network.proxyUrl)) {
        void runProxyHealthCheck(true);
      }
    });

    for (const btn of proxyModeTabBtns) {
      btn.addEventListener('click', () => {
        const nextMode = btn.dataset.proxyModeTab === 'tunnel' ? 'tunnel' : 'local';
        proxyQuickMode = nextMode;
        if (nextMode === 'local' && !network.proxyUrl.trim()) {
          network.proxyUrl = DEFAULT_LOCAL_PROXY_URL;
          proxyUrlInput.value = network.proxyUrl;
          saveNetworkSettings(network);
        }
        syncNetworkUI();
      });
    }

    for (const btn of proxyPlatBtns) {
      btn.addEventListener('click', () => {
        const nextPlat = btn.dataset.proxyPlat;
        if (nextPlat === 'unix' || nextPlat === 'windows' || nextPlat === 'npx') {
          proxyPlatform = nextPlat;
          syncNetworkUI();
        }
      });
    }

    proxyCmdCopyBtn.addEventListener('click', () => {
      const cmd = getCurrentProxyCommand();
      const onCopied = (): void => {
        proxyCopySwap.classList.add('is-swapped');
        proxyCopyLabel.textContent = L('コピー済み', 'Copied');
        showToast(L('プロキシ起動コマンドをコピーしました', 'Proxy command copied'));
        window.setTimeout(() => {
          proxyCopySwap.classList.remove('is-swapped');
          proxyCopyLabel.textContent = L('コピー', 'Copy');
        }, 1600);
        if (proxyQuickMode === 'local') {
          startLocalProxyAutoDetect();
        }
      };

      const fallbackCopy = (): void => {
        const ta = document.createElement('textarea');
        ta.value = cmd;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          if (document.execCommand('copy')) {
            onCopied();
          }
        } finally {
          ta.remove();
        }
      };

      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(cmd).then(onCopied, fallbackCopy);
      } else {
        fallbackCopy();
      }
    });

    proxyTestBtn.addEventListener('click', () => {
      if (isBusy) return;
      stopProxyPolling();
      void runProxyHealthCheck(false);
    });

    proxyTokenGenBtn.addEventListener('click', () => {
      if (isBusy) return;
      network.proxyToken = generateProxyToken();
      proxyTokenInput.value = network.proxyToken;
      proxyHealth = { status: 'idle' };
      saveNetworkSettings(network);
      syncNetworkUI();
      showToast(L('新しいトークンを生成しました', 'Generated a new proxy token'));
    });

    proxyUrlInput.addEventListener('input', () => {
      network.proxyUrl = proxyUrlInput.value.trim();
      proxyHealth = { status: 'idle' };
      saveNetworkSettings(network);
      syncNetworkUI();
    });

    proxyTokenInput.addEventListener('input', () => {
      network.proxyToken = proxyTokenInput.value.trim();
      proxyHealth = { status: 'idle' };
      saveNetworkSettings(network);
      syncNetworkUI();
    });

    offlineUsernameInput.addEventListener('input', () => {
      offlineUsername = sanitizeOfflineUsername(offlineUsernameInput.value);
      setStoredOfflineUsername(offlineUsernameInput.value);
      syncAllUI();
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
      if ((ev.metaKey || ev.ctrlKey) && ev.key === ',') {
        if (enteredPlayScreen && !modsViewOpen && !isBusy && !eulaModalOpen && !guideModalOpen) {
          ev.preventDefault();
          if (settingsOpen) {
            closeSettingsModal();
          } else {
            openSettingsModal();
          }
        }
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'm') {
        if (enteredPlayScreen && !isBusy && !eulaModalOpen && !guideModalOpen && !settingsOpen) {
          ev.preventDefault();
          if (modsViewOpen) {
            closeModsView();
          } else {
            openModsView();
          }
        }
        return;
      }
      if (ev.key !== 'Escape') return;
      if (eulaModalOpen) {
        closeEulaModal();
      } else if (guideModalOpen) {
        closeGuideModal();
      } else if (settingsOpen) {
        closeSettingsModal();
      } else if (modsViewOpen) {
        if (!modManagerRef?.handleEscape()) {
          closeModsView();
        }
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

    // Restore open modal / view states across live locale re-mount
    if (modsViewOpen && enteredPlayScreen) {
      ensureModManagerMounted();
      syncAllUI();
    }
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
  if (configuredProxyFromQuery) {
    showToast(L('カスタムプロキシを設定しました', 'Custom proxy configured'));
  }

  const refreshUserModsSummary = (): void => {
    void listMods().then((mods) => {
      cachedUserMods = mods;
      userModsLoaded = true;
      syncAllUIImpl();
    });
  };
  refreshUserModsSummary();
  subscribeModsChange(() => {
    refreshUserModsSummary();
  });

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
        modsViewOpen = false;
      }
      syncAllUIImpl();
    },
    resetProgress() {
      resetProgressImpl();
    },
  };
}
