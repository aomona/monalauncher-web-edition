import { getDateLocale, isEnglish, L } from '../i18n';

export const EULA_VERSION = '2026-09-eula-v1';
export const EULA_STORAGE_KEY = 'mineweb.eula.acceptance.v1';

export interface EulaAcceptance {
  accepted: true;
  version: string;
  acceptedAt: string;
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
    return new Date(iso).toLocaleString(getDateLocale());
  } catch {
    return iso;
  }
}

export function buildEulaNoticeHtml(record: EulaAcceptance | null): string {
  const en = isEnglish();
  return `
    ${
      record
        ? `
      <div class="ml-notice ml-notice-info">
        <strong>${L('同意済み', 'Accepted')}</strong>
        <span class="ml-caption ml-mono">
          ${escapeHtml(record.version)} · ${escapeHtml(formatAcceptedTime(record.acceptedAt))}
        </span>
      </div>
    `
        : ''
    }
    <div class="ml-notice">
      <p style="margin:0;">
        ${L(
          '<strong>MonaLauncher Web Edition</strong> は非公式ランチャーです（Mojang AB / Microsoft 非提携）。ゲームファイルは公式サーバーから直接ブラウザへ保存されます。',
          '<strong>MonaLauncher Web Edition</strong> is an unofficial launcher (not affiliated with Mojang AB or Microsoft). Game files are downloaded directly from official servers to your browser.',
        )}
      </p>
    </div>
    <div class="ml-links-row">
      ${
        en
          ? `
        <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/en-us/eula" target="_blank" rel="noopener noreferrer">
          Minecraft EULA &#8599;
        </a>
        <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/en-us/usage-guidelines" target="_blank" rel="noopener noreferrer">
          Usage Guidelines &#8599;
        </a>
      `
          : `
        <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/ja-jp/eula" target="_blank" rel="noopener noreferrer">
          Minecraft EULA &#8599;
        </a>
        <a class="ml-btn ml-btn-secondary ml-btn-sm" href="https://www.minecraft.net/en-us/usage-guidelines" target="_blank" rel="noopener noreferrer">
          Usage Guidelines &#8599;
        </a>
      `
      }
    </div>
  `;
}
