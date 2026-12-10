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
import { isEnglish, L, toggleLocale } from '../i18n';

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
  getStep: () => OnboardingStep;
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
    return L(
      'スマートフォン・タブレット環境では拡張機能や WebGPU が制限されるため非対応です。PC 版 Google Chrome / Microsoft Edge / Firefox のご利用をおすすめします。',
      'Mobile and tablet browsers restrict browser extensions and WebGPU, so they are unsupported. Please use desktop Google Chrome, Microsoft Edge, or Firefox.',
    );
  }
  if (browserInfo.family === 'safari') {
    return L(
      'Safari は拡張機能仕様により現在非対応です。PC 版 Google Chrome、Microsoft Edge、または Firefox で開いてください。',
      'Safari is currently unsupported due to extension API limitations. Please open this page in desktop Google Chrome, Microsoft Edge, or Firefox.',
    );
  }
  return L(
    'お使いのブラウザでは専用拡張機能が動作しない場合があります。PC 版 Google Chrome、Microsoft Edge、または Firefox を推奨します。',
    'The helper extension may not work in this browser. Desktop Google Chrome, Microsoft Edge, or Firefox is recommended.',
  );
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
  btn.textContent = L('コピー済み', 'Copied');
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
    browserText: browserInfo.isMobile
      ? L(`${browserInfo.label} (モバイル)`, `${browserInfo.label} (Mobile)`)
      : browserInfo.label,
    browserTone: browserInfo.isSupported ? 'ok' : 'warn',
    browserBadge: browserInfo.isSupported ? L('対応', 'Supported') : L('要確認', 'Check'),
    gpuText: hasGpuApi
      ? L('WebGPU を確認中...', 'Checking WebGPU...')
      : L('WebGL2（互換モード）', 'WebGL2 (Compatibility)'),
    gpuTone: 'neutral',
    gpuBadge: hasGpuApi ? L('確認中', 'Checking') : L('互換', 'Compat'),
    coiText: coiReady
      ? L('有効 (SharedArrayBuffer)', 'Enabled (SharedArrayBuffer)')
      : L('未有効（再読み込み推奨）', 'Inactive (Reload recommended)'),
    coiTone: coiReady ? 'ok' : 'warn',
    coiBadge: coiReady ? L('正常', 'OK') : L('注意', 'Notice'),
    memoryText:
      typeof devMem === 'number' && devMem > 0
        ? L(
            `認識メモリ 約 ${devMem} GB（推奨 4 GB 以上）`,
            `Detected ~${devMem} GB RAM (4 GB+ recommended)`,
          )
        : L(
            '約 1.5〜3 GB 使用（空き 4 GB 以上推奨）',
            'Uses ~1.5–3 GB RAM (4 GB+ free recommended)',
          ),
    memoryTone: typeof devMem === 'number' && devMem > 0 ? (devMem >= 4 ? 'ok' : 'warn') : 'neutral',
    memoryBadge:
      typeof devMem === 'number' && devMem > 0
        ? devMem >= 4
          ? L('十分', 'Good')
          : L('控えめ', 'Low')
        : L('目安', 'Est.'),
  };
}

async function probeWebGpuAdapter(): Promise<{ text: string; tone: EnvTone; badge: string }> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) {
    return { text: L('WebGL2（互換モード）', 'WebGL2 (Compatibility)'), tone: 'neutral', badge: L('互換', 'Compat') };
  }
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
  if (!gpu?.requestAdapter) {
    return { text: L('WebGL2（互換モード）', 'WebGL2 (Compatibility)'), tone: 'neutral', badge: L('互換', 'Compat') };
  }

  try {
    const adapter = await Promise.race<unknown>([
      gpu.requestAdapter(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
    ]);
    if (adapter) {
      return { text: L('WebGPU 対応（高速描画）', 'WebGPU Ready (Fast)'), tone: 'ok', badge: L('最適', 'Best') };
    }
    return { text: L('WebGL2 フォールバック', 'WebGL2 Fallback'), tone: 'neutral', badge: L('互換', 'Compat') };
  } catch {
    return { text: L('WebGL2 フォールバック', 'WebGL2 Fallback'), tone: 'neutral', badge: L('互換', 'Compat') };
  }
}

function buildChromeInstallBody(chromiumUrl: string, hasPublishedStore: boolean): string {
  const safeUrl = escapeHtml(chromiumUrl);
  const copyLabel = L('URL をコピー', 'Copy URL');
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>
        ${L(
          'ダウンロードした <code>monalauncher-web-helper.zip</code> を右クリックなどでフォルダへ展開します。',
          'Extract the downloaded <code>monalauncher-web-helper.zip</code> into a folder.',
        )}
      </li>
      <li>
        ${L('アドレスバーに', 'Open')}
        <span class="ml-step-inline">
          <code>${safeUrl}</code>
          <button
            type="button"
            class="ml-btn ml-btn-subtle ml-btn-sm ml-copy-inline-btn"
            data-copy-text="${safeUrl}"
            data-default-label="${copyLabel}"
          >
            ${copyLabel}
          </button>
        </span>
        ${L(
          'を入力して開き、右上の「<strong>デベロッパー モード</strong>」を ON にします。',
          'in the address bar and turn on <strong>Developer mode</strong> in the top-right corner.',
        )}
      </li>
      <li>
        ${L(
          '「<strong>パッケージ化されていない拡張機能を読み込む</strong>」をクリックし、展開したフォルダを選択します。',
          'Click <strong>Load unpacked</strong> and select the extracted folder.',
        )}
      </li>
    </ol>
  `;

  if (hasPublishedStore && EXTENSION_CHROME_STORE_URL) {
    return `
      <p class="ml-muted" style="margin:0;">
        ${L(
          'Google Chrome / Microsoft Edge のどちらでも Chrome Web Store から 1 クリックで追加できます。追加後は「導入済み・再確認」を押してください。',
          'Install in one click from the Chrome Web Store on both Google Chrome and Microsoft Edge. Afterward, click "Installed · Recheck".',
        )}
      </p>
      <div class="ml-onboarding-cta-row">
        <a
          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary"
        >
          ${L('Chrome Web Store で追加（1 クリック）', 'Add from Chrome Web Store (1-Click)')} &#8599;
        </a>
      </div>
      <details class="ml-onboarding-details">
        <summary>${L('手動（ZIP）で導入する場合', 'Install manually via ZIP')}</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_DOWNLOAD_URL}"
              download="monalauncher-web-helper.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              ${L('拡張機能 ZIP をダウンロード (Chrome / Edge)', 'Download Extension ZIP (Chrome / Edge)')}
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>
    `;
  }

  return `
    <p class="ml-muted" style="margin:0;">
      ${L(
        'Chrome Web Store は公開準備中です。公開までは下の ZIP から約 1 分で安全に導入できます。',
        'Chrome Web Store listing is coming soon. Until then, you can install safely from the ZIP below in about a minute.',
      )}
    </p>
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_DOWNLOAD_URL}"
        download="monalauncher-web-helper.zip"
        class="ml-btn ml-btn-primary"
      >
        ${L('拡張機能 ZIP をダウンロード (Chrome / Edge)', 'Download Extension ZIP (Chrome / Edge)')}
      </a>
    </div>
    ${manualStepsHtml}
  `;
}

function buildFirefoxInstallBody(hasPublishedAmo: boolean): string {
  const amoUrl = escapeHtml(
    isEnglish() ? EXTENSION_FIREFOX_AMO_URL.replace('/ja/', '/en-US/') : EXTENSION_FIREFOX_AMO_URL,
  );
  const ffDebugUrl = 'about:debugging#/runtime/this-firefox';
  const copyLabel = L('URL をコピー', 'Copy URL');
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>
        ${L(
          '<code>monalauncher-web-helper-firefox.zip</code> をダウンロードしてフォルダに保存します（展開しても、ZIP のままでも読み込めます）。',
          'Download <code>monalauncher-web-helper-firefox.zip</code> to a folder (works either extracted or as a ZIP).',
        )}
      </li>
      <li>
        ${L('アドレスバーに', 'Open')}
        <span class="ml-step-inline">
          <code>${ffDebugUrl}</code>
          <button
            type="button"
            class="ml-btn ml-btn-subtle ml-btn-sm ml-copy-inline-btn"
            data-copy-text="${ffDebugUrl}"
            data-default-label="${copyLabel}"
          >
            ${copyLabel}
          </button>
        </span>
        ${L('を入力して開きます。', 'in the address bar.')}
      </li>
      <li>
        ${L(
          '「<strong>一時的なアドオンを読み込む</strong>」からダウンロードした ZIP（または展開した <code>manifest.json</code>）を選択します。',
          'Click <strong>Load Temporary Add-on…</strong> and select the downloaded ZIP (or extracted <code>manifest.json</code>).',
        )}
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
          ${L('Firefox Add-ons で追加（1 クリック）', 'Add from Firefox Add-ons (1-Click)')} &#8599;
        </a>
      </div>
      <details class="ml-onboarding-details">
        <summary>${L('手動（ZIP）で導入する場合', 'Install manually via ZIP')}</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
              download="monalauncher-web-helper-firefox.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              ${L('Firefox 版 ZIP をダウンロード', 'Download Firefox ZIP')}
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>
    `;
  }

  return `
    <p class="ml-muted" style="margin:0;">
      ${L(
        'Firefox Add-ons は現在審査・公開待ちです。公開までは ZIP ファイルからすぐにお試しいただけます。',
        'Firefox Add-ons review is pending. You can install right away using the ZIP file below.',
      )}
    </p>
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
        download="monalauncher-web-helper-firefox.zip"
        class="ml-btn ml-btn-primary"
      >
        ${L('Firefox 版 ZIP をダウンロード', 'Download Firefox ZIP')}
      </a>
      <a
        href="${amoUrl}"
        target="_blank"
        rel="noopener noreferrer"
        class="ml-btn ml-btn-secondary ml-btn-sm"
      >
        ${L('Firefox Add-ons ストアページ（公開待ち）', 'Firefox Add-ons Store Page (Pending)')} &#8599;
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
          <div class="ml-brand-title-row" style="justify-content:space-between;">
            <div class="ml-brand-title-row">
              <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
              <span class="ml-badge ml-mono">${L('はじめてのガイド', 'Getting Started')}</span>
            </div>
            <button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-action="toggle-lang" title="Switch language / 言語を切り替え" aria-label="Switch language">
              ${isEnglish() ? '日本語' : 'English'}
            </button>
          </div>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'ブラウザだけで Minecraft: Java Edition 26.4 を始めるための 3 ステップ案内です（所要時間 約 1〜2 分）。',
              'A quick 3-step guide to start playing Minecraft: Java Edition 26.4 right in your browser (~1–2 min).',
            )}
          </p>
        </header>
      `
          : ''
      }

      <nav class="ml-stepper" aria-label="${L('オンボーディング手順', 'Onboarding Steps')}">
        <button type="button" class="ml-step-pill" data-step-btn="1">
          <span class="ml-step-num" aria-hidden="true">1</span>
          <span>${L('はじめに', 'Overview')}</span>
        </button>
        <button type="button" class="ml-step-pill" data-step-btn="2">
          <span class="ml-step-num" aria-hidden="true">2</span>
          <span>${L('拡張機能の導入', 'Extension Setup')}</span>
        </button>
        <button type="button" class="ml-step-pill" data-step-btn="3">
          <span class="ml-step-num" aria-hidden="true">3</span>
          <span>${L('遊び方とヒント', 'Play & Tips')}</span>
        </button>
      </nav>

      <!-- Step 1: Welcome & Environment Check -->
      <section class="ml-onboarding-panel" data-step-panel="1">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">${L('仕組みと 3 つの特徴', 'How It Works')}</h2>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'アプリのインストールや外部中継サーバーに頼らず、お使いのブラウザ上で完結します。',
              'Everything runs directly in your browser—no desktop installer or external relay server required.',
            )}
          </p>
        </div>

        <ol class="ml-onboarding-points">
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">01</span>
            <div class="ml-point-body">
              <div class="ml-point-title">${L('ブラウザだけで Java 版 26.4 が動作', 'Runs Java Edition 26.4 in Your Browser')}</div>
              <div class="ml-muted">
                ${L(
                  'WebAssembly (CheerpJ 5.0) と WebGPU / WebGL2 により、Java 実行環境を別途入れずにプレイできます。',
                  'Powered by WebAssembly (CheerpJ 5.0) and WebGPU / WebGL2—no separate Java installation needed.',
                )}
              </div>
            </div>
          </li>
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">02</span>
            <div class="ml-point-body">
              <div class="ml-point-title">${L('中継サーバーなしの直接通信で安心', 'Direct Connection — No Relay Servers')}</div>
              <div class="ml-muted">
                ${L(
                  '専用の無料拡張機能を通じて公式サーバー（Mojang / Microsoft / Fabric / Modrinth）へ直接接続します。認証情報もワールドもブラウザ内だけに保存されます。',
                  'Connects directly to official hosts (Mojang / Microsoft / Fabric / Modrinth) via the free helper extension. Credentials and worlds stay exclusively in your browser.',
                )}
              </div>
            </div>
          </li>
          <li class="ml-onboarding-point">
            <span class="ml-point-index" aria-hidden="true">03</span>
            <div class="ml-point-body">
              <div class="ml-point-title">${L('キャッシュ保存で 2 回目以降は高速起動', 'Cached Locally for Fast Re-launches')}</div>
              <div class="ml-muted">
                ${L(
                  '初回のみゲームファイル（約 577 MB）をブラウザに保存し、次回からは更新チェックだけですぐ起動できます。',
                  'Game files (~577 MB) are downloaded and cached in your browser once; future launches start right away.',
                )}
              </div>
            </div>
          </li>
        </ol>

        <div class="ml-env-section">
          <div class="ml-env-head">
            <h3 class="ml-ext-gate-title">${L('お使いの環境チェック', 'Environment Check')}</h3>
            <span class="ml-caption">${L('自動診断', 'Auto-check')}</span>
          </div>
          <div class="ml-env-grid">
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">${L('ブラウザ', 'Browser')}</span>
                <span class="${toneToBadgeClass(initialEnv.browserTone)}" data-env-badge="browser">${escapeHtml(initialEnv.browserBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="browser">${escapeHtml(initialEnv.browserText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">${L('グラフィックス API', 'Graphics API')}</span>
                <span class="${toneToBadgeClass(initialEnv.gpuTone)}" data-env-badge="gpu">${escapeHtml(initialEnv.gpuBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="gpu">${escapeHtml(initialEnv.gpuText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">${L('高速並列実行 (COI)', 'Cross-Origin Isolation (COI)')}</span>
                <span class="${toneToBadgeClass(initialEnv.coiTone)}" data-env-badge="coi">${escapeHtml(initialEnv.coiBadge)}</span>
              </div>
              <div class="ml-env-value" data-env-value="coi">${escapeHtml(initialEnv.coiText)}</div>
            </div>
            <div class="ml-env-item">
              <div class="ml-env-label-row">
                <span class="ml-caption">${L('推奨メモリ', 'Recommended Memory')}</span>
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
              ? `<button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-action="skip">${L('スキップしてログイン画面へ', 'Skip to Sign In')}</button>`
              : `<span aria-hidden="true"></span>`
          }
          <button type="button" class="ml-btn ml-btn-primary" data-action="next-1">
            ${L('次へ：拡張機能を準備する', 'Next: Set Up Extension')} &rarr;
          </button>
        </footer>
      </section>

      <!-- Step 2: Extension Setup -->
      <section class="ml-onboarding-panel is-hidden" data-step-panel="2">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">${L('専用拡張機能の導入（MonaLauncher Web Helper）', 'Install Helper Extension (MonaLauncher Web Helper)')}</h2>
        </div>

        <div class="ml-onboarding-explain">
          <div class="ml-ext-gate-title">${L('なぜ拡張機能が必要なの？安全なの？', 'Why is an extension needed? Is it safe?')}</div>
          <p class="ml-muted" style="margin:0;">
            ${L(
              '通常の Web ページはブラウザのセキュリティ制限（CORS）により Mojang や Microsoft のサーバーと直接通信できません。専用の無料拡張機能を使うことで、外部の中継サーバーを介さず公式ホストと安全に直接通信できます。個人情報の収集は一切ありません。',
              'Standard web pages cannot talk directly to Mojang or Microsoft servers due to browser CORS restrictions. This free helper extension lets your browser communicate directly with official hosts—no third-party relay server and zero personal data collection.',
            )}
          </p>
          <div>
            <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">
              ${L('プライバシーポリシーを確認', 'View Privacy Policy')} &#8599;
            </a>
          </div>
        </div>

        <div class="ml-ext-live-banner" data-ext-banner>
          <div class="ml-ext-live-text">
            <span class="ml-badge ml-mono" data-ext-banner-badge>${L('確認中', 'Checking')}</span>
            <span class="ml-muted" data-ext-banner-msg>${L('拡張機能の状態を確認しています...', 'Checking extension status...')}</span>
          </div>
          <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-action="banner-recheck">
            ${L('導入済み・再確認', 'Installed · Recheck')}
          </button>
        </div>

        <div class="ml-browser-section">
          <div class="ml-browser-tabs" role="tablist" aria-label="${L('ブラウザを選択', 'Select Browser')}">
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
            &larr; ${L('戻る', 'Back')}
          </button>
          <button type="button" class="ml-btn ml-btn-primary" data-action="next-2">
            ${L('次へ：遊び方を選ぶ', 'Next: Choose How to Play')} &rarr;
          </button>
        </footer>
      </section>

      <!-- Step 3: Play Mode & Tips -->
      <section class="ml-onboarding-panel is-hidden" data-step-panel="3">
        <div class="ml-onboarding-intro">
          <h2 class="ml-section-title">${L('遊び方を選ぶ &amp; プレイ前のヒント', 'Choose How to Play &amp; Quick Tips')}</h2>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'アカウントをお持ちの方も、まずは試したい方もすぐ始められます。',
              'Jump right in with your Microsoft account or try Demo mode first.',
            )}
          </p>
        </div>

        <div class="ml-mode-grid">
          <div class="ml-mode-card is-recommended">
            <div class="ml-mode-card-head">
              <div class="ml-mode-card-title">${L('Microsoft ログイン', 'Microsoft Sign In')}</div>
              <span class="ml-badge ml-badge-success">${L('推奨・フル版', 'Recommended · Full')}</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              ${L(
                'お持ちの Minecraft: Java Edition で制限なく遊べます（サバイバル・スキン表示・WebSocket マルチプレイ対応）。',
                'Play your own Minecraft: Java Edition without limits (Survival, custom skins, and WebSocket multiplayer supported).',
              )}
            </p>
            <div class="ml-caption ml-mode-steps">
              ${L(
                '認証手順: ① 確認コードをコピー &rarr; ② <code>microsoft.com/link</code> で入力 &rarr; ③ 自動でログイン完了',
                'Steps: 1. Copy the code &rarr; 2. Enter it at <code>microsoft.com/link</code> &rarr; 3. Signed in automatically',
              )}
            </div>
            ${
              isInline
                ? `
              <button type="button" class="ml-btn ml-btn-primary" data-action="choose-ms">
                ${L('Microsoft でログインして始める', 'Sign In with Microsoft')}
              </button>
            `
                : ''
            }
          </div>

          <div class="ml-mode-card">
            <div class="ml-mode-card-head">
              <div class="ml-mode-card-title">${L('デモモードで試す', 'Try Demo Mode')}</div>
              <span class="ml-badge">${L('アカウント不要', 'No Account Needed')}</span>
            </div>
            <p class="ml-muted" style="margin:0;">
              ${L(
                'アカウントなしですぐ動作確認できます（プレイ時間制限あり・マルチプレイ不可）。',
                'Test right away without an account (time-limited demo world, no multiplayer).',
              )}
            </p>
            <div class="ml-caption ml-mode-steps">
              ${L(
                'お使いの PC での FPS や WebGPU 動作テストにも最適です。いつでも切り替えられます。',
                'Great for checking FPS and WebGPU performance on your machine. You can switch accounts anytime.',
              )}
            </div>
            ${
              isInline
                ? `
              <button type="button" class="ml-btn ml-btn-secondary" data-action="choose-demo">
                ${L('デモで始める', 'Start Demo')}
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
              <span>${L(
                'ゲームを開始するには Step 2 の拡張機能（MonaLauncher Web Helper）の導入が必要です。',
                'Please install the MonaLauncher Web Helper extension in Step 2 before starting.',
              )}</span>
              <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-action="back-to-ext">
                ${L('Step 2 に戻る', 'Back to Step 2')}
              </button>
            </div>
          </div>
        `
            : ''
        }

        <div class="ml-tips-box">
          <h3 class="ml-ext-gate-title">${L('プレイ前の 3 つのヒント', '3 Tips Before You Play')}</h3>
          <ul class="ml-tips-list">
            <li>
              ${L(
                '<strong>初回ダウンロードは 1 回だけ:</strong> 初回は公式ファイル（約 577 MB）をブラウザ内キャッシュに保存します。通常は軽量化 Mod 付きの「Fabric（推奨）」構成がおすすめです。',
                '<strong>One-time download:</strong> Official files (~577 MB) are cached locally in your browser on first run. We recommend the "Fabric (Recommended)" profile with optimization mods.',
              )}
            </li>
            <li>
              ${L(
                '<strong>視点操作とショートカット（全画面推奨）:</strong> 画面をクリックすると視点移動が始まります。「全画面」にすると <kbd>Ctrl+W</kbd> や <kbd>Esc</kbd> もブラウザに奪われずゲームへ届きます（全画面解除は <kbd>Esc</kbd> 長押し）。',
                '<strong>Mouse look &amp; shortcuts (Fullscreen recommended):</strong> Click the canvas to lock the pointer. In Fullscreen, <kbd>Ctrl+W</kbd> and <kbd>Esc</kbd> go to the game instead of the browser (hold <kbd>Esc</kbd> to exit fullscreen).',
              )}
            </li>
            <li>
              ${L(
                '<strong>マルチプレイ対応:</strong> WebSocket 対応サーバーへ直接接続します。「設定 &rarr; マルチプレイ」から専用 Fabric サーバー Mod JAR もダウンロードできます。',
                '<strong>Multiplayer ready:</strong> Connects directly to WebSocket-enabled servers. You can also download the Fabric server mod JAR from Settings &rarr; Multiplayer.',
              )}
            </li>
          </ul>
        </div>

        <footer class="ml-onboarding-footer">
          <button type="button" class="ml-btn ml-btn-secondary" data-action="prev-3">
            &larr; ${L('戻る', 'Back')}
          </button>
          <button type="button" class="ml-btn ml-btn-primary" data-action="finish">
            ${isInline ? L('ログイン画面へ進む', 'Continue to Sign In') : L('ガイドを閉じる', 'Close Guide')}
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
      extBannerBadge.textContent = L(`導入完了 v${ver}`, `Installed v${ver}`);
      extBannerBadge.className = 'ml-badge ml-badge-success ml-mono';
      extBannerMsg.textContent = L(
        `MonaLauncher Web Helper v${ver} を検出しました。次のステップへ進めます。`,
        `MonaLauncher Web Helper v${ver} detected. You can proceed to the next step.`,
      );
    } else if (extStatus.checking) {
      extBannerBadge.textContent = L('確認中', 'Checking');
      extBannerBadge.className = 'ml-badge ml-mono';
      extBannerMsg.textContent = L('拡張機能の接続状態を確認しています...', 'Checking extension connection...');
    } else {
      extBannerBadge.textContent = L('未検出', 'Not Found');
      extBannerBadge.className = 'ml-badge ml-badge-warning ml-mono';
      extBannerMsg.textContent = L(
        '下の手順で導入すると自動で認識されます（タブに戻ると自動確認します）。',
        'Follow the steps below—it will be detected automatically when you return to this tab.',
      );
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
      envCoiBadge.textContent = coiReady ? L('正常', 'OK') : L('注意', 'Notice');
      envCoiValue.textContent = coiReady
        ? L('有効 (SharedArrayBuffer)', 'Enabled (SharedArrayBuffer)')
        : L('未有効（再読み込み推奨）', 'Inactive (Reload recommended)');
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
      const label = copyBtn.dataset.defaultLabel || L('コピー', 'Copy');
      if (text) {
        void copyTextWithFeedback(text, copyBtn, label);
      }
    });
  }

  host.querySelector('[data-action="toggle-lang"]')?.addEventListener('click', () => {
    toggleLocale();
  });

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
    getStep: () => currentStep,
    refreshDiagnostics: runDiagnostics,
  };
}
