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

export type OnboardingStep = 1 | 2;
export type OnboardingVariant = 'inline' | 'modal';

type BrowserGuideTab = 'chromium' | 'firefox';

export interface OnboardingWidgetOptions {
  variant: OnboardingVariant;
  initialStep?: OnboardingStep;
  initialExtStatus: ExtensionStatus;
  onSkipOrFinish: () => void;
  onRecheckExtension: (btn: HTMLButtonElement) => void;
}

export interface OnboardingWidgetController {
  setExtensionStatus: (status: ExtensionStatus) => void;
  goToStep: (step: OnboardingStep) => void;
  getStep: () => OnboardingStep;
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
    if (raw === '1' || raw === '2') {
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

function getEnvironmentWarnings(browserInfo: BrowserInfo, extInstalled: boolean): string[] {
  const warnings: string[] = [];
  if (!browserInfo.isSupported && !extInstalled) {
    if (browserInfo.isAndroid) {
      warnings.push(
        L(
          'Android では Firefox for Android で開くと、Firefox Add-ons から拡張機能を直接追加してプレイできます（Chrome for Android は拡張機能非対応）。',
          'On Android, open this page in Firefox for Android to install the extension directly from Firefox Add-ons (Chrome for Android does not support extensions).',
        ),
      );
    } else if (browserInfo.isIOS) {
      warnings.push(
        L(
          'iOS / iPadOS ブラウザは公式拡張機能に非対応のため、現在サポート対象外です。Android 版 Firefox または PC 版 Chrome / Edge / Firefox でご利用ください。',
          'iOS / iPadOS browsers do not support the required browser extension. Please use Firefox for Android or desktop Chrome, Edge, or Firefox.',
        ),
      );
    } else if (browserInfo.isMobile) {
      warnings.push(
        L(
          'モバイル環境では Android 版 Firefox の利用を推奨します（拡張機能対応）。',
          'On mobile devices, Firefox for Android is recommended for extension support.',
        ),
      );
    } else if (browserInfo.family === 'safari') {
      warnings.push(
        L(
          'Safari は非対応です。PC 版 Chrome / Edge / Firefox で開いてください。',
          'Safari is unsupported. Please open in desktop Chrome, Edge, or Firefox.',
        ),
      );
    } else {
      warnings.push(
        L(
          'PC 版 Chrome / Edge / Firefox、または Android 版 Firefox の利用を推奨します。',
          'Desktop Chrome, Edge, Firefox, or Firefox for Android is recommended.',
        ),
      );
    }
  }
  const coiReady = typeof window !== 'undefined' && window.crossOriginIsolated === true;
  if (!coiReady) {
    warnings.push(
      L(
        '並列実行 (COI) が未有効です。ページを再読み込みしてください。',
        'Cross-Origin Isolation (COI) is inactive. Try reloading the page.',
      ),
    );
  }
  return warnings;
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

function buildChromeInstallBody(chromiumUrl: string, hasPublishedStore: boolean): string {
  const safeUrl = escapeHtml(chromiumUrl);
  const copyLabel = L('コピー', 'Copy');
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>${L('ZIP を展開します。', 'Extract the downloaded ZIP.')}</li>
      <li>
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
        ${L('を開き「デベロッパー モード」を ON にします。', '— enable Developer mode.')}
      </li>
      <li>${L('「パッケージ化されていない拡張機能を読み込む」から展開フォルダを選択します。', 'Click "Load unpacked" and select the extracted folder.')}</li>
    </ol>
  `;

  if (hasPublishedStore && EXTENSION_CHROME_STORE_URL) {
    return `
      <div class="ml-onboarding-cta-row">
        <a
          href="${escapeHtml(EXTENSION_CHROME_STORE_URL)}"
          target="_blank"
          rel="noopener noreferrer"
          class="ml-btn ml-btn-primary"
        >
          ${L('Chrome Web Store で追加', 'Add from Chrome Web Store')} &#8599;
        </a>
      </div>
      <details class="ml-onboarding-details">
        <summary>${L('手動 ZIP で導入', 'Install manually (ZIP)')}</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_DOWNLOAD_URL}"
              download="monalauncher-web-helper.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              ${L('ZIP をダウンロード', 'Download ZIP')}
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>
    `;
  }

  return `
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_DOWNLOAD_URL}"
        download="monalauncher-web-helper.zip"
        class="ml-btn ml-btn-primary"
      >
        ${L('拡張機能 ZIP をダウンロード', 'Download Extension ZIP')}
      </a>
    </div>
    ${manualStepsHtml}
  `;
}

function buildFirefoxInstallBody(hasPublishedAmo: boolean, isAndroid: boolean): string {
  const amoUrl = escapeHtml(
    isEnglish() ? EXTENSION_FIREFOX_AMO_URL.replace('/ja/', '/en-US/') : EXTENSION_FIREFOX_AMO_URL,
  );
  const ffDebugUrl = 'about:debugging#/runtime/this-firefox';
  const copyLabel = L('コピー', 'Copy');
  const manualStepsHtml = `
    <ol class="ml-step-list">
      <li>${L('ZIP を保存します。', 'Download the Firefox ZIP.')}</li>
      <li>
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
        ${L('を開きます。', 'in the address bar.')}
      </li>
      <li>${L('「一時的なアドオンを読み込む」から ZIP を選択します。', 'Click "Load Temporary Add-on…" and select the ZIP.')}</li>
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
          ${L('Firefox Add-ons で追加', 'Add from Firefox Add-ons')} &#8599;
        </a>
      </div>
      ${
        isAndroid
          ? `<p class="ml-muted" style="margin:0;">${L(
              'Firefox for Android で上記リンクを開き「Firefox に追加」をタップ後、このタブへ戻ってください。',
              'Open the link above in Firefox for Android, tap "Add to Firefox", then return to this tab.',
            )}</p>`
          : `<details class="ml-onboarding-details">
        <summary>${L('手動 ZIP で導入', 'Install manually (ZIP)')}</summary>
        <div class="ml-onboarding-details-body">
          <div style="margin-bottom:10px;">
            <a
              href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
              download="monalauncher-web-helper-firefox.zip"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              ${L('ZIP をダウンロード', 'Download ZIP')}
            </a>
          </div>
          ${manualStepsHtml}
        </div>
      </details>`
      }
    `;
  }

  return `
    <div class="ml-onboarding-cta-row">
      <a
        href="${EXTENSION_FIREFOX_DOWNLOAD_URL}"
        download="monalauncher-web-helper-firefox.zip"
        class="ml-btn ml-btn-primary"
      >
        ${L('Firefox 版 ZIP をダウンロード', 'Download Firefox ZIP')}
      </a>
    </div>
    ${manualStepsHtml}
  `;
}

/**
 * Create a compact 2-step onboarding & guide widget (inline first-run or reusable modal).
 */
export function createOnboardingWidget(
  host: HTMLElement,
  options: OnboardingWidgetOptions,
): OnboardingWidgetController {
  const browserInfo = detectBrowserInfo();
  const chromiumUrl = browserInfo.family === 'edge' ? 'edge://extensions' : 'chrome://extensions';

  let currentStep: OnboardingStep = options.initialStep ?? 1;
  let activeBrowserTab: BrowserGuideTab =
    browserInfo.family === 'firefox' || browserInfo.isAndroid ? 'firefox' : 'chromium';
  let extStatus: ExtensionStatus = { ...options.initialExtStatus };
  const envWarnings = getEnvironmentWarnings(browserInfo, extStatus.installed);

  const isInline = options.variant === 'inline';

  host.innerHTML = `
    <div class="ml-onboarding-root" data-variant="${options.variant}">
      ${
        isInline
          ? `
        <header class="ml-onboarding-brand">
          <div class="ml-brand-title-row" style="justify-content:space-between;">
            <h1 class="ml-page-title">MonaLauncher Web Edition</h1>
            <button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-action="toggle-lang" title="Switch language / 言語を切り替え" aria-label="Switch language">
              ${isEnglish() ? '日本語' : 'English'}
            </button>
          </div>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'ブラウザで Minecraft: Java Edition 26.4 をプレイするための準備',
              'Quick setup to play Minecraft: Java Edition 26.4 in your browser',
            )}
          </p>
        </header>
      `
          : ''
      }

      <nav class="ml-stepper" aria-label="${L('ガイド手順', 'Guide Steps')}">
        <button type="button" class="ml-step-pill" data-step-btn="1">
          <span class="ml-step-num" aria-hidden="true">1</span>
          <span>${L('拡張機能の導入', 'Extension Setup')}</span>
        </button>
        <button type="button" class="ml-step-pill" data-step-btn="2">
          <span class="ml-step-num" aria-hidden="true">2</span>
          <span>${L('プレイのヒント', 'Quick Tips')}</span>
        </button>
      </nav>

      <!-- Step 1: Extension Setup -->
      <section class="ml-onboarding-panel" data-step-panel="1">
        <div class="ml-notice ml-notice-warning${envWarnings.length === 0 ? ' is-hidden' : ''}" data-env-warnings>${envWarnings.map(escapeHtml).join('<br />')}</div>

        <div class="ml-ext-live-banner" data-ext-banner>
          <div class="ml-ext-live-text">
            <span class="ml-badge ml-mono" data-ext-banner-badge>${L('確認中', 'Checking')}</span>
            <span class="ml-muted" data-ext-banner-msg>${L('確認中...', 'Checking...')}</span>
          </div>
          <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-action="banner-recheck">
            ${L('再確認', 'Recheck')}
          </button>
        </div>

        <div class="ml-browser-section">
          <div class="ml-browser-tabs" role="tablist" aria-label="${L('ブラウザを選択', 'Select Browser')}">
            <button type="button" class="ml-browser-tab" role="tab" data-browser-tab="chromium">
              Chrome / Edge
            </button>
            <button type="button" class="ml-browser-tab" role="tab" data-browser-tab="firefox">
              Firefox${browserInfo.isAndroid ? ' (Android)' : ''}
            </button>
          </div>

          <div class="ml-browser-pane" data-browser-pane="chromium">
            ${buildChromeInstallBody(chromiumUrl, EXTENSION_CHROME_STORE_PUBLISHED)}
          </div>

          <div class="ml-browser-pane is-hidden" data-browser-pane="firefox">
            ${buildFirefoxInstallBody(EXTENSION_FIREFOX_AMO_PUBLISHED, browserInfo.isAndroid)}
          </div>
        </div>

        <details class="ml-onboarding-details">
          <summary>${L('なぜ拡張機能が必要？', 'Why is an extension needed?')}</summary>
          <div class="ml-onboarding-details-body" style="display:flex;flex-direction:column;gap:8px;">
            <p class="ml-muted" style="margin:0;">
              ${L(
                'ブラウザの CORS 制限を回避し、外部中継サーバーを使わず Mojang / Microsoft へ直接接続するためです。個人情報は一切収集しません。',
                'Allows direct communication with Mojang and Microsoft servers without a third-party relay. Zero personal data is collected.',
              )}
            </p>
            <div>
              <a href="/privacy.html" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">
                ${L('プライバシーポリシー', 'Privacy Policy')} &#8599;
              </a>
            </div>
          </div>
        </details>

        <footer class="ml-onboarding-footer">
          ${
            isInline
              ? `<button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-action="skip">${L('スキップ', 'Skip')}</button>`
              : `<span aria-hidden="true"></span>`
          }
          <button type="button" class="ml-btn ml-btn-primary" data-action="next-1">
            ${L('プレイのヒント', 'Quick Tips')} &rarr;
          </button>
        </footer>
      </section>

      <!-- Step 2: Quick Tips -->
      <section class="ml-onboarding-panel is-hidden" data-step-panel="2">
        <div class="ml-tips-box">
          <ul class="ml-tips-list">
            <li>
              ${L(
                '<strong>キャッシュ:</strong> 初回のみ約 577 MB をブラウザへ保存し、2 回目以降は高速起動します。',
                '<strong>Caching:</strong> ~577 MB is cached locally on first launch for faster future starts.',
              )}
            </li>
            <li>
              ${L(
                '<strong>操作・全画面:</strong> PC ではクリックで視点ロック（全画面中は <kbd>Esc</kbd> 長押しで解除）。スマホ・タブレットでは仮想スティックと画面ドラッグのタッチ操作（横画面・全画面推奨）に対応しています。',
                '<strong>Controls &amp; Fullscreen:</strong> On desktop, click to lock pointer (hold <kbd>Esc</kbd> to exit fullscreen). On phones &amp; tablets, touch controls activate automatically (landscape fullscreen recommended).',
              )}
            </li>
            <li>
              ${L(
                '<strong>マルチプレイ:</strong> WebSocket 対応サーバーへ直接接続します（サーバー Mod は設定 → マルチプレイから取得）。',
                '<strong>Multiplayer:</strong> Connects directly to WebSocket-enabled servers (server mod available in Settings → Multiplayer).',
              )}
            </li>
          </ul>
        </div>

        <footer class="ml-onboarding-footer">
          <button type="button" class="ml-btn ml-btn-secondary" data-action="prev-2">
            &larr; ${L('戻る', 'Back')}
          </button>
          <button type="button" class="ml-btn ml-btn-primary" data-action="finish">
            ${isInline ? L('ログイン画面へ', 'Continue to Sign In') : L('閉じる', 'Close')}
          </button>
        </footer>
      </section>
    </div>
  `;

  const stepBtns = host.querySelectorAll<HTMLButtonElement>('[data-step-btn]');
  const stepPanels = host.querySelectorAll<HTMLElement>('[data-step-panel]');
  const browserTabBtns = host.querySelectorAll<HTMLButtonElement>('[data-browser-tab]');
  const browserPanes = host.querySelectorAll<HTMLElement>('[data-browser-pane]');

  const envWarningsEl = host.querySelector<HTMLElement>('[data-env-warnings]')!;
  const extBannerEl = host.querySelector<HTMLElement>('[data-ext-banner]')!;
  const extBannerBadge = host.querySelector<HTMLElement>('[data-ext-banner-badge]')!;
  const extBannerMsg = host.querySelector<HTMLElement>('[data-ext-banner-msg]')!;
  const bannerRecheckBtn = host.querySelector<HTMLButtonElement>('[data-action="banner-recheck"]')!;
  const next1Btn = host.querySelector<HTMLButtonElement>('[data-action="next-1"]')!;
  const finishBtn = host.querySelector<HTMLButtonElement>('[data-action="finish"]')!;

  const syncStepUI = (): void => {
    for (const btn of stepBtns) {
      const stepNum = Number(btn.dataset.stepBtn) as OnboardingStep;
      const isActive = stepNum === currentStep;
      const isDone =
        stepNum < currentStep || (stepNum === 1 && extStatus.installed && currentStep !== 1);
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
    const nextWarnings = getEnvironmentWarnings(browserInfo, extStatus.installed);
    envWarningsEl.innerHTML = nextWarnings.map(escapeHtml).join('<br />');
    envWarningsEl.classList.toggle('is-hidden', nextWarnings.length === 0);

    extBannerEl.classList.toggle('is-ready', extStatus.installed);
    bannerRecheckBtn.classList.toggle('is-hidden', extStatus.installed);

    if (extStatus.installed) {
      const ver = extStatus.version ?? '1.0.1';
      extBannerBadge.textContent = L(`導入済み v${ver}`, `Installed v${ver}`);
      extBannerBadge.className = 'ml-badge ml-badge-success ml-mono';
      extBannerMsg.textContent = L('準備完了です。', 'Ready to go.');
    } else if (extStatus.checking) {
      extBannerBadge.textContent = L('確認中', 'Checking');
      extBannerBadge.className = 'ml-badge ml-mono';
      extBannerMsg.textContent = L('拡張機能を確認しています...', 'Checking extension...');
    } else {
      extBannerBadge.textContent = L('未検出', 'Not Found');
      extBannerBadge.className = 'ml-badge ml-badge-warning ml-mono';
      extBannerMsg.textContent = L(
        '導入後、このタブに戻ると自動で認識します。',
        'Auto-detected when you return to this tab.',
      );
    }

    syncStepUI();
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

  for (const btn of stepBtns) {
    btn.addEventListener('click', () => {
      const step = Number(btn.dataset.stepBtn) as OnboardingStep;
      if (step === 1 || step === 2) {
        goToStep(step);
      }
    });
  }

  for (const btn of browserTabBtns) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.browserTab as BrowserGuideTab | undefined;
      if (tab === 'chromium' || tab === 'firefox') {
        activeBrowserTab = tab;
        syncBrowserTabUI();
      }
    });
  }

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

  host.querySelector('[data-action="skip"]')?.addEventListener('click', () => {
    markOnboardingCompleted();
    options.onSkipOrFinish();
  });
  next1Btn.addEventListener('click', () => goToStep(2));
  host.querySelector('[data-action="prev-2"]')?.addEventListener('click', () => goToStep(1));

  finishBtn.addEventListener('click', () => {
    if (isInline) {
      markOnboardingCompleted();
    }
    options.onSkipOrFinish();
  });

  bannerRecheckBtn.addEventListener('click', () => {
    options.onRecheckExtension(bannerRecheckBtn);
  });

  syncBrowserTabUI();
  syncExtensionUI();

  return {
    setExtensionStatus(status) {
      extStatus = { ...status };
      syncExtensionUI();
    },
    goToStep,
    getStep: () => currentStep,
  };
}
