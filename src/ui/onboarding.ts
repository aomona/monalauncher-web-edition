import {
  detectBrowserInfo,
  EXTENSION_CHROME_STORE_PUBLISHED,
  EXTENSION_CHROME_STORE_URL,
  EXTENSION_DOWNLOAD_URL,
  EXTENSION_FIREFOX_AMO_PUBLISHED,
  EXTENSION_FIREFOX_AMO_URL,
  EXTENSION_FIREFOX_DOWNLOAD_URL,
  type BrowserInfo,
  type ExtensionStatus,
} from '../extension/bridge';

export type OnboardingStep = 1 | 2 | 3;
export type OnboardingVariant = 'inline' | 'modal';

type BrowserGuideTab = 'chromium' | 'firefox';
type EnvTone = 'ok' | 'warn' | 'neutral';

export interface OnboardingWidgetOptions {
  variant: OnboardingVariant;
  initialStep?: OnboardingStep;
  initialExtStatus: ExtensionStatus;
  onSkipOrFinish: () => void;
  onChooseMicrosoft?: () => void;
  onChooseDemo?: () => void;
  onRecheckExtension: (btn: HTMLButtonElement) => void;
}

export interface OnboardingWidgetController {
  setExtensionStatus: (status: ExtensionStatus) => void;
  goToStep: (step: OnboardingStep) => void;
  refreshDiagnostics: () => void;
}

const ONBOARDING_DONE_KEY = 'mona.onboardingDone.v1';
const ONBOARDING_STEP_SESSION_KEY = 'mona.onboardingStep.v1';

export function isOnboardingCompleted(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(): void {
  try {
    window.localStorage.setItem(ONBOARDING_DONE_KEY, '1');
  } catch {
    // Ignore storage restriction
  }
  clearSavedOnboardingStep();
}

export function resetOnboardingCompleted(): void {
  try {
    window.localStorage.removeItem(ONBOARDING_DONE_KEY);
  } catch {
    // Ignore storage restriction
  }
}

export function getSavedOnboardingStep(): OnboardingStep | null {
  try {
    const raw = window.sessionStorage.getItem(ONBOARDING_STEP_SESSION_KEY);
    if (raw === '1' || raw === '2' || raw === '3') {
      return Number(raw) as OnboardingStep;
    }
  } catch {
    // Ignore storage restriction
  }
  return null;
}

export function saveOnboardingStep(step: OnboardingStep): void {
  try {
    window.sessionStorage.setItem(ONBOARDING_STEP_SESSION_KEY, String(step));
  } catch {
    // Ignore storage restriction
  }
}

export function clearSavedOnboardingStep(): void {
  try {
    window.sessionStorage.removeItem(ONBOARDING_STEP_SESSION_KEY);
  } catch {
    // Ignore storage restriction
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toneToBadgeClass(tone: EnvTone): string {
  if (tone === 'ok') return 'ml-badge ml-badge-success';
  if (tone === 'warn') return 'ml-badge ml-badge-warning';
  return 'ml-badge';
}

function getUnsupportedNotice(browserInfo: BrowserInfo): string | null {
  if (browserInfo.isSupported) return null;
  if (browserInfo.isMobile) {
    return 'スマートフォン・タブレット環境では拡張機能や WebGPU が制限されるため非対応です。PC 版 Google Chrome / Microsoft Edge / Firefox のご利用をおすすめします。';
  }
  if (browserInfo.family === 'safari') {
    return 'Safari は拡張機能仕様により現在非対応です。PC 版 Google Chrome、Microsoft Edge、または Firefox で開いてください。';
  }
  return 'お使いのブラウザでは専用拡張機能が動作しない場合があります。PC 版 Google Chrome、Microsoft Edge、または Firefox を推奨します。';
}

async function copyTextWithFeedback(
  text: string,
  btn: HTMLButtonElement,
  defaultLabel: string,
): Promise<void> {
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    // Fall back to execCommand below
  }

  if (!copied) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', 'true');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      copied = document.execCommand('copy');
      document.body.removeChild(textarea);
    } catch {
      copied = false;
    }
  }

  if (!copied) return;
  btn.textContent = 'コピー済み';
  window.setTimeout(() => {
    btn.textContent = defaultLabel;
  }, 1500);
}

interface EnvProbeSnapshot {
  browserText: string;
  browserTone: EnvTone;
  browserBadge: string;
  gpuText: string;
  gpuTone: EnvTone;
  gpuBadge: string;
  coiText: string;
  coiTone: EnvTone;
  coiBadge: string;
  memoryText: string;
  memoryTone: EnvTone;
  memoryBadge: string;
}

function getInitialEnvSnapshot(browserInfo: BrowserInfo): EnvProbeSnapshot {
  const hasGpuApi = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const coiReady = typeof window !== 'undefined' && window.crossOriginIsolated === true;
  const devMem =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
      : undefined;

  return {
    browserText: browserInfo.isMobile ? `${browserInfo.label} (モバイル)` : browserInfo.label,
    browserTone: browserInfo.isSupported ? 'ok' : 'warn',
    browserBadge: browserInfo.isSupported ? '対応' : '要確認',
    gpuText: hasGpuApi ? 'WebGPU を確認中...' : 'WebGL2（互換モード）',
    gpuTone: hasGpuApi ? 'neutral' : 'neutral',
    gpuBadge: hasGpuApi ? '確認中' : '互換',
    coiText: coiReady ? '有効 (SharedArrayBuffer)' : '未有効（再読み込み推奨）',
    coiTone: coiReady ? 'ok' : 'warn',
    coiBadge: coiReady ? '正常' : '注意',
    memoryText:
      typeof devMem === 'number' && devMem > 0
        ? `認識メモリ 約 ${devMem} GB（推奨 4 GB 以上）`
        : '約 1.5〜3 GB 使用（空き 4 GB 以上推奨）',
    memoryTone: typeof devMem === 'number' && devMem > 0 ? (devMem >= 4 ? 'ok' : 'warn') : 'neutral',
    memoryBadge: typeof devMem === 'number' && devMem > 0 ? (devMem >= 4 ? '十分' : '控えめ') : '目安',
  };
}

async function probeWebGpuAdapter(): Promise<{ text: string; tone: EnvTone; badge: string }> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return { text: 'WebGL2（互換モード）', tone: 'neutral', badge: '互換' };
  }
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
  if (!gpu?.requestAdapter) {
    return { text: 'WebGL2（互換モード）', tone: 'neutral', badge: '互換' };
  }

  try {
    const adapter = await Promise.race<unknown>([
      gpu.requestAdapter(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ]);
    if (adapter) {
      return { text: 'WebGPU 対応（高速描画）', tone: 'ok', badge: '最適' };
    }
    return { text: 'WebGL2 フォールバック', tone: 'neutral', badge: '互換' };
  } catch {
    return { text: 'WebGL2 フォールバック', tone: 'neutral', badge: '互換' };
  }
}

function buildChromeInstallBody(chromiumUrl: string, hasPublishedStore: boolean): string {
  const safeUrl = escapeHtml(chromiumUrl);
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>
        ダウンロードした <code>monalauncher-web-helper.zip</code> を右クリックなどでフォルダへ展開します。
      </li>
      <li>
        アドレスバーに
        <span class="ml-step-inline">
          <code>${safeUrl}</code>
          <button
            type="button"
            class="ml-btn ml-btn-subtle ml-btn-sm ml-copy-inline-btn"
            data-copy-text="${safeUrl}"
            data-default-label="URL をコピー"
          >
            URL をコピー
          </button>
        </span>
        を入力して開き、右上の「<strong>デベロッパー モード</strong>」を ON にします。
      </li>
      <li>
        「<strong>パッケージ化されていない拡張機能を読み込む</strong>」をクリックし、展開したフォルダを選択します。
      </li>
    </ol>
  `;

  if (hasPublishedStore && EXTENSION_CHROME_STORE_URL) {
    return `
      <p class="ml-muted" style="margin:0;">
        Google Chrome / Microsoft Edge のどちらでも Chrome Web Store から 1 クリックで追加できます。追加後は「導入済み・再確認」を押してください。
      </p>
      <div class="ml-onboarding-cta-row">
        <a
          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary"
        >
          Chrome Web Store で追加（1 クリック）&#8599;
        </a>
      </div>
      <details class="ml-onboarding-details">
        <summary>手動（ZIP）で導入する場合</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_DOWNLOAD_URL}"
              download="monalauncher-web-helper.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              拡張機能 ZIP をダウンロード (Chrome / Edge)
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>
    `;
  }

  return `
    <p class="ml-muted" style="margin:0;">
      Chrome Web Store は公開準備中です。公開までは下の ZIP から約 1 分で安全に導入できます。
    </p>
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_DOWNLOAD_URL}"
        download="monalauncher-web-helper.zip"
        class="ml-btn ml-btn-primary"
      >
        拡張機能 ZIP をダウンロード (Chrome / Edge)
      </a>
    </div>
    ${manualStepsHtml}
  `;
}

function buildFirefoxInstallBody(hasPublishedAmo: boolean): string {
  const amoUrl = escapeHtml(EXTENSION_FIREFOX_AMO_URL);
  const ffDebugUrl = 'about:debugging#/runtime/this-firefox';
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>
        <code>monalauncher-web-helper-firefox.zip</code> をダウンロードしてフォルダに保存します（展開しても、ZIP のままでも読み込めます）。
      </li>
      <li>
        アドレスバーに
        <span class="ml-step-inline">
          <code>${ffDebugUrl}</code>
          <button
            type="button"
            class="ml-btn ml-btn-subtle ml-btn-sm ml-copy-inline-btn"
            data-copy-text="${ffDebugUrl}"
            data-default-label="URL をコピー"
          >
            URL をコピー
          </button>
        </span>
        を入力して開きます。
      </li>
      <li>
        「<strong>一時的なアドオンを読み込む</strong>」からダウンロードした ZIP（または展開した <code>manifest.json</code>）を選択します。
      </li>
    </ol>
  `;

  if (hasPublishedAmo && EXTENSION_FIREFOX_AMO_URL) {
    return `
      <div class="ml-onboarding-cta-row">
        <a
          href="${amoUrl}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary"
        >
          Firefox Add-ons で追加（1 クリック）&#8599;
        </a>
      </div>
      <details class="ml-onboarding-details">
        <summary>手動（ZIP）で導入する場合</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
              download="monalauncher-web-helper-firefox.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              Firefox 版 ZIP をダウンロード
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>
    `;
  }

  return `
    <p class="ml-muted" style="margin:0;">
      Firefox Add-ons は現在審査・公開待ちです。公開までは ZIP ファイルからすぐにお試しいただけます。
    </p>
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
        download="monalauncher-web-helper-firefox.zip"
        class="ml-btn ml-btn-primary"
      >
        Firefox 版 ZIP をダウンロード
      </a>
      <a
        href="${amoUrl}"
        target="_blank"
        rel="noopener noreferrer"
        class="ml-btn ml-btn-secondary ml-btn-sm"
      >
        Firefox Add-ons ストアページ（公開待ち）&#8599;
      </a>
    </div>
    ${manualStepsHtml}
  `;
}

/**
 * Create an interactive 3-step onboarding & guide widget (inline first-run or reusable modal).
 */
export function createOnboardingWidget(
  host: HTMLElement,
  options: OnboardingWidgetOptions,
): OnboardingWidgetController {
  const browserInfo = detectBrowserInfo();
  const initialEnv = getInitialEnvSnapshot(browserInfo);
  const unsupportedNotice = getUnsupportedNotice(browserInfo);
  const chromiumUrl = browserInfo.family === 'edge' ? 'edge://extensions' : 'chrome://extensions';

  let currentStep: OnboardingStep = options.initialStep ?? 1;
  let activeBrowserTab: BrowserGuideTab = browserInfo.family === 'firefox' ? 'firefox' : 'chromium';
  let extStatus: ExtensionStatus = { ...options.initialExtStatus };
  let diagnosticsRunning = false;

  const isInline = options.variant === 'inline';

  host.innerHTML = `
    <div class="ml-onboarding-root" data-variant="${options.variant}">
      ${
        isInline
          ? `
        <header class="ml-onboarding-brand">
          <div class="ml-brand-title-row">
            <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
            <span class="ml-badge ml-mono">はじめてのガイド</span>
          </div>
          <p class="ml-muted" style="margin:0;">
            ブラウザだけで Minecraft: Java Edition 26.4 を始めるための 3 ステップ案内です（所要時間 約 1〜2 分）。
          </p>
        </header>
      `
          : ''
      }

      <nav class="ml-stepper" aria-label="オンボーディング手順">
        <button type="button" class="ml-step-pill" data-step-btn="1">
          <span class="ml-step-num" aria-hidden="true">1</span>
          <span>はじめに</span>
        </button>
        <button type="button" class="ml-step-pill" data-step-btn="2">
          <span class="ml-step-num" aria-hidden="true">2</span>
          <span>拡張機能の導入</span>
        </button>
        <button type="button" class="ml-step-pill" data-step-btn="3">
          <span class="ml-step-num" aria-hidden="true">3</span>
          <span>遊び方とヒント</span>
        </button>
      </nav>

      <!-- Step 1: Welcome & Environment Check -->
      <section class="ml-onboarding-panel" data-step-panel="1">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">仕組みと 3 つの特徴</h2>
          <p class="ml-muted" style="margin:0;">
            アプリのインストールや外部中継サーバーに頼らず、お使いのブラウザ上で完結します。
          </p>
        </div>

        <ol class="ml-onboarding-points">
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">01</span>
            <div class="ml-point-body">
              <div class="ml-point-title">ブラウザだけで Java 版 26.4 が動作</div>
              <div class="ml-muted">
                WebAssembly (CheerpJ 5.0) と WebGPU / WebGL2 により、Java 実行環境を別途入れずにプレイできます。
              </div>
            </div>
          </li>
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">02</span>
            <div class="ml-point-body">
              <div class="ml-point-title">中継サーバーなしの直接通信で安心</div>
              <div class="ml-muted">
                専用の無料拡張機能を通じて公式サーバー（Mojang / Microsoft / Fabric / Modrinth）へ直接接続します。認証情報もワールドもブラウザ内だけに保存されます。
              </div>
            </div>
          </li>
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">03</span>
            <div class="ml-point-body">
              <div class="ml-point-title">キャッシュ保存で 2 回目以降は高速起動</div>
              <div class="ml-muted">
                初回のみゲームファイル（約 577 MB）をブラウザに保存し、次回からは更新チェックだけですぐ起動できます。
              </div>
            </div>
          </li>
        </ol>

        <div class="ml-env-section">
          <div class="ml-env-head">
            <h3 class="ml-ext-gate-title">お使いの環境チェック</h3>
            <span class="ml-caption">自動診断</span>
          </div>
          <div class="ml-env-grid">
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">ブラウザ</span>
                <span class="${toneToBadgeClass(initialEnv.browserTone)}" data-env-badge="browser">${escapeHtml(initialEnv.browserBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="browser">${escapeHtml(initialEnv.browserText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">グラフィックス API</span>
                <span class="${toneToBadgeClass(initialEnv.gpuTone)}" data-env-badge="gpu">${escapeHtml(initialEnv.gpuBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="gpu">${escapeHtml(initialEnv.gpuText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">高速並列実行 (COI)</span>
                <span class="${toneToBadgeClass(initialEnv.coiTone)}" data-env-badge="coi">${escapeHtml(initialEnv.coiBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="coi">${escapeHtml(initialEnv.coiText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">推奨メモリ</span>
                <span class="${toneToBadgeClass(initialEnv.memoryTone)}" data-env-badge="memory">${escapeHtml(initialEnv.memoryBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="memory">${escapeHtml(initialEnv.memoryText)}</div>
            </div>
          </div>
          ${
            unsupportedNotice
              ? `<div class="ml-notice ml-notice-warning" data-env-unsupported>${escapeHtml(unsupportedNotice)}</div>`
              : ''
          }
        </div>

        <footer class="ml-onboarding-footer">
          ${
            isInline
              ? `<button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-action="skip">スキップしてログイン画面へ</button>`
              : `<span aria-hidden="true"></span>`
          }
          <button type="button" class="ml-btn ml-btn-primary" data-action="next-1">
            次へ：拡張機能を準備する &rarr;
          </button>
        </footer>
      </section>

      <!-- Step 2: Extension Setup -->
      <section class="ml-onboarding-panel is-hidden" data-step-panel="2">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">専用拡張機能の導入（MonaLauncher Web Helper）</h2>
        </div>

        <div class="ml-onboarding-explain">
          <div class="ml-ext-gate-title">なぜ拡張機能が必要なの？安全なの？</div>
          <p class="ml-muted" style="margin:0;">
            通常の Web ページはブラウザのセキュリティ制限（CORS）により Mojang や Microsoft のサーバーと直接通信できません。専用の無料拡張機能を使うことで、外部の中継サーバーを介さず公式ホストと安全に直接通信できます。個人情報の収集は一切ありません。
          </p>
          <div>
            <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">
              プライバシーポリシーを確認 &#8599;
            </a>
          </div>
        </div>

        <div class="ml-ext-live-banner" data-ext-banner>
          <div class="ml-ext-live-text">
            <span class="ml-badge ml-mono" data-ext-banner-badge>確認中</span>
            <span class="ml-muted" data-ext-banner-msg>拡張機能の状態を確認しています...</span>
          </div>
          <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-action="banner-recheck">
            導入済み・再確認
          </button>
        </div>

        <div class="ml-browser-section">
          <div class="ml-browser-tabs" role="tablist" aria-label="ブラウザを選択">
            <button type="button" class="ml-browser-tab" role="tab" data-browser-tab="chromium">
              Chrome / Edge
            </button>
            <button type="button" class="ml-browser-tab" role="tab" data-browser-tab="firefox">
              Firefox
            </button>
          </div>

          <div class="ml-browser-pane" data-browser-pane="chromium">
            ${buildChromeInstallBody(chromiumUrl, EXTENSION_CHROME_STORE_PUBLISHED)}
          </div>

          <div class="ml-browser-pane is-hidden" data-browser-pane="firefox">
            ${buildFirefoxInstallBody(EXTENSION_FIREFOX_AMO_PUBLISHED)}
          </div>
        </div>

        <footer class="ml-onboarding-footer">
          <button type="button" class="ml-btn ml-btn-secondary" data-action="prev-2">
            &larr; 戻る
          </button>
          <button type="button" class="ml-btn ml-btn-primary" data-action="next-2">
            次へ：遊び方を選ぶ &rarr;
          </button>
        </footer>
      </section>

      <!-- Step 3: Play Mode & Tips -->
      <section class="ml-onboarding-panel is-hidden" data-step-panel="3">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">遊び方を選ぶ &amp; プレイ前のヒント</h2>
          <p class="ml-muted" style="margin:0;">
            アカウントをお持ちの方も、まずは試したい方もすぐ始められます。
          </p>
        </div>

        <div class="ml-mode-grid">
          <div class="ml-mode-card is-recommended">
            <div class="ml-mode-card-head">
              <div class="ml-mode-card-title">Microsoft ログイン</div>
              <span class="ml-badge ml-badge-success">推奨・フル版</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              お持ちの Minecraft: Java Edition で制限なく遊べます（サバイバル・スキン表示・WebSocket マルチプレイ対応）。
            </p>
            <div class="ml-caption ml-mode-steps">
              認証手順: ① 確認コードをコピー &rarr; ② <code>microsoft.com/link</code> で入力 &rarr; ③ 自動でログイン完了
            </div>
            ${
              isInline
                ? `
              <button type="button" class="ml-btn ml-btn-primary" data-action="choose-ms">
                Microsoft でログインして始める
              </button>
            `
                : ''
            }
          </div>

          <div class="ml-mode-card">
            <div class="ml-mode-card-head">
              <div class="ml-mode-card-title">デモモードで試す</div>
              <span class="ml-badge">アカウント不要</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              アカウントなしですぐ動作確認できます（プレイ時間制限あり・マルチプレイ不可）。
            </p>
            <div class="ml-caption ml-mode-steps">
              お使いの PC での FPS や WebGPU 動作テストにも最適です。いつでも切り替えられます。
            </div>
            ${
              isInline
                ? `
              <button type="button" class="ml-btn ml-btn-secondary" data-action="choose-demo">
                デモで始める
              </button>
            `
                : ''
            }
          </div>
        </div>

        ${
          isInline
            ? `
          <div class="ml-notice ml-notice-warning is-hidden" data-step3-ext-warn>
            <div class="ml-step3-warn-row">
              <span>ゲームを開始するには Step 2 の拡張機能（MonaLauncher Web Helper）の導入が必要です。</span>
              <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-action="back-to-ext">
                Step 2 に戻る
              </button>
            </div>
          </div>
        `
            : ''
        }

        <div class="ml-tips-box">
          <h3 class="ml-ext-gate-title">プレイ前の 3 つのヒント</h3>
          <ul class="ml-tips-list">
            <li>
              <strong>初回ダウンロードは 1 回だけ:</strong> 初回は公式ファイル（約 577 MB）をブラウザ内キャッシュに保存します。通常は軽量化 Mod 付きの「Fabric（推奨）」構成がおすすめです。
            </li>
            <li>
              <strong>視点操作とショートカット（全画面推奨）:</strong> 画面をクリックすると視点移動が始まります。「全画面」にすると <kbd>Ctrl+W</kbd> や <kbd>Esc</kbd> もブラウザに奪われずゲームへ届きます（全画面解除は <kbd>Esc</kbd> 長押し）。
            </li>
            <li>
              <strong>マルチプレイ対応:</strong> WebSocket 対応サーバーへ直接接続します。「設定 &rarr; マルチプレイ」から専用 Fabric サーバー Mod JAR もダウンロードできます。
            </li>
          </ul>
        </div>

        <footer class="ml-onboarding-footer">
          <button type="button" class="ml-btn ml-btn-secondary" data-action="prev-3">
            &larr; 戻る
          </button>
          <button type="button" class="ml-btn ml-btn-primary" data-action="finish">
            ${isInline ? 'ログイン画面へ進む' : 'ガイドを閉じる'}
          </button>
        </footer>
      </section>
    </div>
  `;

  const stepBtns = host.querySelectorAll<HTMLButtonElement>('[data-step-btn]');
  const stepPanels = host.querySelectorAll<HTMLElement>('[data-step-panel]');
  const browserTabBtns = host.querySelectorAll<HTMLButtonElement>('[data-browser-tab]');
  const browserPanes = host.querySelectorAll<HTMLElement>('[data-browser-pane]');

  const envGpuBadge = host.querySelector<HTMLElement>('[data-env-badge="gpu"]');
  const envGpuValue = host.querySelector<HTMLElement>('[data-env-value="gpu"]');
  const envCoiBadge = host.querySelector<HTMLElement>('[data-env-badge="coi"]');
  const envCoiValue = host.querySelector<HTMLElement>('[data-env-value="coi"]');

  const extBannerEl = host.querySelector<HTMLElement>('[data-ext-banner]')!;
  const extBannerBadge = host.querySelector<HTMLElement>('[data-ext-banner-badge]')!;
  const extBannerMsg = host.querySelector<HTMLElement>('[data-ext-banner-msg]')!;
  const bannerRecheckBtn = host.querySelector<HTMLButtonElement>('[data-action="banner-recheck"]')!;

  const chooseMsBtn = host.querySelector<HTMLButtonElement>('[data-action="choose-ms"]');
  const chooseDemoBtn = host.querySelector<HTMLButtonElement>('[data-action="choose-demo"]');
  const step3ExtWarn = host.querySelector<HTMLElement>('[data-step3-ext-warn]');
  const finishBtn = host.querySelector<HTMLButtonElement>('[data-action="finish"]')!;

  const syncStepUI = (): void => {
    for (const btn of stepBtns) {
      const stepNum = Number(btn.dataset.stepBtn) as OnboardingStep;
      const isActive = stepNum === currentStep;
      const isDone =
        stepNum < currentStep || (stepNum === 2 && extStatus.installed && currentStep !== 2);
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-done', isDone && !isActive);
      if (isActive) {
        btn.setAttribute('aria-current', 'step');
      } else {
        btn.removeAttribute('aria-current');
      }
    }

    for (const panel of stepPanels) {
      const panelStep = Number(panel.dataset.stepPanel) as OnboardingStep;
      panel.classList.toggle('is-hidden', panelStep !== currentStep);
    }
  };

  const syncBrowserTabUI = (): void => {
    for (const btn of browserTabBtns) {
      const tab = btn.dataset.browserTab as BrowserGuideTab;
      const active = tab === activeBrowserTab;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
    for (const pane of browserPanes) {
      const tab = pane.dataset.browserPane as BrowserGuideTab;
      pane.classList.toggle('is-hidden', tab !== activeBrowserTab);
    }
  };

  const syncExtensionUI = (): void => {
    extBannerEl.classList.toggle('is-ready', extStatus.installed);
    bannerRecheckBtn.classList.toggle('is-hidden', extStatus.installed);

    if (extStatus.installed) {
      const ver = extStatus.version ?? '1.0.0';
      extBannerBadge.textContent = `導入完了 v${ver}`;
      extBannerBadge.className = 'ml-badge ml-badge-success ml-mono';
      extBannerMsg.textContent = `MonaLauncher Web Helper v${ver} を検出しました。次のステップへ進めます。`;
    } else if (extStatus.checking) {
      extBannerBadge.textContent = '確認中';
      extBannerBadge.className = 'ml-badge ml-mono';
      extBannerMsg.textContent = '拡張機能の接続状態を確認しています...';
    } else {
      extBannerBadge.textContent = '未検出';
      extBannerBadge.className = 'ml-badge ml-badge-warning ml-mono';
      extBannerMsg.textContent = '下の手順で導入すると自動で認識されます（タブに戻ると自動確認します）。';
    }

    const canLaunchAuth = extStatus.installed && !extStatus.checking;
    if (chooseMsBtn) chooseMsBtn.disabled = !canLaunchAuth;
    if (chooseDemoBtn) chooseDemoBtn.disabled = !canLaunchAuth;
    if (step3ExtWarn) {
      step3ExtWarn.classList.toggle('is-hidden', extStatus.installed || extStatus.checking);
    }

    if (isInline) {
      finishBtn.className = extStatus.installed ? 'ml-btn ml-btn-secondary' : 'ml-btn ml-btn-primary';
    }
    syncStepUI();
  };

  const runDiagnostics = (): void => {
    if (diagnosticsRunning) return;
    diagnosticsRunning = true;

    const coiReady = typeof window !== 'undefined' && window.crossOriginIsolated === true;
    if (envCoiBadge && envCoiValue) {
      envCoiBadge.className = toneToBadgeClass(coiReady ? 'ok' : 'warn');
      envCoiBadge.textContent = coiReady ? '正常' : '注意';
      envCoiValue.textContent = coiReady ? '有効 (SharedArrayBuffer)' : '未有効（再読み込み推奨）';
    }

    void probeWebGpuAdapter()
      .then((res) => {
        if (envGpuBadge && envGpuValue) {
          envGpuBadge.className = toneToBadgeClass(res.tone);
          envGpuBadge.textContent = res.badge;
          envGpuValue.textContent = res.text;
        }
      })
      .finally(() => {
        diagnosticsRunning = false;
      });
  };

  const goToStep = (step: OnboardingStep): void => {
    currentStep = step;
    if (isInline) {
      if (step === 1) {
        clearSavedOnboardingStep();
      } else {
        saveOnboardingStep(step);
      }
    }
    syncStepUI();
  };

  // Wire stepper tabs
  for (const btn of stepBtns) {
    btn.addEventListener('click', () => {
      const step = Number(btn.dataset.stepBtn) as OnboardingStep;
      if (step === 1 || step === 2 || step === 3) {
        goToStep(step);
      }
    });
  }

  // Wire browser guide tabs
  for (const btn of browserTabBtns) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.browserTab as BrowserGuideTab | undefined;
      if (tab === 'chromium' || tab === 'firefox') {
        activeBrowserTab = tab;
        syncBrowserTabUI();
      }
    });
  }

  // Wire copy URL buttons
  for (const copyBtn of host.querySelectorAll<HTMLButtonElement>('[data-copy-text]')) {
    copyBtn.addEventListener('click', () => {
      const text = copyBtn.dataset.copyText || '';
      const label = copyBtn.dataset.defaultLabel || 'コピー';
      if (text) {
        void copyTextWithFeedback(text, copyBtn, label);
      }
    });
  }

  // Wire step navigation & actions
  host.querySelector('[data-action="skip"]')?.addEventListener('click', () => {
    markOnboardingCompleted();
    options.onSkipOrFinish();
  });
  host.querySelector('[data-action="next-1"]')?.addEventListener('click', () => goToStep(2));
  host.querySelector('[data-action="prev-2"]')?.addEventListener('click', () => goToStep(1));
  host.querySelector('[data-action="next-2"]')?.addEventListener('click', () => goToStep(3));
  host.querySelector('[data-action="prev-3"]')?.addEventListener('click', () => goToStep(2));
  host.querySelector('[data-action="back-to-ext"]')?.addEventListener('click', () => goToStep(2));

  finishBtn.addEventListener('click', () => {
    if (isInline) {
      markOnboardingCompleted();
    }
    options.onSkipOrFinish();
  });

  chooseMsBtn?.addEventListener('click', () => {
    if (!extStatus.installed || extStatus.checking) return;
    markOnboardingCompleted();
    options.onChooseMicrosoft?.();
  });

  chooseDemoBtn?.addEventListener('click', () => {
    if (!extStatus.installed || extStatus.checking) return;
    markOnboardingCompleted();
    options.onChooseDemo?.();
  });

  for (const recheckBtn of host.querySelectorAll<HTMLButtonElement>(
    '[data-action="recheck"], [data-action="banner-recheck"]',
  )) {
    recheckBtn.addEventListener('click', () => {
      options.onRecheckExtension(recheckBtn);
    });
  }

  syncBrowserTabUI();
  syncExtensionUI();
  runDiagnostics();

  return {
    setExtensionStatus(status) {
      extStatus = { ...status };
      syncExtensionUI();
    },
    goToStep,
    refreshDiagnostics: runDiagnostics,
  };
}
