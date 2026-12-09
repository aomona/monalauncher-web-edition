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
import { OPTIMIZATION_MOD_SPECS, OPTIMIZATION_PACK_ESTIMATE_BYTES } from '../mods/modrinth';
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

// Approximate binary totals verified against Mojang 26.3 manifest & Fabric/Modrinth packages
const VANILLA_FULL_ESTIMATE_BYTES = Math.round(574.3 * 1024 * 1024);
const FABRIC_LOADER_ESTIMATE_BYTES = Math.round(2.1 * 1024 * 1024);

const PROGRESS_PILLS: Array<{ id: string; label: string; stages: DownloadStage[] }> = [
  { id: 'fetch', label: '1. Mojang 取得', stages: ['manifest', 'version', 'client'] },
  { id: 'mods', label: '2. Fabric / Modrinth', stages: ['libraries'] },
  { id: 'assets', label: '3. アセット検証', stages: ['asset-index', 'assets'] },
  { id: 'boot', label: '4. 起動', stages: ['complete'] },
];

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
  let launcherError: string | null = null;
  let activeSettingsTab: SettingsTab = 'general';
  let settingsOpen = false;
  let eulaModalOpen = false;
  let launchAfterEula = false;
  let extStatus: ExtensionStatus = getExtensionStatus();
  const savedOnboardingStep = getSavedOnboardingStep();
  let showInlineOnboarding =
    !enteredPlayScreen &&
    !isOnboardingCompleted() &&
    (!hasExtensionDomMarker() || savedOnboardingStep !== null);
  let guideModalOpen = false;
  let lastTriggerEl: HTMLElement | null = null;

  const hasChromeStore = EXTENSION_CHROME_STORE_PUBLISHED && Boolean(EXTENSION_CHROME_STORE_URL);
  const renderChromeGateActionHtml = (idAttr: string): string =>
    hasChromeStore
      ? `<a
          ${idAttr}
          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary ml-btn-sm"
        >
          Chrome Web Store で追加 (Chrome / Edge) &#8599;
        </a>`
      : `<a
          ${idAttr}
          href="${EXTENSION_DOWNLOAD_URL}"
          download="monalauncher-web-helper.zip"
          class="ml-btn ml-btn-primary ml-btn-sm"
        >
          拡張機能をダウンロード (Chrome / Edge)
        </a>`;

  root.innerHTML = `
    <div id="ml-entry-view" class="ml-entry-wrap">
      <div id="ml-onboarding-inline" class="ml-onboarding-shell is-hidden"></div>

      <div id="ml-entry-classic" class="ml-entry-panel">
        <header class="ml-entry-header">
          <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
          <p class="ml-muted">
            Minecraft: Java Edition 26.3 をブラウザだけで直接ダウンロードしてプレイできます（HTTP リレー不使用）。
          </p>
        </header>

        <section id="ml-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
          <div class="ml-ext-gate-head">
            <h2 class="ml-ext-gate-title">ブラウザ拡張機能（MonaLauncher Web Helper）が必要です</h2>
            <span class="ml-badge ml-badge-warning">必須</span>
          </div>
          <p class="ml-muted" style="margin:0;">
            公式サーバー（Mojang / Microsoft / Fabric / Modrinth）へ直接接続するため、HTTP リレーの代わりに専用の拡張機能を使用します。
          </p>
          <div class="ml-ext-gate-actions">
            ${renderChromeGateActionHtml('id="ml-ext-download-btn"')}
            <a
              id="ml-ext-download-ff-btn"
              href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
              download="monalauncher-web-helper-firefox.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              Firefox 版
            </a>
            <button id="ml-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
              導入済み・再確認
            </button>
          </div>
          <div class="ml-ext-gate-subactions">
            <button id="ml-ext-gate-guide-btn" type="button" class="ml-link-btn ml-caption">
              詳しい導入手順・ガイドを開く
            </button>
            ${
              hasChromeStore
                ? `<a
                    href="${EXTENSION_DOWNLOAD_URL}"
                    download="monalauncher-web-helper.zip"
                    class="ml-link-btn ml-caption"
                  >
                    手動 ZIP (Chrome / Edge)
                  </a>`
                : ''
            }
            <a
              href="${EXTENSION_FIREFOX_AMO_URL}"
              target="_blank"
              rel="noopener noreferrer"
              class="ml-link-btn ml-caption"
            >
              Firefox Add-ons ストアページ（公開待ち）&#8599;
            </a>
          </div>
          ${
            hasChromeStore
              ? `<ol class="ml-ext-steps">
                  <li>上のボタンから Chrome Web Store を開き、「<strong>Chrome に追加</strong>」（Edge も対応）をクリックします。</li>
                  <li>追加後このページへ戻ると自動認識されます（切り替わらない場合は「導入済み・再確認」を押してください）。</li>
                </ol>`
              : `<ol class="ml-ext-steps">
                  <li>ZIP をダウンロードしてフォルダに展開します。</li>
                  <li><code>chrome://extensions</code>（Edge は <code>edge://extensions</code>）で「デベロッパー モード」を ON にします。</li>
                  <li>「パッケージ化されていない拡張機能を読み込む」から展開フォルダを選択し、「導入済み・再確認」を押します。</li>
                </ol>`
          }
        </section>

        <div id="ml-entry-ext-row" class="ml-ext-status-row">
          <span id="ml-entry-ext-badge" class="ml-badge ml-mono">拡張機能を確認中...</span>
        </div>

        <div class="ml-entry-actions">
          <button id="ml-entry-ms-btn" type="button" class="ml-btn ml-btn-primary ml-btn-auth-hero">
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
              <rect x="1" y="1" width="6.2" height="6.2" rx="0.6"></rect>
              <rect x="8.8" y="1" width="6.2" height="6.2" rx="0.6"></rect>
              <rect x="1" y="8.8" width="6.2" height="6.2" rx="0.6"></rect>
              <rect x="8.8" y="8.8" width="6.2" height="6.2" rx="0.6"></rect>
            </svg>
            <span id="ml-entry-ms-label">Microsoftでログイン</span>
          </button>

          <button id="ml-entry-demo-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
            デモでプレイ
          </button>
        </div>

        <div id="ml-entry-device-box" class="ml-device-panel is-hidden">
          <ol class="ml-device-steps">
            <li>下の「認証コードをコピー」で 8 桁のコードをコピーします。</li>
            <li>「認証ページを開く」から <code>microsoft.com/link</code> を開き、コードを入力してサインインします。</li>
            <li>サインインが完了すると、この画面が自動でランチャーへ切り替わります。</li>
          </ol>
          <div class="ml-device-code-row">
            <div>
              <div class="ml-caption">確認コード</div>
              <div id="ml-entry-user-code" class="ml-device-code"></div>
            </div>
            <button id="ml-entry-copy-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
              認証コードをコピー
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
              認証ページを開く &#8599;
            </a>
            <button id="ml-entry-cancel-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
              キャンセル
            </button>
          </div>
          <output id="ml-entry-status" class="ml-muted"></output>
        </div>

        <div id="ml-entry-error" class="ml-notice ml-notice-error is-hidden"></div>

        <footer class="ml-entry-footer">
          <p class="ml-caption" style="margin:0;">
            非公式ブラウザランチャーです（Mojang AB / Microsoft 非提携）。ゲームファイルは拡張機能経由で公式ホストから直接ブラウザ内へ保存されます。
          </p>
          <div style="display:flex;gap:14px;flex-wrap:wrap;">
            <button id="ml-entry-guide-btn" type="button" class="ml-link-btn ml-caption">使い方ガイド</button>
            <button id="ml-entry-eula-btn" type="button" class="ml-link-btn ml-caption">EULA の確認</button>
            <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">プライバシーポリシー</a>
          </div>
        </footer>
      </div>
    </div>

    <div id="ml-main-view" class="ml-main-shell is-hidden">
      <header class="ml-topbar">
        <div class="ml-brand-block">
          <div class="ml-brand-title-row">
            <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
            <span class="ml-badge ml-mono">26.3</span>
            <span id="ml-main-ext-badge" class="ml-badge ml-mono">拡張機能確認中</span>
          </div>
          <p class="ml-muted" style="margin:0;">拡張機能ダイレクト通信 · CheerpJ 5.0 + WebGPU / WebGL2</p>
        </div>
        <div class="ml-account-bar">
          <button id="ml-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
            使い方ガイド
          </button>
          <span id="ml-account-badge" class="ml-badge"></span>
          <button id="ml-switch-account-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
            アカウント切替
          </button>
        </div>
      </header>

      <section id="ml-main-ext-gate" class="ml-ext-gate is-hidden" aria-label="Browser Extension Required">
        <div class="ml-ext-gate-head">
          <h2 class="ml-ext-gate-title">MonaLauncher Web Helper 拡張機能が検出されません</h2>
          <span class="ml-badge ml-badge-warning">必須</span>
        </div>
        <p class="ml-muted" style="margin:0;">
          プレイを開始するには拡張機能の導入・有効化が必要です。導入後は再確認ボタンを押してください。
        </p>
        <div class="ml-ext-gate-actions">
          ${renderChromeGateActionHtml('')}
          <a
            href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
            download="monalauncher-web-helper-firefox.zip"
            class="ml-btn ml-btn-secondary ml-btn-sm"
          >
            Firefox 版
          </a>
          <button id="ml-main-ext-recheck-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
            導入済み・再確認
          </button>
          <button id="ml-main-ext-gate-guide-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
            詳しい導入手順を見る
          </button>
        </div>
      </section>

      <section class="ml-section" aria-labelledby="ml-edition-heading">
        <h2 id="ml-edition-heading" class="ml-section-title">起動構成</h2>
        <div class="ml-row-list" role="radiogroup" aria-labelledby="ml-edition-heading">
          <label class="ml-edition-row" data-edition-row="fabric">
            <input type="radio" name="ml-edition" value="fabric" />
            <div class="ml-edition-body">
              <div class="ml-edition-title-line">
                <span>Fabric（軽量化Modあり）</span>
                <span class="ml-badge ml-badge-success">推奨</span>
              </div>
              <div class="ml-muted">
                Minecraft 26.3 · Fabric 0.20.1 · Modrinth から ${OPTIMIZATION_MOD_SPECS.map((m) => escapeHtml(m.name)).join(' / ')} を自動ダウンロード・適用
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
                Minecraft 26.3 · 公式バニラ構成（Mod なし）
              </div>
            </div>
          </label>
        </div>
      </section>

      <div id="ml-launch-notice" class="ml-notice ml-notice-warning">
        <div id="ml-download-estimate-line"></div>
        <div id="ml-memory-warning-line">
          メモリ使用量の目安: WebAssembly / JVM 実行のため、プレイ中は <strong>約 1.5〜3 GB</strong> 程度のメモリを使用する場合があります。
        </div>
        <div id="ml-mp-demo-line" class="ml-caption is-hidden" style="color:inherit;">
          ※ デモモードではマルチプレイを利用できません（マルチプレイには Microsoft ログインが必要です）。
        </div>
      </div>

      <div class="ml-play-bar">
        <div class="ml-play-buttons">
          <button id="ml-play-btn" type="button" class="ml-btn ml-btn-primary" style="min-height:40px;padding:8px 20px;">
            ゲームをプレイ
          </button>
          <button id="ml-settings-btn" type="button" class="ml-btn ml-btn-secondary" style="min-height:40px;">
            設定
          </button>
        </div>
        <span id="ml-cache-pill" class="ml-caption ml-mono"></span>
      </div>

      <section id="ml-progress-section" class="ml-progress-section is-hidden" aria-label="Download Progress">
        <div class="ml-progress-head">
          <div id="ml-stage-row" class="ml-stage-row">
            ${PROGRESS_PILLS.map(
              (pill) => `<span class="ml-stage-chip" data-pill="${pill.id}">${pill.label}</span>`,
            ).join('')}
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span id="ml-origin-badge" class="ml-badge ml-mono">待機中</span>
            <button id="ml-abort-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
              中止
            </button>
          </div>
        </div>

        <div class="ml-progress-meta">
          <span id="ml-progress-file" class="ml-muted ml-mono">待機中...</span>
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
          <h2 id="ml-settings-title" class="ml-dialog-title">設定</h2>
          <button id="ml-settings-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="設定を閉じる">
            &#10005;
          </button>
        </header>

        <div class="ml-tabs" role="tablist" aria-label="Settings Categories">
          <button type="button" class="ml-tab-btn is-active" data-tab="general">一般</button>
          <button type="button" class="ml-tab-btn" data-tab="performance">パフォーマンス</button>
          <button type="button" class="ml-tab-btn" data-tab="multiplayer">マルチプレイ</button>
          <button type="button" class="ml-tab-btn" data-tab="storage">ストレージ</button>
        </div>

        <div class="ml-dialog-body">
          <div id="ml-tab-general" class="ml-setting-list">
            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">外観テーマ</div>
                <div class="ml-muted">OS 設定連動（System）、Light、または Dark を切り替えます。</div>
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
                <div class="ml-setting-label">画面解像度</div>
                <div class="ml-muted">ゲームキャンバスの初期解像度を選択します。</div>
              </div>
              <div class="ml-setting-control">
                <select id="ml-resolution-select" class="ml-select">
                  <option value="854x480">854 &times; 480 (標準)</option>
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
                  EULA を確認
                </button>
              </div>
            </div>
          </div>

          <div id="ml-tab-performance" class="ml-setting-list is-hidden">
            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">描画バックエンド</div>
                <div class="ml-muted">WebGPU 優先（RenderPearl Direct）または WebGL2 を指定します。</div>
              </div>
              <div class="ml-setting-control">
                <select id="ml-graphics-select" class="ml-select">
                  <option value="auto">Auto (WebGPU 優先)</option>
                  <option value="webgpu">WebGPU${isWebGpuSupported() ? '' : ' (未対応)'}</option>
                  <option value="webgl2">WebGL2</option>
                </select>
              </div>
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">実行スレッド</div>
                <div class="ml-muted">UI フリーズを防ぐため Dedicated Worker を推奨します。</div>
              </div>
              <div class="ml-setting-control">
                <select id="ml-worker-select" class="ml-select">
                  <option value="auto">Auto (Dedicated Worker 優先)</option>
                  <option value="worker">Dedicated Worker${isGameWorkerSupported() ? '' : ' (未対応)'}</option>
                  <option value="main">Main Thread</option>
                </select>
              </div>
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">描画スケール</div>
                <div class="ml-muted">FPS を優先する場合は 1.0x を選択してください。</div>
              </div>
              <div class="ml-setting-control">
                <select id="ml-scale-select" class="ml-select">
                  <option value="auto">Auto (最大 2x DPR)</option>
                  <option value="1.5">1.5x (バランス)</option>
                  <option value="1">1.0x (高FPS)</option>
                </select>
              </div>
            </div>

            <div class="ml-setting-row is-stacked">
              <div>
                <div class="ml-setting-label">Modrinth 自動軽量化 Mod パック（完全ダウンロード専用）</div>
                <div class="ml-muted">
                  「Fabric（軽量化Modあり）」選択時に Modrinth から自動取得・SHA-1 検証して適用します（ローカルからの手動 JAR 追加はありません）。
                </div>
              </div>
              <div class="ml-kv-list">
                ${OPTIMIZATION_MOD_SPECS.map(
                  (m) => `
                  <div class="ml-kv-row">
                    <span><strong>${escapeHtml(m.name)}</strong> <span class="ml-caption ml-mono">(${escapeHtml(m.slug)})</span></span>
                    <span class="ml-muted">${escapeHtml(m.description)}</span>
                  </div>
                `,
                ).join('')}
              </div>
            </div>
          </div>

          <div id="ml-tab-multiplayer" class="ml-setting-list is-hidden">
            <div class="ml-setting-row is-stacked">
              <div>
                <div class="ml-setting-label">ダイレクト接続サーバー (任意)</div>
                <div class="ml-muted">指定すると起動直後に <code>--quickPlayMultiplayer</code> で接続します（<code>wss://</code> URL の直接入力も可）。空欄ならゲーム内のマルチプレイ画面を使用します。</div>
              </div>
              <input
                id="ml-server-address"
                type="text"
                class="ml-input ml-mono"
                placeholder="例: play.example.com または wss://play.example.com/mc-ws"
                autocomplete="off"
              />
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">マルチプレイ接続方式</div>
                <div id="ml-relay-status-line" class="ml-muted">WebSocket 対応 Mod / プラグインを導入した Minecraft サーバーへ直接接続します（中央中継なし）。</div>
              </div>
              <div class="ml-setting-control">
                <select id="ml-proxy-mode" class="ml-select">
                  <option value="direct">直接 WebSocket 接続（WS 対応サーバー向け・推奨）</option>
                  <option value="custom">カスタムプロキシ（自前 WS&#8596;TCP）</option>
                </select>
              </div>
            </div>

            <div id="ml-proxy-url-row" class="ml-setting-row is-stacked is-hidden">
              <div class="ml-setting-label">カスタムプロキシ URL</div>
              <input
                id="ml-proxy-url"
                type="text"
                class="ml-input ml-mono"
                placeholder="例: ws://127.0.0.1:25566/mc-tcp または wss://proxy.example.com/mc-tcp"
                autocomplete="off"
              />
            </div>

            <div id="ml-proxy-token-row" class="ml-setting-row is-stacked is-hidden">
              <div>
                <div class="ml-setting-label">プロキシトークン (設定時のみ)</div>
              </div>
              <input
                id="ml-proxy-token"
                type="password"
                class="ml-input ml-mono"
                placeholder="未設定時は空欄"
                autocomplete="off"
              />
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">サーバー側 WebSocket 対応 Mod (Fabric 26.3)</div>
                <div class="ml-muted">Minecraft 26.3 Fabric サーバーの <code>mods</code> フォルダに入れるだけで同一ポート (25565) で WebSocket 接続を受け付けます。</div>
              </div>
              <div>
                <a
                  id="ml-server-mod-download"
                  href="/monalauncher-ws-server-fabric-26.3.jar"
                  download="monalauncher-ws-server-fabric-26.3.jar"
                  class="ml-btn ml-btn-secondary ml-btn-sm"
                >
                  Server Mod JAR
                </a>
              </div>
            </div>

            <div id="ml-offline-row" class="ml-setting-row is-stacked ${authMode === 'offline' ? '' : 'is-hidden'}">
              <div>
                <div class="ml-setting-label">オフラインプレイヤー名</div>
                <div class="ml-muted"><code>?mode=offline</code> 指定時のみ使用されます。</div>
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
                <div class="ml-setting-label">現在のアカウント</div>
                <div id="ml-storage-account-info" class="ml-muted ml-mono"></div>
              </div>
              <div>
                <button id="ml-storage-signout-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                  ログアウト / 切替
                </button>
              </div>
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">ダウンロードキャッシュ</div>
                <div id="ml-storage-cache-info" class="ml-muted ml-mono"></div>
              </div>
              <div>
                <button id="ml-clear-cache-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm">
                  キャッシュを削除
                </button>
              </div>
            </div>

            <div class="ml-setting-row">
              <div>
                <div class="ml-setting-label">ブラウザ拡張機能 (MonaLauncher Web Helper)</div>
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
                        拡張機能 ZIP
                      </a>`
                }
              </div>
            </div>

            <div class="ml-setting-row is-stacked">
              <div class="ml-setting-label">通信方式</div>
              <div class="ml-caption">完全サーバーレス（拡張機能ダイレクト通信 + 直接 WebSocket）</div>
            </div>
          </div>
        </div>

        <footer class="ml-dialog-footer">
          <button id="ml-settings-done-btn" type="button" class="ml-btn ml-btn-primary">完了</button>
        </footer>
      </div>
    </div>

    <!-- EULA Confirmation Dialog -->
    <div id="ml-eula-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-eula-dialog-title">
      <div class="ml-dialog ml-dialog-compact">
        <header class="ml-dialog-header">
          <h2 id="ml-eula-dialog-title" class="ml-dialog-title">Minecraft EULA の確認</h2>
          <button id="ml-eula-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="閉じる">
            &#10005;
          </button>
        </header>

        <div class="ml-dialog-body">
          <div id="ml-eula-notice-host" style="display:flex;flex-direction:column;gap:12px;"></div>
          <label class="ml-checkbox-row" for="ml-eula-modal-checkbox">
            <input id="ml-eula-modal-checkbox" class="ml-checkbox" type="checkbox" />
            <span>
              公式の <strong>Minecraft EULA</strong> および <strong>Usage Guidelines</strong> を確認し、内容に同意します。
            </span>
          </label>
        </div>

        <footer class="ml-dialog-footer">
          <button id="ml-eula-revoke-btn" type="button" class="ml-btn ml-btn-danger ml-btn-sm is-hidden">
            同意を取り消す
          </button>
          <button id="ml-eula-cancel-btn" type="button" class="ml-btn ml-btn-secondary">
            キャンセル
          </button>
          <button id="ml-eula-confirm-btn" type="button" class="ml-btn ml-btn-primary" disabled>
            同意して続行
          </button>
        </footer>
      </div>
    </div>

    <!-- Usage Guide & Onboarding Modal -->
    <div id="ml-guide-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-guide-dialog-title">
      <div class="ml-dialog">
        <header class="ml-dialog-header">
          <h2 id="ml-guide-dialog-title" class="ml-dialog-title">使い方ガイド</h2>
          <button id="ml-guide-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="ガイドを閉じる">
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

  const buildCurrentAuthProfile = (): AuthProfile => {
    if (authMode === 'microsoft' && msProfile) {
      return msProfile;
    }
    if (authMode === 'offline') {
      return createOfflineProfile(offlineUsername);
    }
    return createDemoProfile();
  };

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
      downloadEstimateLine.innerHTML = `ボタンを押すと <strong>約 ${totalMb} MB</strong> のダウンロードが発生します（公式ファイルはブラウザにキャッシュされます）。`;
    } else if (remainingMb > 0) {
      downloadEstimateLine.innerHTML = `ボタンを押すと追加で <strong>約 ${remainingMb} MB</strong> のダウンロードが発生します（キャッシュ済み: ${cachedMb} MB / 全体目安: ${totalMb} MB）。`;
    } else {
      downloadEstimateLine.innerHTML = `必要ファイル（約 ${cachedMb} MB）はキャッシュ済みです（起動時に最新メタデータのみ確認します）。`;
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
        ? `カスタム WS↔TCP プロキシ: ${network.proxyUrl.trim()}`
        : '自前で起動した WS↔TCP プロキシ URL（例: ws://127.0.0.1:25566/mc-tcp）を入力してください';
    } else {
      relayStatusLine.textContent =
        'WebSocket 対応 Mod / プラグインを導入した Minecraft サーバーへ直接接続します（中央中継なし）。';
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
      entryExtBadge.textContent = `拡張機能 v${extStatus.version ?? '1.0.0'} · ダイレクト通信`;
      entryExtBadge.className = 'ml-badge ml-badge-success ml-mono';
      mainExtBadge.textContent = `拡張機能 v${extStatus.version ?? '1.0.0'}`;
      mainExtBadge.className = 'ml-badge ml-badge-success ml-mono';
      storageExtStatusEl.textContent = `接続済み (MonaLauncher Web Helper v${extStatus.version ?? '1.0.0'})`;
    } else if (extStatus.checking) {
      entryExtBadge.textContent = '拡張機能を確認中...';
      entryExtBadge.className = 'ml-badge ml-mono';
      mainExtBadge.textContent = '拡張機能確認中';
      mainExtBadge.className = 'ml-badge ml-mono';
      storageExtStatusEl.textContent = '確認中...';
    } else {
      mainExtBadge.textContent = '拡張機能未導入';
      mainExtBadge.className = 'ml-badge ml-badge-warning ml-mono';
      storageExtStatusEl.textContent = '未検出 — インストールして再読み込みしてください';
    }
    mainExtGateEl.classList.toggle('is-hidden', !extMissing);

    // Stage 1 sync
    const entryDisabled = !extStatus.installed || extStatus.checking || msAuthBusy || isBusy;
    entryMsBtn.disabled = entryDisabled;
    entryDemoBtn.disabled = entryDisabled;
    entryMsLabel.textContent = msAuthBusy
      ? 'Microsoft アカウントの認証を待っています...'
      : 'Microsoftでログイン';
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
      switchAccountBtn.textContent = 'サインアウト';
      storageAccountInfoEl.textContent = `Microsoft: ${msProfile.username} (${msProfile.uuid})`;
    } else if (authMode === 'offline') {
      accountBadgeEl.textContent = `オフライン: ${offlineUsername}`;
      accountBadgeEl.className = 'ml-badge';
      switchAccountBtn.textContent = 'ログイン画面へ';
      storageAccountInfoEl.textContent = `Offline: ${offlineUsername}`;
    } else {
      accountBadgeEl.textContent = 'デモモード';
      accountBadgeEl.className = 'ml-badge';
      switchAccountBtn.textContent = 'ログイン画面へ';
      storageAccountInfoEl.textContent = '公式デモモード (--demo)';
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
    playBtn.textContent = isBusy ? 'ダウンロード・起動中...' : 'ゲームをプレイ';
    settingsBtn.disabled = isBusy;
    abortBtn.classList.toggle('is-hidden', !isBusy);
    clearCacheBtn.disabled = isBusy;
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
        ? `キャッシュ (${getActiveCacheBackend()}): ${cacheStats.fileCount.toLocaleString()} 件 · ${formatBytes(cacheStats.totalBytes)}`
        : `キャッシュ (${getActiveCacheBackend()}): 0 件`;
    cachePillEl.textContent = cacheStats.totalBytes > 0 ? `キャッシュ済み ${formatBytes(cacheStats.totalBytes)}` : '';
    storageCacheInfoEl.textContent = cacheText;

    // EULA status
    settingsEulaStatusEl.textContent = eulaRecord
      ? `同意済み (${new Date(eulaRecord.acceptedAt).toLocaleDateString('ja-JP')})`
      : '未同意（初回プレイ時に確認ダイアログが表示されます）';

    // Progress & errors
    progressSection.classList.toggle('is-hidden', !(isBusy || hasProgressActivity || launcherError));
    if (launcherError) {
      launcherErrorEl.innerHTML = `<strong>エラー:</strong> ${escapeHtml(launcherError)}`;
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

  const openEulaModal = (autoLaunchAfterAccept: boolean): void => {
    lastTriggerEl = document.activeElement as HTMLElement | null;
    launchAfterEula = autoLaunchAfterAccept;
    eulaModalOpen = true;
    eulaNoticeHost.innerHTML = buildEulaNoticeHtml(eulaRecord);
    const accepted = eulaRecord !== null;
    eulaModalCheckbox.checked = accepted;
    eulaConfirmBtn.disabled = !accepted;
    eulaConfirmBtn.textContent = autoLaunchAfterAccept ? '同意してダウンロードを開始' : '同意して続行';
    eulaRevokeBtn.classList.toggle('is-hidden', !accepted);
    eulaBackdrop.classList.remove('is-hidden');
    if (accepted) {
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
    guideModalWidget.refreshDiagnostics();
    guideModalWidget.setExtensionStatus(extStatus);
    if (step) {
      guideModalWidget.goToStep(step);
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

  const startMicrosoftSignIn = (): void => {
    if (msAuthBusy || isBusy || !extStatus.installed) return;
    void (async () => {
      msAuthError = null;
      msAuthAbort?.abort();
      msAuthAbort = new AbortController();
      msAuthBusy = true;
      activeDeviceCode = null;
      msAuthStatusText = 'Microsoft 認証コードを準備しています...';
      syncAllUI();

      try {
        const dc = await requestMicrosoftDeviceCode(DEFAULT_MS_CLIENT_ID, msAuthAbort.signal);
        activeDeviceCode = dc;
        msAuthStatusText = `${dc.verificationUri} で確認コードを入力してください...`;
        syncAllUI();

        const profile = await completeMicrosoftDeviceCodeAuth(
          dc,
          (status) => {
            msAuthStatusText = status;
            entryStatusEl.textContent = status;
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
        syncAllUI();
      }
    })();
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
    syncAllUI();
  };

  const inlineOnboarding = createOnboardingWidget(inlineOnboardingHost, {
    variant: 'inline',
    initialStep: savedOnboardingStep ?? 1,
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

  const guideModalWidget = createOnboardingWidget(guideModalHost, {
    variant: 'modal',
    initialStep: 1,
    initialExtStatus: extStatus,
    onSkipOrFinish: closeGuideModal,
    onRecheckExtension: handleRecheckExtension,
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
      entryCopyBtn.textContent = 'コピー済み';
      window.setTimeout(() => {
        entryCopyBtn.textContent = '認証コードをコピー';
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

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if (eulaModalOpen) {
      closeEulaModal();
    } else if (guideModalOpen) {
      closeGuideModal();
    } else if (settingsOpen) {
      closeSettingsModal();
    }
  });

  subscribeExtensionStatus((nextStatus) => {
    extStatus = nextStatus;
    syncAllUI();
  });
  void detectExtension(1500);

  syncAllUI();

  return {
    setCacheStats(stats) {
      cacheStats = stats;
      syncAllUI();
    },
    setProgress(progress) {
      hasProgressActivity = true;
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
        const pill = PROGRESS_PILLS.find((p) => p.id === chip.dataset.pill);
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
    },
    setBusy(busy) {
      isBusy = busy;
      syncAllUI();
    },
    setError(message) {
      launcherError = message;
      if (message) {
        hasProgressActivity = true;
      }
      syncAllUI();
    },
    setEulaRecord(record) {
      eulaRecord = record;
      syncAllUI();
    },
    setAuthProfile(profile) {
      if (profile?.mode === 'microsoft') {
        msProfile = profile;
        authMode = 'microsoft';
      } else if (profile === null && authMode === 'microsoft') {
        msProfile = null;
        enteredPlayScreen = false;
      }
      syncAllUI();
    },
    resetProgress() {
      hasProgressActivity = false;
      for (const chip of stageChips) {
        chip.classList.remove('is-active', 'is-done');
      }
      progressFillEl.style.width = '0%';
      progressTrackEl.setAttribute('aria-valuenow', '0');
      progressFileEl.textContent = '待機中...';
      progressNumbersEl.textContent = '0 / 0 files · 0 B';
      originBadge.textContent = '待機中';
      originBadge.className = 'ml-badge ml-mono';
      syncAllUI();
    },
  };
}
