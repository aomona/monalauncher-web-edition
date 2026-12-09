export const EULA_VERSION = '2026-09-eula-v1';
export const EULA_STORAGE_KEY = 'mineweb.eula.acceptance.v1';

export interface EulaAcceptance {
  accepted: true;
  version: string;
  acceptedAt: string;
}

export interface RenderEulaOptions {
  onAccepted: (record: EulaAcceptance) => void;
  previousRecord?: EulaAcceptance | null;
  onCancelReview?: () => void;
}

export function getEulaAcceptance(): EulaAcceptance | null {
  try {
    const raw = window.localStorage.getItem(EULA_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      (parsed as Record<string, unknown>).accepted === true &&
      (parsed as Record<string, unknown>).version === EULA_VERSION &&
      typeof (parsed as Record<string, unknown>).acceptedAt === 'string'
    ) {
      return parsed as EulaAcceptance;
    }
    return null;
  } catch {
    return null;
  }
}

export function isEulaAccepted(): boolean {
  return getEulaAcceptance() !== null;
}

export function acceptEula(): EulaAcceptance {
  const record: EulaAcceptance = {
    accepted: true,
    version: EULA_VERSION,
    acceptedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(EULA_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Fallback if storage is restricted; runtime continues with in-memory record
  }
  return record;
}

export function revokeEula(): void {
  try {
    window.localStorage.removeItem(EULA_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatAcceptedTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('ja-JP');
  } catch {
    return iso;
  }
}

export function buildEulaNoticeHtml(record: EulaAcceptance | null): string {
  return `
    ${
      record
        ? `
      <div class="ml-notice ml-notice-info">
        <strong>現在の同意記録</strong>
        <span class="ml-caption ml-mono">
          Version: ${escapeHtml(record.version)} · 同意日時: ${escapeHtml(formatAcceptedTime(record.acceptedAt))}
        </span>
      </div>
    `
        : ''
    }
    <div class="ml-notice">
      <p style="margin:0;">
        <strong>MonaLauncher Web Edition</strong> は CheerpJ 5.0 を用いてブラウザ上で動作する非公式ランチャーです。
        Minecraft の公式製品ではなく、Mojang AB または Microsoft による承認・提携はありません。
      </p>
      <p style="margin:0;" class="ml-muted">
        ゲーム本体・ライブラリ・アセットは公式サーバーから利用者のブラウザへ直接ダウンロード・SHA-1 検証され、ブラウザ内キャッシュのみに保存されます。
      </p>
    </div>
    <div class="ml-links-row">
      <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/ja-jp/eula" target="_blank" rel="noopener noreferrer">
        Minecraft EULA（日本語公式）&#8599;
      </a>
      <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/en-us/eula" target="_blank" rel="noopener noreferrer">
        Official EULA (EN) &#8599;
      </a>
      <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/en-us/usage-guidelines" target="_blank" rel="noopener noreferrer">
        Usage Guidelines &#8599;
      </a>
    </div>
  `;
}

export function renderEulaView(root: HTMLElement, options: RenderEulaOptions): void {
  let activeRecord: EulaAcceptance | null = options.previousRecord ?? getEulaAcceptance();

  const render = (): void => {
    const isReviewMode = activeRecord !== null;

    root.innerHTML = `
      <div class="ml-eula-wrap">
        <header class="ml-topbar">
          <div class="ml-brand-block">
            <h1 class="ml-page-title">Minecraft EULA 確認</h1>
            <p class="ml-muted">MonaLauncher Web Edition — ダウンロード・起動には公式 EULA への同意が必要です。</p>
          </div>
          <span class="ml-badge ${isReviewMode ? 'ml-badge-success' : 'ml-badge-warning'}">
            ${isReviewMode ? '同意済み' : '未同意'}
          </span>
        </header>

        ${buildEulaNoticeHtml(activeRecord)}

        <label class="ml-checkbox-row" for="eula-checkbox">
          <input id="eula-checkbox" class="ml-checkbox" type="checkbox" ${isReviewMode ? 'checked' : ''} />
          <span>
            公式の <strong>Minecraft EULA</strong> および <strong>Usage Guidelines</strong> を確認し、内容に同意します。
          </span>
        </label>

        <div class="ml-play-bar">
          <div>
            ${
              isReviewMode
                ? `<button id="eula-revoke-btn" type="button" class="ml-btn ml-btn-danger">同意を取り消す</button>`
                : ''
            }
          </div>
          <div class="ml-play-buttons">
            ${
              isReviewMode && options.onCancelReview
                ? `<button id="eula-back-btn" type="button" class="ml-btn ml-btn-secondary">ランチャーに戻る</button>`
                : ''
            }
            <button id="eula-accept-btn" type="button" class="ml-btn ml-btn-primary" ${isReviewMode ? '' : 'disabled'}>
              同意して続行
            </button>
          </div>
        </div>
      </div>
    `;

    const checkbox = root.querySelector<HTMLInputElement>('#eula-checkbox');
    const acceptBtn = root.querySelector<HTMLButtonElement>('#eula-accept-btn');
    const revokeBtn = root.querySelector<HTMLButtonElement>('#eula-revoke-btn');
    const backBtn = root.querySelector<HTMLButtonElement>('#eula-back-btn');

    if (checkbox && acceptBtn) {
      checkbox.addEventListener('change', () => {
        acceptBtn.disabled = !checkbox.checked;
      });
      acceptBtn.addEventListener('click', () => {
        if (!checkbox.checked) return;
        const record = acceptEula();
        activeRecord = record;
        options.onAccepted(record);
      });
    }

    if (revokeBtn) {
      revokeBtn.addEventListener('click', () => {
        revokeEula();
        activeRecord = null;
        render();
      });
    }

    if (backBtn && options.onCancelReview) {
      backBtn.addEventListener('click', () => {
        if (isEulaAccepted()) {
          options.onCancelReview?.();
        }
      });
    }
  };

  render();
}
