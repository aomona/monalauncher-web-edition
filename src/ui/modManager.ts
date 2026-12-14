import { getDateLocale, getLocale, isEnglish, L } from '../i18n';
import { formatBytes } from '../mojang/cache';
import { isAbortError, TARGET_MC_VERSION } from '../mojang/downloader';
import {
  checkModrinthUpdates,
  extractPrimaryVersionFile,
  getModrinthProject,
  getModrinthProjectsBatch,
  getModrinthProjectVersions,
  getOptimizationModDescription,
  installModrinthMod,
  MODRINTH_CATEGORIES,
  ModrinthApiError,
  OPTIMIZATION_MOD_SPECS,
  pickPreferredModrinthVersion,
  searchModrinthMods,
  type ModrinthInstallProgress,
  type ModrinthProject,
  type ModrinthSearchHit,
  type ModrinthSortIndex,
  type ModrinthVersion,
} from '../mods/modrinth';
import {
  addModFile,
  getDisabledOptimizationModSlugs,
  getModFileBytes,
  isOptimizationModOverriddenByUser,
  listMods,
  removeMod,
  resetOptimizationModPrefs,
  setAllModsEnabled,
  setModEnabled,
  setOptimizationModEnabled,
  subscribeModsChange,
  type ModLoaderType,
  type StoredModMeta,
} from '../mods/store';
import {
  icoAlertTriangle,
  icoArrowLeft,
  icoCheck,
  icoCompass,
  icoDownload,
  icoExternalLink,
  icoGlobe,
  icoMoon,
  icoPackage,
  icoRefresh,
  icoSearch,
  icoSparkles,
  icoSun,
  icoTrash,
  icoUpload,
  icoX,
} from './icons';
import { showToast } from './toast';

export type ModManagerTab = 'installed' | 'browse';
type InstalledStatusFilter = 'all' | 'enabled' | 'disabled';

export interface ModManagerStateSnapshot {
  tab: ModManagerTab;
  installedQuery: string;
  installedFilter: InstalledStatusFilter;
  browseQuery: string;
  browseCategory: string;
  browseSort: ModrinthSortIndex;
  browseSortTouched: boolean;
  browseClientOnly: boolean;
}

export interface ModManagerOptions {
  loader: ModLoaderType;
  themeResolved: 'light' | 'dark';
  initialState?: Partial<ModManagerStateSnapshot>;
  onBack: () => void;
  onSwitchToFabric: () => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
}

export interface ModManagerController {
  setLoader: (loader: ModLoaderType) => void;
  setThemeResolved: (theme: 'light' | 'dark') => void;
  setBusy: (busy: boolean) => void;
  openTab: (tab?: ModManagerTab) => void;
  handleEscape: () => boolean;
  getState: () => ModManagerStateSnapshot;
  dispose: () => void;
}

interface ActiveInstallEntry {
  projectId: string;
  versionId?: string | null;
  abort: AbortController;
  progress: ModrinthInstallProgress;
}

interface DetailModalState {
  open: boolean;
  projectId: string;
  slug: string;
  title: string;
  author: string;
  iconUrl: string | null;
  description: string;
  project: ModrinthProject | null;
  versions: ModrinthVersion[];
  depProjects: Map<string, ModrinthProject>;
  loading: boolean;
  error: string | null;
  includeDeps: boolean;
}

const BROWSE_PAGE_SIZE = 20;
const SUFFIX_TOKENS = new Set(['jr', 'jr.', 'sr', 'sr.', 'ii', 'iii', 'iv']);
const CATEGORY_LABEL_MAP = new Map<string, { ja: string; en: string }>(
  MODRINTH_CATEGORIES.filter((c) => c.slug).map((c) => [c.slug, { ja: c.labelJa, en: c.labelEn }]),
);
CATEGORY_LABEL_MAP.set('management', { ja: '管理', en: 'Management' });
CATEGORY_LABEL_MAP.set('cursed', { ja: 'ネタ', en: 'Cursed' });
CATEGORY_LABEL_MAP.set('economy', { ja: '経済', en: 'Economy' });
CATEGORY_LABEL_MAP.set('minigame', { ja: 'ミニゲーム', en: 'Minigame' });
CATEGORY_LABEL_MAP.set('transportation', { ja: '移動・輸送', en: 'Transportation' });
CATEGORY_LABEL_MAP.set('adventure', { ja: '冒険', en: 'Adventure' });

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function firstGrapheme(str: string): string {
  const trimmed = str.trim();
  if (!trimmed) return '';
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const iter = seg.segment(trimmed)[Symbol.iterator]();
    const first = iter.next();
    return first.done ? '' : first.value.segment;
  }
  return Array.from(trimmed)[0] ?? '';
}

function computeInitials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !SUFFIX_TOKENS.has(w.toLowerCase()));
  if (words.length === 0) return '?';
  const first = firstGrapheme(words[0]);
  if (words.length === 1) {
    return first.toUpperCase();
  }
  const last = firstGrapheme(words[words.length - 1]);
  // If first grapheme is non-ASCII/emoji/CJK, a single grapheme looks cleaner in a square tile.
  if (first.codePointAt(0)! > 0x7f) {
    return first;
  }
  return `${first}${last}`.toUpperCase();
}

function hashTone(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 6;
}

function renderModIconHtml(name: string, seed: string, iconUrl: string | null | undefined, sizePx: 40 | 48 = 40): string {
  const safeName = name.trim() || L('名称未設定', 'Untitled');
  const initials = escapeHtml(computeInitials(safeName));
  const tone = hashTone(seed || safeName);
  const sizeClass = sizePx === 48 ? 'ml-mod-icon-lg' : 'ml-mod-icon-md';
  if (iconUrl && iconUrl.trim()) {
    return `
      <div class="ml-mod-icon ${sizeClass} ml-mod-tone-${tone}">
        <span class="ml-mod-icon-fallback" aria-hidden="true">${initials}</span>
        <img
          src="${escapeHtml(iconUrl.trim())}"
          alt=""
          loading="lazy"
          decoding="async"
          width="${sizePx}"
          height="${sizePx}"
          class="ml-mod-icon-img"
        />
      </div>
    `;
  }
  return `
    <div class="ml-mod-icon ${sizeClass} ml-mod-tone-${tone}">
      <span class="ml-mod-icon-fallback" aria-hidden="true">${initials}</span>
    </div>
  `;
}

function attachIconImageHandlers(container: HTMLElement): void {
  const imgs = container.querySelectorAll<HTMLImageElement>('img.ml-mod-icon-img');
  for (const img of imgs) {
    if (img.dataset.bound === '1') continue;
    img.dataset.bound = '1';
    img.addEventListener('load', () => {
      img.classList.add('is-loaded');
    });
    img.addEventListener('error', () => {
      img.remove();
    });
    if (img.complete && img.naturalWidth > 0) {
      img.classList.add('is-loaded');
    }
  }
}

function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 1 : 2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`;
  return String(Math.round(value));
}

function formatRelativeDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const absSec = Math.abs(diffSec);
  if (typeof Intl !== 'undefined' && 'RelativeTimeFormat' in Intl) {
    const rtf = new Intl.RelativeTimeFormat(getDateLocale(), { numeric: 'auto', style: 'short' });
    if (absSec < 60) return rtf.format(diffSec, 'second');
    if (absSec < 3600) return rtf.format(Math.round(diffSec / 60), 'minute');
    if (absSec < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour');
    if (absSec < 86400 * 30) return rtf.format(Math.round(diffSec / 86400), 'day');
    if (absSec < 86400 * 365) return rtf.format(Math.round(diffSec / (86400 * 30)), 'month');
    return rtf.format(Math.round(diffSec / (86400 * 365)), 'year');
  }
  return new Date(ts).toLocaleDateString(getDateLocale());
}

function getCategoryLabel(slug: string): string {
  const known = CATEGORY_LABEL_MAP.get(slug.toLowerCase());
  if (known) return L(known.ja, known.en);
  return slug.replace(/-/g, ' ');
}

function formatSideLabel(side: string | undefined): string {
  switch (side) {
    case 'required':
      return L('必須', 'Required');
    case 'optional':
      return L('任意', 'Optional');
    case 'unsupported':
      return L('非対応', 'Unsupported');
    default:
      return L('不明', 'Unknown');
  }
}

const LOADER_CATEGORY_SLUGS = new Set([
  'fabric',
  'quilt',
  'forge',
  'neoforge',
  'babric',
  'bta-babric',
  'java-agent',
  'liteloader',
  'modloader',
  'ornithe',
  'rift',
  'bukkit',
  'spigot',
  'paper',
  'purpur',
  'folia',
  'velocity',
  'bungeecord',
  'waterfall',
  'sponge',
  'datapack',
  'minecraft',
]);

function renderTagPills(categories: ReadonlyArray<string>, maxVisible = 3): string {
  const filtered = categories.filter((c) => c && !LOADER_CATEGORY_SLUGS.has(c.toLowerCase()));
  if (filtered.length === 0) return '';
  const visible = filtered.slice(0, maxVisible);
  const extra = filtered.length - visible.length;
  const html = visible
    .map((c) => `<span class="ml-mod-tag">${escapeHtml(getCategoryLabel(c))}</span>`)
    .join('');
  const overflow =
    extra > 0 ? `<span class="ml-mod-tag ml-mod-tag-more ml-tabular">+${extra}</span>` : '';
  return html + overflow;
}

export function createModManagerView(
  root: HTMLElement,
  options: ModManagerOptions,
): ModManagerController {
  let loader: ModLoaderType = options.loader;
  let themeResolved: 'light' | 'dark' = options.themeResolved;
  let isLauncherBusy = false;
  let disposed = false;

  let activeTab: ModManagerTab = options.initialState?.tab ?? 'installed';
  let installedQuery = options.initialState?.installedQuery ?? '';
  let installedFilter: InstalledStatusFilter = options.initialState?.installedFilter ?? 'all';
  let browseQuery = options.initialState?.browseQuery ?? '';
  let browseCategory = options.initialState?.browseCategory ?? '';
  let browseSort: ModrinthSortIndex =
    options.initialState?.browseSort ?? (browseQuery.trim() ? 'relevance' : 'downloads');
  let browseSortTouched = options.initialState?.browseSortTouched ?? false;
  let browseClientOnly = options.initialState?.browseClientOnly ?? true;

  // Installed mods state
  let installedLoading = true;
  let installedError: string | null = null;
  let installedMods: StoredModMeta[] = [];
  let disabledOptSlugs: Set<string> = getDisabledOptimizationModSlugs();
  const rowErrors = new Map<string, string>();
  const deletingIds = new Set<string>();
  const confirmDeleteTimers = new Map<string, number>();
  const confirmDeleteIds = new Set<string>();

  // Update check state
  let checkingUpdates = false;
  let updateCheckError: string | null = null;
  let availableUpdates = new Map<string, ModrinthVersion>();
  let updatingAll = false;
  let fixingMissingDeps = false;

  // Local JAR import state
  let importBanner: { active: boolean; current: number; total: number; fileName: string; error: string | null } | null = null;

  // Browse state
  let browseLoadedOnce = false;
  let browseLoading = false;
  let browseLoadingMore = false;
  let browseError: { kind: string; message: string; retryAt: number | null } | null = null;
  let browseMoreError: string | null = null;
  let browseHits: ModrinthSearchHit[] = [];
  let browseTotalHits = 0;
  let browseAbort: AbortController | null = null;
  let browseDebounceTimer: number | null = null;
  let rateLimitInterval: number | null = null;

  // Active installs keyed by Modrinth project_id
  const activeInstalls = new Map<string, ActiveInstallEntry>();

  // Detail modal state
  let detailModal: DetailModalState | null = null;
  let detailAbort: AbortController | null = null;
  let lastDetailTriggerEl: HTMLElement | null = null;

  // Drag & drop counter
  let dragDepth = 0;

  const langToggleLabel = isEnglish() ? '日本語' : 'English';
  const renderThemeIconHtml = (): string => (themeResolved === 'dark' ? icoSun(15) : icoMoon(15));

  root.innerHTML = `
    <div class="ml-mods-shell">
      <div id="ml-mods-card" class="ml-mods-card">
        <div id="ml-mods-drop-overlay" class="ml-mods-drop-overlay is-hidden" aria-hidden="true">
          <div class="ml-mods-drop-box">
            ${icoUpload(24)}
            <div class="ml-mods-drop-title">${L('ここに .jar ファイルをドロップして Mod を導入', 'Drop .jar files here to add mods')}</div>
            <div class="ml-muted">${L('複数ファイル同時対応 · fabric.mod.json を自動解析します', 'Multiple files supported · Automatically parses fabric.mod.json')}</div>
          </div>
        </div>

        <header class="ml-mods-topbar">
          <div class="ml-mods-topbar-left">
            <button id="ml-mods-back-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm">
              ${icoArrowLeft(15)}
              <span>${L('ランチャー', 'Launcher')}</span>
            </button>
            <span class="ml-mods-divider" aria-hidden="true"></span>
            <div class="ml-mods-title-group">
              ${icoPackage(18)}
              <h1 class="ml-page-title">${L('Mod マネージャー', 'Mod Manager')}</h1>
              <span class="ml-badge ml-mono ml-tabular">Fabric · ${TARGET_MC_VERSION}</span>
            </div>
          </div>

          <div class="ml-mods-topbar-right">
            <button id="ml-mods-upload-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
              ${icoUpload(14)}
              <span>${L('.jar を追加', 'Add .jar')}</span>
            </button>
            <input id="ml-mods-file-input" type="file" accept=".jar,.zip,application/java-archive" multiple class="is-hidden" />
            <button
              id="ml-mods-theme-btn"
              type="button"
              class="ml-btn ml-btn-subtle ml-btn-icon"
              title="${L('テーマを切り替え', 'Toggle theme')}"
              aria-label="${L('テーマを切り替え', 'Toggle theme')}"
            >
              ${renderThemeIconHtml()}
            </button>
            <button
              id="ml-mods-lang-btn"
              type="button"
              class="ml-btn ml-btn-subtle ml-btn-sm"
              title="Switch language / 言語を切り替え"
              aria-label="Switch language"
            >
              ${icoGlobe(14)}
              <span>${langToggleLabel}</span>
            </button>
          </div>
        </header>

        <div id="ml-mods-vanilla-banner" class="ml-notice ml-notice-warning ml-mods-banner is-hidden">
          <div class="ml-mods-banner-body">
            ${icoAlertTriangle(15)}
            <span>${L(
              '現在の起動構成が Vanilla になっています。導入した Mod を反映するには Fabric に切り替えてください。',
              'Your launch profile is currently set to Vanilla. Switch to Fabric to load your mods.',
            )}</span>
          </div>
          <button id="ml-mods-switch-fabric-btn" type="button" class="ml-btn ml-btn-primary ml-btn-sm">
            ${L('Fabric に切り替える', 'Switch to Fabric')}
          </button>
        </div>

        <nav class="ml-mods-tabs" role="tablist" aria-label="${L('Mod マネージャー画面切替', 'Mod Manager Views')}">
          <button
            id="ml-mods-tab-installed"
            type="button"
            role="tab"
            aria-selected="true"
            class="ml-tab-btn is-active"
            data-mods-tab="installed"
          >
            ${icoPackage(14)}
            <span>${L('インストール済み', 'Installed')}</span>
            <span id="ml-mods-tab-count" class="ml-mods-tab-count ml-mono ml-tabular is-hidden"></span>
          </button>
          <button
            id="ml-mods-tab-browse"
            type="button"
            role="tab"
            aria-selected="false"
            class="ml-tab-btn"
            data-mods-tab="browse"
          >
            ${icoCompass(14)}
            <span>${L('Modrinth から探す', 'Browse Modrinth')}</span>
          </button>
        </nav>

        <!-- Installed Mods Screen -->
        <section id="ml-mods-panel-installed" class="ml-mods-panel" role="tabpanel" aria-labelledby="ml-mods-tab-installed">
          <div class="ml-mods-toolbar">
            <div class="ml-mods-search-wrap">
              <span class="ml-mods-search-ico">${icoSearch(14)}</span>
              <input
                id="ml-mods-installed-search"
                type="search"
                class="ml-input ml-mods-search-input"
                placeholder="${L('導入済み Mod を絞り込み...', 'Filter installed mods...')}"
                autocomplete="off"
                spellcheck="false"
              />
              <button
                id="ml-mods-installed-search-clear"
                type="button"
                class="ml-mods-search-clear is-hidden"
                aria-label="${L('検索をクリア', 'Clear search')}"
              >
                ${icoX(13)}
              </button>
            </div>

            <div class="ml-proxy-seg" role="group" aria-label="${L('表示フィルター', 'Status filter')}">
              <button type="button" class="ml-proxy-seg-btn is-active" data-installed-filter="all">${L('すべて', 'All')}</button>
              <button type="button" class="ml-proxy-seg-btn" data-installed-filter="enabled">${L('有効', 'Enabled')}</button>
              <button type="button" class="ml-proxy-seg-btn" data-installed-filter="disabled">${L('無効', 'Disabled')}</button>
            </div>

            <div class="ml-mods-toolbar-actions">
              <button id="ml-mods-check-updates-btn" type="button" class="ml-btn ml-btn-secondary ml-btn-sm">
                <span id="ml-mods-check-updates-ico">${icoRefresh(14)}</span>
                <span>${L('更新を確認', 'Check Updates')}</span>
              </button>
              <button id="ml-mods-toggle-all-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-sm is-hidden"></button>
            </div>
          </div>

          <div id="ml-mods-installed-alerts" class="ml-mods-alerts"></div>
          <div id="ml-mods-installed-list" class="ml-mods-list"></div>
          <div id="ml-mods-installed-footer" class="ml-mods-list-footer is-hidden"></div>

          <section id="ml-mods-presets-section" class="ml-mods-presets" aria-labelledby="ml-mods-presets-title">
            <div class="ml-mods-presets-head">
              <div>
                <div class="ml-mods-presets-title-row">
                  ${icoSparkles(14)}
                  <h2 id="ml-mods-presets-title" class="ml-mods-presets-title">${L('プリセット軽量化 Mod', 'Built-in Optimization Mods')}</h2>
                  <span id="ml-mods-presets-badge" class="ml-badge ml-mono ml-tabular"></span>
                </div>
                <p class="ml-caption" style="margin:3px 0 0;">
                  ${L(
                    'Fabric 起動時に自動適用される軽量化 Mod です。他 Mod と競合する場合は個別にオフにできます。',
                    'Automatically applied on Fabric launch for performance. Toggle any mod off if it conflicts with your setup.',
                  )}
                </p>
              </div>
              <button id="ml-mods-presets-reset-btn" type="button" class="ml-link-btn ml-caption is-hidden">
                ${L('すべて標準に戻す', 'Reset to defaults')}
              </button>
            </div>
            <div id="ml-mods-presets-list" class="ml-mods-presets-list"></div>
          </section>
        </section>

        <!-- Browse Modrinth Screen -->
        <section id="ml-mods-panel-browse" class="ml-mods-panel is-hidden" role="tabpanel" aria-labelledby="ml-mods-tab-browse">
          <div class="ml-mods-browse-controls">
            <div class="ml-mods-toolbar">
              <div class="ml-mods-search-wrap">
                <span class="ml-mods-search-ico">${icoSearch(14)}</span>
                <input
                  id="ml-mods-browse-search"
                  type="search"
                  class="ml-input ml-mods-search-input"
                  placeholder="${L('Modrinth で Mod を検索（例: Fabric API, Mod Menu, AppleSkin）...', 'Search Modrinth (e.g. Fabric API, Mod Menu, AppleSkin)...')}"
                  autocomplete="off"
                  spellcheck="false"
                />
                <button
                  id="ml-mods-browse-search-clear"
                  type="button"
                  class="ml-mods-search-clear is-hidden"
                  aria-label="${L('検索をクリア', 'Clear search')}"
                >
                  ${icoX(13)}
                </button>
              </div>

              <select id="ml-mods-browse-sort" class="ml-select ml-mods-sort-select" aria-label="${L('並び替え', 'Sort by')}">
                <option value="downloads">${L('ダウンロード数順', 'Most Downloaded')}</option>
                <option value="relevance">${L('関連度順', 'Relevance')}</option>
                <option value="follows">${L('人気順', 'Most Followed')}</option>
                <option value="updated">${L('更新が新しい順', 'Recently Updated')}</option>
                <option value="newest">${L('新着順', 'Newest')}</option>
              </select>

              <label class="ml-mods-client-toggle">
                <input id="ml-mods-client-only" type="checkbox" class="ml-checkbox" />
                <span>${L('クライアント対応のみ', 'Client-compatible')}</span>
              </label>
            </div>

            <div id="ml-mods-cat-strip" class="ml-mods-cat-strip" role="group" aria-label="${L('カテゴリフィルター', 'Category filter')}">
              ${MODRINTH_CATEGORIES.map(
                (cat) => `
                  <button
                    type="button"
                    class="ml-mods-cat-pill${cat.slug === browseCategory ? ' is-active' : ''}"
                    data-mod-cat="${escapeHtml(cat.slug)}"
                  >
                    ${escapeHtml(L(cat.labelJa, cat.labelEn))}
                  </button>
                `,
              ).join('')}
            </div>

            <div class="ml-mods-browse-meta">
              <span class="ml-caption">
                ${L(
                  `Minecraft ${TARGET_MC_VERSION} · Fabric 対応 Mod を Modrinth から直接導入できます`,
                  `Install Minecraft ${TARGET_MC_VERSION} · Fabric mods directly from Modrinth`,
                )}
              </span>
              <span id="ml-mods-browse-count" class="ml-caption ml-mono ml-tabular"></span>
            </div>
          </div>

          <div id="ml-mods-browse-list" class="ml-mr-list"></div>
          <div id="ml-mods-browse-footer" class="ml-mods-browse-footer is-hidden"></div>
        </section>
      </div>
    </div>

    <!-- Mod Detail & Version Picker Modal -->
    <div id="ml-mod-detail-backdrop" class="ml-modal-backdrop is-hidden" role="dialog" aria-modal="true" aria-labelledby="ml-mod-detail-title">
      <div class="ml-dialog ml-dialog-wide">
        <header class="ml-dialog-header">
          <div id="ml-mod-detail-header-info" class="ml-mod-detail-head"></div>
          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
            <a
              id="ml-mod-detail-ext-link"
              href="#"
              target="_blank"
              rel="noopener noreferrer"
              class="ml-btn ml-btn-secondary ml-btn-sm"
            >
              <span>Modrinth</span>
              ${icoExternalLink(13)}
            </a>
            <button id="ml-mod-detail-close-btn" type="button" class="ml-btn ml-btn-subtle ml-btn-icon" aria-label="${L('閉じる', 'Close')}">
              ${icoX(16)}
            </button>
          </div>
        </header>
        <div id="ml-mod-detail-body" class="ml-dialog-body"></div>
      </div>
    </div>
  `;

  // DOM References
  const cardEl = root.querySelector<HTMLElement>('#ml-mods-card')!;
  const dropOverlayEl = root.querySelector<HTMLElement>('#ml-mods-drop-overlay')!;
  const backBtn = root.querySelector<HTMLButtonElement>('#ml-mods-back-btn')!;
  const uploadBtn = root.querySelector<HTMLButtonElement>('#ml-mods-upload-btn')!;
  const fileInput = root.querySelector<HTMLInputElement>('#ml-mods-file-input')!;
  const themeBtn = root.querySelector<HTMLButtonElement>('#ml-mods-theme-btn')!;
  const langBtn = root.querySelector<HTMLButtonElement>('#ml-mods-lang-btn')!;
  const vanillaBannerEl = root.querySelector<HTMLElement>('#ml-mods-vanilla-banner')!;
  const switchFabricBtn = root.querySelector<HTMLButtonElement>('#ml-mods-switch-fabric-btn')!;

  const tabInstalledBtn = root.querySelector<HTMLButtonElement>('#ml-mods-tab-installed')!;
  const tabBrowseBtn = root.querySelector<HTMLButtonElement>('#ml-mods-tab-browse')!;
  const tabCountEl = root.querySelector<HTMLElement>('#ml-mods-tab-count')!;
  const panelInstalled = root.querySelector<HTMLElement>('#ml-mods-panel-installed')!;
  const panelBrowse = root.querySelector<HTMLElement>('#ml-mods-panel-browse')!;

  const installedSearchInput = root.querySelector<HTMLInputElement>('#ml-mods-installed-search')!;
  const installedSearchClearBtn = root.querySelector<HTMLButtonElement>('#ml-mods-installed-search-clear')!;
  const installedFilterBtns = Array.from(
    root.querySelectorAll<HTMLButtonElement>('[data-installed-filter]'),
  );
  const checkUpdatesBtn = root.querySelector<HTMLButtonElement>('#ml-mods-check-updates-btn')!;
  const checkUpdatesIco = root.querySelector<HTMLElement>('#ml-mods-check-updates-ico')!;
  const toggleAllBtn = root.querySelector<HTMLButtonElement>('#ml-mods-toggle-all-btn')!;
  const installedAlertsEl = root.querySelector<HTMLElement>('#ml-mods-installed-alerts')!;
  const installedListEl = root.querySelector<HTMLElement>('#ml-mods-installed-list')!;
  const installedFooterEl = root.querySelector<HTMLElement>('#ml-mods-installed-footer')!;
  const presetsBadgeEl = root.querySelector<HTMLElement>('#ml-mods-presets-badge')!;
  const presetsResetBtn = root.querySelector<HTMLButtonElement>('#ml-mods-presets-reset-btn')!;
  const presetsListEl = root.querySelector<HTMLElement>('#ml-mods-presets-list')!;

  const browseSearchInput = root.querySelector<HTMLInputElement>('#ml-mods-browse-search')!;
  const browseSearchClearBtn = root.querySelector<HTMLButtonElement>('#ml-mods-browse-search-clear')!;
  const browseSortSelect = root.querySelector<HTMLSelectElement>('#ml-mods-browse-sort')!;
  const clientOnlyCheckbox = root.querySelector<HTMLInputElement>('#ml-mods-client-only')!;
  const catPillBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-mod-cat]'));
  const browseCountEl = root.querySelector<HTMLElement>('#ml-mods-browse-count')!;
  const browseListEl = root.querySelector<HTMLElement>('#ml-mods-browse-list')!;
  const browseFooterEl = root.querySelector<HTMLElement>('#ml-mods-browse-footer')!;

  const detailBackdrop = root.querySelector<HTMLElement>('#ml-mod-detail-backdrop')!;
  const detailHeaderInfoEl = root.querySelector<HTMLElement>('#ml-mod-detail-header-info')!;
  const detailExtLink = root.querySelector<HTMLAnchorElement>('#ml-mod-detail-ext-link')!;
  const detailCloseBtn = root.querySelector<HTMLButtonElement>('#ml-mod-detail-close-btn')!;
  const detailBodyEl = root.querySelector<HTMLElement>('#ml-mod-detail-body')!;

  // Sync initial control values
  installedSearchInput.value = installedQuery;
  installedSearchClearBtn.classList.toggle('is-hidden', !installedQuery);
  browseSearchInput.value = browseQuery;
  browseSearchClearBtn.classList.toggle('is-hidden', !browseQuery);
  browseSortSelect.value = browseSort;
  clientOnlyCheckbox.checked = browseClientOnly;

  const findInstalledByProjectId = (projectId: string): StoredModMeta | undefined =>
    installedMods.find((m) => m.modrinthProjectId === projectId);

  const findInstalledBySlugOrId = (projectId: string, slug: string): StoredModMeta | undefined => {
    const slugLower = slug.toLowerCase();
    return (
      installedMods.find((m) => m.modrinthProjectId === projectId) ??
      installedMods.find((m) => m.modrinthSlug?.toLowerCase() === slugLower)
    );
  };

  const isPresetSlugActive = (slug: string): boolean => {
    const lower = slug.toLowerCase();
    return (
      OPTIMIZATION_MOD_SPECS.some((s) => s.slug === lower) &&
      !disabledOptSlugs.has(lower) &&
      !isOptimizationModOverriddenByUser(lower, installedMods)
    );
  };

  const computeDuplicateModIds = (): Map<string, StoredModMeta[]> => {
    const byId = new Map<string, StoredModMeta[]>();
    for (const mod of installedMods) {
      if (!mod.enabled || !mod.modId) continue;
      const key = mod.modId.toLowerCase();
      const arr = byId.get(key) ?? [];
      arr.push(mod);
      byId.set(key, arr);
    }
    const dups = new Map<string, StoredModMeta[]>();
    for (const [k, arr] of byId) {
      if (arr.length > 1) dups.set(k, arr);
    }
    return dups;
  };

  const computeMissingRequiredDeps = (): {
    missingProjectIds: string[];
    disabledMods: StoredModMeta[];
    affectedModIds: Set<string>;
  } => {
    const missingSet = new Set<string>();
    const disabledMap = new Map<string, StoredModMeta>();
    const affectedModIds = new Set<string>();

    const installedByProj = new Map<string, StoredModMeta>();
    for (const mod of installedMods) {
      if (mod.modrinthProjectId) {
        installedByProj.set(mod.modrinthProjectId, mod);
      }
    }

    for (const mod of installedMods) {
      if (!mod.enabled || !Array.isArray(mod.dependencies)) continue;
      for (const dep of mod.dependencies) {
        if (dep.dependencyType !== 'required' || !dep.projectId) continue;
        const found = installedByProj.get(dep.projectId);
        if (!found) {
          missingSet.add(dep.projectId);
          affectedModIds.add(mod.id);
        } else if (!found.enabled) {
          disabledMap.set(found.id, found);
          affectedModIds.add(mod.id);
        }
      }
    }

    return {
      missingProjectIds: Array.from(missingSet),
      disabledMods: Array.from(disabledMap.values()),
      affectedModIds,
    };
  };

  const syncHeaderAndTabs = (): void => {
    vanillaBannerEl.classList.toggle('is-hidden', loader === 'fabric');
    themeBtn.innerHTML = renderThemeIconHtml();
    uploadBtn.disabled = isLauncherBusy;
    switchFabricBtn.disabled = isLauncherBusy;

    tabInstalledBtn.classList.toggle('is-active', activeTab === 'installed');
    tabInstalledBtn.setAttribute('aria-selected', activeTab === 'installed' ? 'true' : 'false');
    tabBrowseBtn.classList.toggle('is-active', activeTab === 'browse');
    tabBrowseBtn.setAttribute('aria-selected', activeTab === 'browse' ? 'true' : 'false');
    panelInstalled.classList.toggle('is-hidden', activeTab !== 'installed');
    panelBrowse.classList.toggle('is-hidden', activeTab !== 'browse');

    if (installedLoading) {
      tabCountEl.classList.add('is-hidden');
    } else {
      const enabledCount = installedMods.filter((m) => m.enabled).length;
      tabCountEl.textContent =
        installedMods.length === enabledCount
          ? String(installedMods.length)
          : `${enabledCount}/${installedMods.length}`;
      tabCountEl.classList.remove('is-hidden');
    }
  };

  const renderPresetsSection = (): void => {
    disabledOptSlugs = getDisabledOptimizationModSlugs();
    const activeCount = OPTIMIZATION_MOD_SPECS.filter(
      (s) => !disabledOptSlugs.has(s.slug) && !isOptimizationModOverriddenByUser(s.slug, installedMods),
    ).length;
    const overriddenCount = OPTIMIZATION_MOD_SPECS.filter((s) =>
      isOptimizationModOverriddenByUser(s.slug, installedMods),
    ).length;

    presetsBadgeEl.textContent =
      overriddenCount > 0
        ? L(`${activeCount}/${OPTIMIZATION_MOD_SPECS.length} 自動`, `${activeCount}/${OPTIMIZATION_MOD_SPECS.length} auto`)
        : `${activeCount}/${OPTIMIZATION_MOD_SPECS.length}`;
    presetsResetBtn.classList.toggle('is-hidden', disabledOptSlugs.size === 0);

    presetsListEl.innerHTML = OPTIMIZATION_MOD_SPECS.map((spec) => {
      const overridden = isOptimizationModOverriddenByUser(spec.slug, installedMods);
      const enabled = !disabledOptSlugs.has(spec.slug);
      return `
        <div class="ml-preset-row${!enabled && !overridden ? ' is-disabled' : ''}">
          <div class="ml-preset-info">
            <div class="ml-preset-title-line">
              <strong>${escapeHtml(spec.name)}</strong>
              <span class="ml-caption ml-mono ml-tabular">~${formatBytes(spec.approxBytes)}</span>
              ${
                overridden
                  ? `<span class="ml-badge ml-badge-success">${L('ユーザー Mod を優先', 'User mod active')}</span>`
                  : ''
              }
            </div>
            <div class="ml-muted">${escapeHtml(getOptimizationModDescription(spec))}</div>
          </div>
          <div class="ml-preset-ctrl">
            ${
              overridden
                ? `<span class="ml-caption">${L('自動スキップ', 'Auto-skipped')}</span>`
                : `
                  <button
                    type="button"
                    role="switch"
                    aria-checked="${enabled ? 'true' : 'false'}"
                    aria-label="${escapeHtml(spec.name)}"
                    class="ml-switch${enabled ? ' is-checked' : ''}"
                    data-preset-toggle="${escapeHtml(spec.slug)}"
                    ${isLauncherBusy ? 'disabled' : ''}
                  >
                    <span class="ml-switch-thumb"></span>
                  </button>
                `
            }
          </div>
        </div>
      `;
    }).join('');
  };

  const renderInstalledAlerts = (
    dups: Map<string, StoredModMeta[]>,
    missingDeps: ReturnType<typeof computeMissingRequiredDeps>,
  ): void => {
    const blocks: string[] = [];

    if (importBanner) {
      if (importBanner.error) {
        blocks.push(`
          <div class="ml-notice ml-notice-error ml-mods-banner">
            <div class="ml-mods-banner-body">
              ${icoAlertTriangle(15)}
              <span>${escapeHtml(importBanner.error)}</span>
            </div>
            <button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-dismiss-import-err="1">
              ${L('閉じる', 'Dismiss')}
            </button>
          </div>
        `);
      } else if (importBanner.active) {
        blocks.push(`
          <div class="ml-notice ml-notice-info ml-mods-banner">
            <div class="ml-mods-banner-body">
              <span class="ml-btn-spinner" aria-hidden="true"></span>
              <span class="ml-tabular">${escapeHtml(
                L(
                  `インポート中 (${importBanner.current}/${importBanner.total}): ${importBanner.fileName}`,
                  `Importing (${importBanner.current}/${importBanner.total}): ${importBanner.fileName}`,
                ),
              )}</span>
            </div>
          </div>
        `);
      }
    }

    if (updateCheckError) {
      blocks.push(`
        <div class="ml-notice ml-notice-error ml-mods-banner">
          <div class="ml-mods-banner-body">
            ${icoAlertTriangle(15)}
            <span>${escapeHtml(updateCheckError)}</span>
          </div>
          <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-retry-updates="1">
            ${L('再試行', 'Retry')}
          </button>
        </div>
      `);
    }

    if (availableUpdates.size > 0) {
      blocks.push(`
        <div class="ml-notice ml-notice-info ml-mods-banner">
          <div class="ml-mods-banner-body">
            ${icoRefresh(15)}
            <span>${L(
              `${availableUpdates.size} 件の Mod に新しいバージョン (Minecraft ${TARGET_MC_VERSION}) があります。`,
              `${availableUpdates.size} mod${availableUpdates.size === 1 ? '' : 's'} have updates available for Minecraft ${TARGET_MC_VERSION}.`,
            )}</span>
          </div>
          <button
            type="button"
            class="ml-btn ml-btn-primary ml-btn-sm"
            data-update-all="1"
            ${updatingAll || isLauncherBusy ? 'disabled' : ''}
          >
            ${updatingAll ? '<span class="ml-btn-spinner" aria-hidden="true"></span>' : ''}
            <span>${updatingAll ? L('更新中...', 'Updating...') : L('すべて更新', 'Update All')}</span>
          </button>
        </div>
      `);
    }

    if (dups.size > 0) {
      const details = Array.from(dups.entries())
        .map(([modId, mods]) => `${modId} (${mods.map((m) => m.fileName).join(', ')})`)
        .join(' / ');
      blocks.push(`
        <div class="ml-notice ml-notice-warning ml-mods-banner">
          <div class="ml-mods-banner-body">
            ${icoAlertTriangle(15)}
            <span>${escapeHtml(
              L(
                `同じ Mod ID が複数有効になっています（起動時に競合します）: ${details}`,
                `Duplicate enabled Mod IDs detected (will conflict on launch): ${details}`,
              ),
            )}</span>
          </div>
        </div>
      `);
    }

    if (missingDeps.missingProjectIds.length > 0 || missingDeps.disabledMods.length > 0) {
      const totalFixable = missingDeps.missingProjectIds.length + missingDeps.disabledMods.length;
      blocks.push(`
        <div class="ml-notice ml-notice-warning ml-mods-banner">
          <div class="ml-mods-banner-body">
            ${icoAlertTriangle(15)}
            <span>${L(
              `有効な Mod に必要な依存 Mod が ${totalFixable} 件不足または無効になっています。`,
              `${totalFixable} required dependenc${totalFixable === 1 ? 'y is' : 'ies are'} missing or disabled for your enabled mods.`,
            )}</span>
          </div>
          <button
            type="button"
            class="ml-btn ml-btn-primary ml-btn-sm"
            data-fix-missing-deps="1"
            ${fixingMissingDeps || isLauncherBusy ? 'disabled' : ''}
          >
            ${fixingMissingDeps ? '<span class="ml-btn-spinner" aria-hidden="true"></span>' : ''}
            <span>${fixingMissingDeps ? L('解決中...', 'Fixing...') : L('依存 Mod を導入・有効化', 'Install / Enable Dependencies')}</span>
          </button>
        </div>
      `);
    }

    installedAlertsEl.innerHTML = blocks.join('');
    installedAlertsEl.classList.toggle('is-hidden', blocks.length === 0);
  };

  const renderInstalledPanel = (): void => {
    for (const btn of installedFilterBtns) {
      const active = btn.dataset.installedFilter === installedFilter;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    checkUpdatesBtn.disabled = checkingUpdates || installedLoading || installedMods.length === 0 || isLauncherBusy;
    checkUpdatesIco.innerHTML = checkingUpdates
      ? '<span class="ml-btn-spinner" aria-hidden="true"></span>'
      : icoRefresh(14);

    if (installedMods.length >= 2) {
      const allEnabled = installedMods.every((m) => m.enabled);
      toggleAllBtn.textContent = allEnabled
        ? L('すべて無効', 'Disable All')
        : L('すべて有効', 'Enable All');
      toggleAllBtn.dataset.bulkAction = allEnabled ? 'disable' : 'enable';
      toggleAllBtn.disabled = isLauncherBusy;
      toggleAllBtn.classList.remove('is-hidden');
    } else {
      toggleAllBtn.classList.add('is-hidden');
    }

    const dups = computeDuplicateModIds();
    const missingDeps = computeMissingRequiredDeps();
    renderInstalledAlerts(dups, missingDeps);

    if (installedLoading) {
      installedListEl.innerHTML = Array.from({ length: 3 })
        .map(
          () => `
            <div class="ml-mod-row ml-skeleton-row" aria-hidden="true">
              <div class="ml-skeleton-box ml-mod-icon-md"></div>
              <div class="ml-mod-body">
                <div class="ml-skeleton-line" style="width:36%;"></div>
                <div class="ml-skeleton-line" style="width:68%;"></div>
              </div>
              <div class="ml-skeleton-pill"></div>
            </div>
          `,
        )
        .join('');
      installedFooterEl.classList.add('is-hidden');
      renderPresetsSection();
      return;
    }

    if (installedError) {
      installedListEl.innerHTML = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-title">${L('Mod 一覧の読み込みに失敗しました', 'Could not load installed mods')}</div>
          <p class="ml-muted" style="margin:0;">${escapeHtml(installedError)}</p>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-retry-installed="1">
              ${L('再試行', 'Retry')}
            </button>
          </div>
        </div>
      `;
      installedFooterEl.classList.add('is-hidden');
      renderPresetsSection();
      return;
    }

    // Empty state 1: First-run (no user mods yet)
    if (installedMods.length === 0) {
      installedListEl.innerHTML = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-ico">${icoPackage(22)}</div>
          <div class="ml-mods-empty-title">${L('ユーザー Mod はまだ導入されていません', 'No custom mods installed yet')}</div>
          <p class="ml-muted" style="margin:0;max-width:460px;">
            ${L(
              `Modrinth から Minecraft ${TARGET_MC_VERSION} (Fabric) 対応 Mod をワンクリックで導入するか、手元の .jar ファイルをここへドラッグ＆ドロップできます。`,
              `Install Minecraft ${TARGET_MC_VERSION} (Fabric) mods in one click from Modrinth, or drag & drop local .jar files right here.`,
            )}
          </p>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-primary ml-btn-sm" data-goto-browse="1">
              ${icoCompass(14)}
              <span>${L('Modrinth から Mod を探す', 'Browse Modrinth')}</span>
            </button>
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-trigger-upload="1">
              ${icoUpload(14)}
              <span>${L('.jar ファイルを追加', 'Add .jar file')}</span>
            </button>
          </div>
        </div>
      `;
      installedFooterEl.classList.add('is-hidden');
      renderPresetsSection();
      return;
    }

    const q = installedQuery.trim().toLowerCase();
    const filtered = installedMods.filter((mod) => {
      if (installedFilter === 'enabled' && !mod.enabled) return false;
      if (installedFilter === 'disabled' && mod.enabled) return false;
      if (!q) return true;
      return (
        mod.name.toLowerCase().includes(q) ||
        (mod.modId?.toLowerCase().includes(q) ?? false) ||
        mod.fileName.toLowerCase().includes(q) ||
        (mod.description?.toLowerCase().includes(q) ?? false) ||
        (mod.modrinthSlug?.toLowerCase().includes(q) ?? false)
      );
    });

    // Empty state 2: Filtered to zero
    if (filtered.length === 0) {
      const filterDesc = q
        ? L(`「${installedQuery.trim()}」`, `"${installedQuery.trim()}"`)
        : installedFilter === 'enabled'
          ? L('「有効」', '"Enabled"')
          : L('「無効」', '"Disabled"');
      installedListEl.innerHTML = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-title">${escapeHtml(
            L(`${filterDesc} に一致する Mod はありません`, `No installed mods match ${filterDesc}`),
          )}</div>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-clear-installed-filter="1">
              ${L('フィルターをクリア', 'Clear Filters')}
            </button>
          </div>
        </div>
      `;
    } else {
      installedListEl.innerHTML = filtered
        .map((mod) => {
          const isDeleting = deletingIds.has(mod.id);
          const isConfirmingDel = confirmDeleteIds.has(mod.id);
          const rowErr = rowErrors.get(mod.id);
          const updateVer = availableUpdates.get(mod.id);
          const activeInstall = mod.modrinthProjectId ? activeInstalls.get(mod.modrinthProjectId) : undefined;
          const isDup = Boolean(mod.enabled && mod.modId && dups.has(mod.modId.toLowerCase()));
          const hasMissingDep = missingDeps.affectedModIds.has(mod.id);
          const isModrinth = Boolean(mod.modrinthProjectId);
          const displayName = mod.name.trim() || mod.fileName || L('名称未設定', 'Untitled');
          const verLabel = mod.version || mod.modrinthVersionNumber;

          const metaParts: string[] = [];
          if (mod.modId) metaParts.push(mod.modId);
          metaParts.push(mod.fileName);
          metaParts.push(formatBytes(mod.size));

          return `
            <div class="ml-mod-row${!mod.enabled ? ' is-disabled' : ''}${isDeleting ? ' is-deleting' : ''}" data-mod-row="${escapeHtml(mod.id)}">
              ${renderModIconHtml(displayName, mod.modrinthProjectId || mod.modId || mod.id, mod.iconUrl, 40)}

              <div class="ml-mod-body">
                <div class="ml-mod-title-line">
                  ${
                    isModrinth
                      ? `<button type="button" class="ml-mod-title-btn" data-open-installed-detail="${escapeHtml(mod.id)}">${escapeHtml(displayName)}</button>`
                      : `<span class="ml-mod-title-text">${escapeHtml(displayName)}</span>`
                  }
                  ${verLabel ? `<span class="ml-badge ml-mono ml-tabular">${escapeHtml(verLabel)}</span>` : ''}
                  <span class="ml-badge">${mod.source === 'modrinth' || isModrinth ? 'Modrinth' : L('ローカル JAR', 'Local JAR')}</span>
                  ${
                    mod.hasFabricModJson === false
                      ? `<span class="ml-badge ml-badge-warning" title="${escapeHtml(L('fabric.mod.json が含まれていません', 'Missing fabric.mod.json'))}">${L('Fabric メタなし', 'No fabric.mod.json')}</span>`
                      : ''
                  }
                  ${isDup ? `<span class="ml-badge ml-badge-warning">${L('ID 競合', 'Duplicate ID')}</span>` : ''}
                  ${hasMissingDep ? `<span class="ml-badge ml-badge-warning">${L('依存不足', 'Missing dep')}</span>` : ''}
                  ${
                    updateVer
                      ? `<span class="ml-badge ml-badge-info ml-mono ml-tabular">${escapeHtml(L(`更新: ${updateVer.version_number}`, `Update: ${updateVer.version_number}`))}</span>`
                      : ''
                  }
                </div>

                ${
                  mod.description
                    ? `<div class="ml-mod-desc">${escapeHtml(mod.description)}</div>`
                    : ''
                }

                <div class="ml-mod-meta ml-mono ml-tabular">${escapeHtml(metaParts.join(' · '))}</div>

                ${
                  rowErr
                    ? `<div class="ml-mod-inline-err">${escapeHtml(rowErr)}</div>`
                    : ''
                }
              </div>

              <div class="ml-mod-actions">
                ${
                  activeInstall
                    ? `
                      <span class="ml-caption ml-mono ml-tabular">${escapeHtml(formatInstallProgressShort(activeInstall.progress))}</span>
                      <button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-cancel-install="${escapeHtml(activeInstall.projectId)}">${L('中止', 'Cancel')}</button>
                    `
                    : `
                      ${
                        updateVer
                          ? `<button type="button" class="ml-btn ml-btn-primary ml-btn-sm" data-update-mod="${escapeHtml(mod.id)}" ${isLauncherBusy ? 'disabled' : ''}>${L('更新', 'Update')}</button>`
                          : ''
                      }
                      <button
                        type="button"
                        role="switch"
                        aria-checked="${mod.enabled ? 'true' : 'false'}"
                        aria-label="${escapeHtml(L(`${displayName} を切り替え`, `Toggle ${displayName}`))}"
                        class="ml-switch${mod.enabled ? ' is-checked' : ''}"
                        data-toggle-mod="${escapeHtml(mod.id)}"
                        ${isDeleting || isLauncherBusy ? 'disabled' : ''}
                      >
                        <span class="ml-switch-thumb"></span>
                      </button>
                      ${
                        isModrinth
                          ? `<button type="button" class="ml-btn ml-btn-subtle ml-btn-icon" title="${L('詳細・バージョン切替', 'Details & Versions')}" aria-label="${L('詳細・バージョン切替', 'Details & Versions')}" data-open-installed-detail="${escapeHtml(mod.id)}">${icoExternalLink(14)}</button>`
                          : ''
                      }
                      <button
                        type="button"
                        class="ml-btn ml-btn-subtle ml-btn-icon"
                        title="${L('.jar を保存', 'Export .jar')}"
                        aria-label="${L('.jar を保存', 'Export .jar')}"
                        data-export-mod="${escapeHtml(mod.id)}"
                        ${isDeleting ? 'disabled' : ''}
                      >
                        ${icoDownload(14)}
                      </button>
                      <button
                        type="button"
                        class="ml-btn ${isConfirmingDel ? 'ml-btn-danger ml-btn-sm' : 'ml-btn-subtle ml-btn-icon ml-btn-trash'}"
                        title="${L('削除', 'Remove')}"
                        aria-label="${escapeHtml(L(`${displayName} を削除`, `Remove ${displayName}`))}"
                        data-remove-mod="${escapeHtml(mod.id)}"
                        ${isDeleting || isLauncherBusy ? 'disabled' : ''}
                      >
                        ${isConfirmingDel ? L('削除する', 'Confirm') : icoTrash(14)}
                      </button>
                    `
                }
              </div>
            </div>
          `;
        })
        .join('');
      attachIconImageHandlers(installedListEl);
    }

    const enabledMods = installedMods.filter((m) => m.enabled);
    const totalSize = installedMods.reduce((sum, m) => sum + m.size, 0);
    installedFooterEl.innerHTML = `
      <span class="ml-caption ml-mono ml-tabular">
        ${escapeHtml(
          L(
            `ユーザー Mod: ${installedMods.length} 件（有効 ${enabledMods.length} 件 · 合計 ${formatBytes(totalSize)}）`,
            `Custom mods: ${installedMods.length} (${enabledMods.length} enabled · ${formatBytes(totalSize)} total)`,
          ),
        )}
      </span>
      <span class="ml-caption">${L('ドラッグ＆ドロップで .jar を追加可能', 'Drag & drop .jar files anywhere to add')}</span>
    `;
    installedFooterEl.classList.remove('is-hidden');
    renderPresetsSection();
  };

  function formatInstallProgressShort(progress: ModrinthInstallProgress): string {
    if (progress.phase === 'resolving') {
      return L('依存確認中...', 'Resolving...');
    }
    if (progress.phase === 'saving') {
      return L('保存中...', 'Saving...');
    }
    const pct =
      progress.totalBytes > 0
        ? Math.min(100, Math.round((progress.loadedBytes / progress.totalBytes) * 100))
        : 0;
    if (progress.totalCount > 1) {
      return `${pct}% (${progress.currentIndex}/${progress.totalCount})`;
    }
    return progress.totalBytes > 0 ? `${pct}%` : formatBytes(progress.loadedBytes);
  }

  const renderBrowsePanel = (): void => {
    disabledOptSlugs = getDisabledOptimizationModSlugs();
    for (const pill of catPillBtns) {
      pill.classList.toggle('is-active', (pill.dataset.modCat ?? '') === browseCategory);
    }

    if (browseLoadedOnce && !browseError) {
      browseCountEl.textContent = L(
        `${browseTotalHits.toLocaleString()} 件`,
        `${browseTotalHits.toLocaleString()} mods`,
      );
    } else {
      browseCountEl.textContent = '';
    }

    // Skeleton loading for initial / new query search
    if (browseLoading && browseHits.length === 0) {
      browseListEl.innerHTML = Array.from({ length: 6 })
        .map(
          () => `
            <div class="ml-mr-card ml-skeleton-row" aria-hidden="true">
              <div class="ml-skeleton-box ml-mod-icon-lg"></div>
              <div class="ml-mr-card-body">
                <div class="ml-skeleton-line" style="width:42%;"></div>
                <div class="ml-skeleton-line" style="width:86%;"></div>
                <div class="ml-skeleton-line" style="width:52%;"></div>
              </div>
              <div class="ml-skeleton-pill"></div>
            </div>
          `,
        )
        .join('');
      browseFooterEl.classList.add('is-hidden');
      return;
    }

    // Initial search error state (shown inside the list region)
    if (browseError && browseHits.length === 0) {
      const waitSec =
        browseError.retryAt !== null ? Math.max(0, Math.ceil((browseError.retryAt - Date.now()) / 1000)) : 0;
      const retryLabel =
        browseError.kind === 'rate_limit' && waitSec > 0
          ? L(`再試行 (${waitSec}秒後)`, `Retry (${waitSec}s)`)
          : L('再試行', 'Retry');
      const retryDisabled = browseLoading || (browseError.kind === 'rate_limit' && waitSec > 0);
      browseListEl.innerHTML = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-ico">${icoAlertTriangle(20)}</div>
          <div class="ml-mods-empty-title">${
            browseError.kind === 'offline'
              ? L('オフラインです', 'You are offline')
              : L('Modrinth から読み込めませんでした', 'Could not load from Modrinth')
          }</div>
          <p class="ml-muted" style="margin:0;max-width:440px;">${escapeHtml(browseError.message)}</p>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-retry-browse="1" ${retryDisabled ? 'disabled' : ''}>
              ${browseLoading ? '<span class="ml-btn-spinner" aria-hidden="true"></span>' : icoRefresh(14)}
              <span>${escapeHtml(retryLabel)}</span>
            </button>
          </div>
        </div>
      `;
      browseFooterEl.classList.add('is-hidden');
      return;
    }

    // Filtered to zero state
    if (browseLoadedOnce && browseHits.length === 0) {
      const queryPart = browseQuery.trim()
        ? L(`「${browseQuery.trim()}」`, `"${browseQuery.trim()}"`)
        : browseCategory
          ? L(`「${getCategoryLabel(browseCategory)}」`, `"${getCategoryLabel(browseCategory)}"`)
          : L('現在の条件', 'current filters');
      browseListEl.innerHTML = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-ico">${icoSearch(20)}</div>
          <div class="ml-mods-empty-title">${escapeHtml(
            L(
              `${queryPart} に一致する Fabric ${TARGET_MC_VERSION} Mod が見つかりませんでした`,
              `No Fabric ${TARGET_MC_VERSION} mods matched ${queryPart}`,
            ),
          )}</div>
          <p class="ml-muted" style="margin:0;">
            ${L(
              'キーワードやカテゴリを変更するか、手元の .jar ファイルを直接追加できます。',
              'Try a different keyword or category, or upload a local .jar file directly.',
            )}
          </p>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-reset-browse="1">
              ${L('検索条件をリセット', 'Reset Filters')}
            </button>
          </div>
        </div>
      `;
      browseFooterEl.classList.add('is-hidden');
      return;
    }

    // Populated results
    browseListEl.innerHTML = browseHits
      .map((hit) => {
        const installed = findInstalledBySlugOrId(hit.project_id, hit.slug);
        const activeInstall = activeInstalls.get(hit.project_id);
        const isPreset = !installed && isPresetSlugActive(hit.slug);
        const displayTitle = hit.title.trim() || hit.slug || L('名称未設定', 'Untitled');
        const updatedRel = formatRelativeDate(hit.date_modified);
        const tagsHtml = renderTagPills(hit.display_categories?.length ? hit.display_categories : hit.categories, 3);
        const pct =
          activeInstall && activeInstall.progress.totalBytes > 0
            ? Math.min(
                100,
                Math.round((activeInstall.progress.loadedBytes / activeInstall.progress.totalBytes) * 100),
              )
            : 0;

        return `
          <article class="ml-mr-card" data-mr-project="${escapeHtml(hit.project_id)}">
            ${renderModIconHtml(displayTitle, hit.project_id, hit.icon_url, 48)}

            <div class="ml-mr-card-body">
              <div class="ml-mr-card-head">
                <button type="button" class="ml-mod-title-btn ml-mr-title" data-open-detail="${escapeHtml(hit.project_id)}">
                  ${escapeHtml(displayTitle)}
                </button>
                ${
                  hit.author
                    ? `<span class="ml-caption">${escapeHtml(L(`by ${hit.author}`, `by ${hit.author}`))}</span>`
                    : ''
                }
                ${
                  hit.client_side === 'unsupported'
                    ? `<span class="ml-badge ml-badge-warning">${L('サーバー専用', 'Server-only')}</span>`
                    : ''
                }
              </div>

              ${
                hit.description
                  ? `<p class="ml-mr-desc">${escapeHtml(hit.description)}</p>`
                  : ''
              }

              <div class="ml-mr-meta-row">
                <span class="ml-mr-stat ml-mono ml-tabular" title="${L('ダウンロード数', 'Downloads')}">
                  ${icoDownload(12)}
                  <span>${formatCompactNumber(hit.downloads)}</span>
                </span>
                ${updatedRel ? `<span class="ml-caption">${escapeHtml(updatedRel)}</span>` : ''}
                ${tagsHtml ? `<div class="ml-mod-tags">${tagsHtml}</div>` : ''}
              </div>
            </div>

            <div class="ml-mr-card-actions">
              ${
                activeInstall
                  ? `
                    <div class="ml-mr-installing">
                      <div class="ml-mr-installing-row">
                        <span class="ml-caption ml-mono ml-tabular">${escapeHtml(formatInstallProgressShort(activeInstall.progress))}</span>
                        <button type="button" class="ml-link-btn ml-caption" data-cancel-install="${escapeHtml(hit.project_id)}">
                          ${L('中止', 'Cancel')}
                        </button>
                      </div>
                      <div class="ml-progress-track">
                        <div class="ml-progress-fill" style="width:${activeInstall.progress.phase === 'resolving' ? 18 : Math.max(8, pct)}%"></div>
                      </div>
                    </div>
                  `
                  : installed
                    ? `
                      <div class="ml-mr-action-stack">
                        <span class="ml-badge ml-badge-success">
                          ${icoCheck(12)}
                          <span>${installed.enabled ? L('導入済み', 'Installed') : L('導入済み (無効)', 'Installed (Off)')}</span>
                        </span>
                        <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-open-detail="${escapeHtml(hit.project_id)}">
                          ${L('バージョン', 'Versions')}
                        </button>
                      </div>
                    `
                    : isPreset
                      ? `
                        <div class="ml-mr-action-stack">
                          <span class="ml-badge ml-badge-success" title="${escapeHtml(L('プリセット軽量化 Mod として自動適用されています', 'Auto-applied via built-in optimization preset'))}">
                            ${icoCheck(12)}
                            <span>${L('導入済み', 'Installed')}</span>
                          </span>
                          <span class="ml-caption">${L('プリセット', 'Preset')}</span>
                          <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-open-detail="${escapeHtml(hit.project_id)}">
                            ${L('バージョン', 'Versions')}
                          </button>
                        </div>
                      `
                      : `
                        <div class="ml-mr-action-stack">
                          <button
                            type="button"
                            class="ml-btn ml-btn-primary ml-btn-sm"
                            data-quick-install="${escapeHtml(hit.project_id)}"
                            ${isLauncherBusy ? 'disabled' : ''}
                          >
                            ${icoDownload(13)}
                            <span>${L('導入', 'Install')}</span>
                          </button>
                          <button type="button" class="ml-btn ml-btn-subtle ml-btn-sm" data-open-detail="${escapeHtml(hit.project_id)}">
                            ${L('詳細', 'Details')}
                          </button>
                        </div>
                      `
              }
            </div>
          </article>
        `;
      })
      .join('');
    attachIconImageHandlers(browseListEl);

    // Pagination / next-page error / list terminus
    const hasMore = browseHits.length < browseTotalHits;
    if (browseMoreError) {
      browseFooterEl.innerHTML = `
        <span class="ml-caption" style="color:var(--mona-danger-fg);">${escapeHtml(browseMoreError)}</span>
        <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-load-more="1">
          ${icoRefresh(13)}
          <span>${L('続きを再試行', 'Retry More')}</span>
        </button>
      `;
      browseFooterEl.classList.remove('is-hidden');
    } else if (hasMore) {
      browseFooterEl.innerHTML = `
        <span class="ml-caption ml-mono ml-tabular">
          ${escapeHtml(
            L(
              `${browseHits.length.toLocaleString()} / ${browseTotalHits.toLocaleString()} 件を表示中`,
              `Showing ${browseHits.length.toLocaleString()} of ${browseTotalHits.toLocaleString()}`,
            ),
          )}
        </span>
        <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-load-more="1" ${browseLoadingMore ? 'disabled' : ''}>
          ${browseLoadingMore ? '<span class="ml-btn-spinner" aria-hidden="true"></span>' : ''}
          <span>${browseLoadingMore ? L('読み込み中...', 'Loading...') : L('さらに読み込む', 'Load More')}</span>
        </button>
      `;
      browseFooterEl.classList.remove('is-hidden');
    } else if (browseHits.length > 0) {
      browseFooterEl.innerHTML = `
        <span class="ml-caption ml-mono ml-tabular">
          ${escapeHtml(
            L(
              `全 ${browseHits.length.toLocaleString()} 件を表示しました`,
              `Showing all ${browseHits.length.toLocaleString()} results`,
            ),
          )}
        </span>
      `;
      browseFooterEl.classList.remove('is-hidden');
    } else {
      browseFooterEl.classList.add('is-hidden');
    }
  };

  const renderDetailModal = (): void => {
    if (!detailModal || !detailModal.open) {
      detailBackdrop.classList.add('is-hidden');
      return;
    }

    const dm = detailModal;
    detailBackdrop.classList.remove('is-hidden');
    detailExtLink.href = `https://modrinth.com/mod/${encodeURIComponent(dm.slug || dm.projectId)}`;

    detailHeaderInfoEl.innerHTML = `
      ${renderModIconHtml(dm.title, dm.projectId, dm.iconUrl, 40)}
      <div class="ml-mod-detail-title-col">
        <h2 id="ml-mod-detail-title" class="ml-dialog-title">${escapeHtml(dm.title)}</h2>
        ${dm.author ? `<span class="ml-caption">by ${escapeHtml(dm.author)}</span>` : ''}
      </div>
    `;
    attachIconImageHandlers(detailHeaderInfoEl);

    disabledOptSlugs = getDisabledOptimizationModSlugs();
    const installed = findInstalledByProjectId(dm.projectId);
    const isPreset = !installed && isPresetSlugActive(dm.slug);
    const activeInstall = activeInstalls.get(dm.projectId);
    const preferredVersion = pickPreferredModrinthVersion(dm.versions);

    const proj = dm.project;
    const licenseId =
      typeof proj?.license === 'string'
        ? proj.license
        : proj?.license?.id || proj?.license?.name || '';
    const externalLinks: string[] = [];
    if (proj?.source_url) {
      externalLinks.push(
        `<a href="${escapeHtml(proj.source_url)}" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">${L('ソースコード', 'Source')} &#8599;</a>`,
      );
    }
    if (proj?.wiki_url) {
      externalLinks.push(
        `<a href="${escapeHtml(proj.wiki_url)}" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">Wiki &#8599;</a>`,
      );
    }
    if (proj?.issues_url) {
      externalLinks.push(
        `<a href="${escapeHtml(proj.issues_url)}" target="_blank" rel="noopener noreferrer" class="ml-link-btn ml-caption">Issues &#8599;</a>`,
      );
    }

    let versionsSectionHtml = '';
    if (dm.loading) {
      versionsSectionHtml = `
        <div class="ml-ver-list">
          ${Array.from({ length: 3 })
            .map(
              () => `
                <div class="ml-ver-row ml-skeleton-row" aria-hidden="true">
                  <div class="ml-mod-body">
                    <div class="ml-skeleton-line" style="width:45%;"></div>
                    <div class="ml-skeleton-line" style="width:72%;"></div>
                  </div>
                  <div class="ml-skeleton-pill"></div>
                </div>
              `,
            )
            .join('')}
        </div>
      `;
    } else if (dm.error) {
      versionsSectionHtml = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-title">${L('バージョン情報を読み込めませんでした', 'Could not load versions')}</div>
          <p class="ml-muted" style="margin:0;">${escapeHtml(dm.error)}</p>
          <div class="ml-mods-empty-actions">
            <button type="button" class="ml-btn ml-btn-secondary ml-btn-sm" data-retry-detail="1">
              ${L('再試行', 'Retry')}
            </button>
          </div>
        </div>
      `;
    } else if (dm.versions.length === 0) {
      versionsSectionHtml = `
        <div class="ml-mods-empty-frame">
          <div class="ml-mods-empty-title">${L(
            `Minecraft ${TARGET_MC_VERSION} (Fabric) 対応バージョンはありません`,
            `No versions for Minecraft ${TARGET_MC_VERSION} (Fabric)`,
          )}</div>
        </div>
      `;
    } else {
      versionsSectionHtml = `
        <div class="ml-ver-list">
          ${dm.versions
            .map((ver) => {
              const primaryFile = extractPrimaryVersionFile(ver);
              const isCurrent =
                Boolean(installed) &&
                (installed!.modrinthVersionId === ver.id ||
                  (primaryFile !== null && installed!.id === primaryFile.sha1));
              const channelClass =
                ver.version_type === 'release'
                  ? 'ml-badge-success'
                  : ver.version_type === 'beta'
                    ? 'ml-badge-warning'
                    : 'ml-badge-danger';
              const channelLabel =
                ver.version_type === 'release'
                  ? 'Release'
                  : ver.version_type === 'beta'
                    ? 'Beta'
                    : 'Alpha';

              const reqDeps = (ver.dependencies ?? []).filter(
                (d) => d.dependency_type === 'required' && Boolean(d.project_id) && d.project_id !== dm.projectId,
              );
              const depsHtml =
                reqDeps.length > 0
                  ? `
                    <div class="ml-ver-deps">
                      <span class="ml-caption">${L('必須依存:', 'Requires:')}</span>
                      ${reqDeps
                        .map((dep) => {
                          const depId = dep.project_id!;
                          const depProj = dm.depProjects.get(depId);
                          const depName = depProj?.title ?? depId;
                          const depInstalled = findInstalledByProjectId(depId);
                          const depIsPreset = !depInstalled && Boolean(depProj?.slug && isPresetSlugActive(depProj.slug));
                          const statusTag = depInstalled
                            ? depInstalled.enabled
                              ? L('導入済み', 'Installed')
                              : L('無効中', 'Disabled')
                            : depIsPreset
                              ? L('導入済み (プリセット)', 'Installed (Preset)')
                              : dm.includeDeps
                                ? L('自動導入', 'Auto')
                                : L('未導入', 'Missing');
                          return `<span class="ml-badge${depInstalled?.enabled || depIsPreset ? ' ml-badge-success' : ''}">${escapeHtml(depName)} · ${escapeHtml(statusTag)}</span>`;
                        })
                        .join('')}
                    </div>
                  `
                  : '';

              const changelogText = (ver.changelog ?? '').trim();
              const changelogHtml = changelogText
                ? `
                  <details class="ml-ver-changelog">
                    <summary class="ml-caption">${L('変更履歴を表示', 'Show changelog')}</summary>
                    <pre class="ml-ver-changelog-pre">${escapeHtml(changelogText)}</pre>
                  </details>
                `
                : '';

              return `
                <div class="ml-ver-row${isCurrent ? ' is-current' : ''}">
                  <div class="ml-ver-main">
                    <div class="ml-ver-title-line">
                      <strong>${escapeHtml(ver.version_number || ver.name)}</strong>
                      <span class="ml-badge ${channelClass}">${channelLabel}</span>
                      ${
                        ver.id === preferredVersion?.id
                          ? `<span class="ml-badge">${L('推奨', 'Recommended')}</span>`
                          : ''
                      }
                    </div>
                    <div class="ml-caption ml-mono ml-tabular">
                      ${escapeHtml(
                        [
                          formatRelativeDate(ver.date_published),
                          primaryFile && primaryFile.size > 0 ? formatBytes(primaryFile.size) : '',
                          `${formatCompactNumber(ver.downloads)} DL`,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      )}
                    </div>
                    ${depsHtml}
                    ${changelogHtml}
                  </div>
                  <div class="ml-ver-actions">
                    ${
                      isCurrent
                        ? `<span class="ml-badge ml-badge-success">${icoCheck(12)} ${L('導入済み', 'Installed')}</span>`
                        : isPreset && ver.id === preferredVersion?.id
                          ? `<span class="ml-badge ml-badge-success">${icoCheck(12)} ${L('導入済み (プリセット)', 'Installed (Preset)')}</span>`
                          : `<button
                              type="button"
                              class="ml-btn ${installed || isPreset ? 'ml-btn-secondary' : 'ml-btn-primary'} ml-btn-sm"
                              data-install-version="${escapeHtml(ver.id)}"
                              ${!primaryFile || Boolean(activeInstall) || isLauncherBusy ? 'disabled' : ''}
                            >
                              ${icoDownload(13)}
                              <span>${installed || isPreset ? L('切替', 'Switch') : L('導入', 'Install')}</span>
                            </button>`
                    }
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    const activeProgressPct =
      activeInstall && activeInstall.progress.totalBytes > 0
        ? Math.min(
            100,
            Math.round((activeInstall.progress.loadedBytes / activeInstall.progress.totalBytes) * 100),
          )
        : 0;

    detailBodyEl.innerHTML = `
      ${dm.description ? `<p class="ml-mod-detail-desc">${escapeHtml(dm.description)}</p>` : ''}

      ${
        proj
          ? `
            <div class="ml-mod-detail-stats">
              <span class="ml-badge ml-mono ml-tabular">${icoDownload(12)} ${formatCompactNumber(proj.downloads)}</span>
              <span class="ml-badge">${L('クライアント', 'Client')}: ${escapeHtml(formatSideLabel(proj.client_side))}</span>
              <span class="ml-badge">${L('サーバー', 'Server')}: ${escapeHtml(formatSideLabel(proj.server_side))}</span>
              ${licenseId ? `<span class="ml-badge ml-mono">${escapeHtml(licenseId)}</span>` : ''}
            </div>
            ${externalLinks.length > 0 ? `<div class="ml-links-row">${externalLinks.join('')}</div>` : ''}
          `
          : ''
      }

      ${
        activeInstall
          ? `
            <div class="ml-notice ml-notice-info">
              <div class="ml-progress-meta">
                <span class="ml-mono ml-progress-file">
                  ${escapeHtml(
                    `${activeInstall.progress.currentModName} · ${formatInstallProgressShort(activeInstall.progress)}`,
                  )}
                </span>
                <button type="button" class="ml-btn ml-btn-danger ml-btn-sm" data-cancel-install="${escapeHtml(dm.projectId)}">
                  ${L('中止', 'Cancel')}
                </button>
              </div>
              <div class="ml-progress-track">
                <div class="ml-progress-fill" style="width:${activeInstall.progress.phase === 'resolving' ? 18 : Math.max(8, activeProgressPct)}%"></div>
              </div>
            </div>
          `
          : ''
      }

      ${
        isPreset
          ? `
            <div class="ml-notice ml-mods-banner">
              <div class="ml-mods-banner-body">
                <span class="ml-badge ml-badge-success">${icoCheck(12)} ${L('導入済み (プリセット)', 'Installed (Preset)')}</span>
                <span class="ml-muted">${L(
                  '標準の軽量化 Mod として自動適用されます。別バージョンを使いたい場合は下から導入できます。',
                  'Auto-applied as a built-in optimization mod. You can still pin a specific version below.',
                )}</span>
              </div>
            </div>
          `
          : ''
      }

      <div class="ml-mod-detail-bar">
        <label class="ml-mods-client-toggle">
          <input id="ml-detail-include-deps" type="checkbox" class="ml-checkbox" ${dm.includeDeps ? 'checked' : ''} />
          <span>${L('必要な依存 Mod も自動で導入する', 'Auto-install required dependencies')}</span>
        </label>
        ${
          preferredVersion && !activeInstall && !isPreset
            ? `<button type="button" class="ml-btn ml-btn-primary ml-btn-sm" data-install-version="${escapeHtml(preferredVersion.id)}" ${isLauncherBusy ? 'disabled' : ''}>
                ${icoDownload(13)}
                <span>${installed ? L('推奨版を導入', 'Install Recommended') : L('最新版を導入', 'Install Latest')}</span>
              </button>`
            : ''
        }
      </div>

      <div class="ml-section">
        <h3 class="ml-section-title">${L(`対応バージョン (Fabric · ${TARGET_MC_VERSION})`, `Compatible Versions (Fabric · ${TARGET_MC_VERSION})`)}</h3>
        ${versionsSectionHtml}
      </div>
    `;
  };

  const refreshInstalledMods = async (): Promise<void> => {
    try {
      const mods = await listMods();
      if (disposed) return;
      installedMods = mods;
      installedLoading = false;
      installedError = null;
      // Clean stale update entries for removed/updated mods
      const currentIds = new Set(mods.map((m) => m.id));
      for (const id of Array.from(availableUpdates.keys())) {
        if (!currentIds.has(id)) {
          availableUpdates.delete(id);
        }
      }
    } catch (err) {
      if (disposed) return;
      installedLoading = false;
      installedError = err instanceof Error ? err.message : String(err);
    }
    syncHeaderAndTabs();
    renderInstalledPanel();
    if (activeTab === 'browse' && browseLoadedOnce) {
      renderBrowsePanel();
    }
    if (detailModal?.open) {
      renderDetailModal();
    }
  };

  const stopRateLimitTimer = (): void => {
    if (rateLimitInterval !== null) {
      window.clearInterval(rateLimitInterval);
      rateLimitInterval = null;
    }
  };

  const runBrowseSearch = async (append = false): Promise<void> => {
    stopRateLimitTimer();
    if (!append) {
      browseAbort?.abort();
      browseAbort = new AbortController();
      browseLoading = true;
      browseError = null;
      browseMoreError = null;
      browseHits = [];
      browseTotalHits = 0;
    } else {
      if (browseLoadingMore || browseLoading) return;
      browseAbort?.abort();
      browseAbort = new AbortController();
      browseLoadingMore = true;
      browseMoreError = null;
    }
    const signal = browseAbort.signal;
    renderBrowsePanel();

    try {
      const res = await searchModrinthMods({
        query: browseQuery,
        mcVersion: TARGET_MC_VERSION,
        category: browseCategory,
        sort: browseSort,
        clientCompatibleOnly: browseClientOnly,
        offset: append ? browseHits.length : 0,
        limit: BROWSE_PAGE_SIZE,
        signal,
      });
      if (disposed || signal.aborted) return;

      if (append) {
        const existingIds = new Set(browseHits.map((h) => h.project_id));
        const nextHits = res.hits.filter((h) => !existingIds.has(h.project_id));
        browseHits = [...browseHits, ...nextHits];
      } else {
        browseHits = res.hits;
      }
      browseTotalHits = res.total_hits;
      browseLoadedOnce = true;
      browseError = null;
      browseMoreError = null;
    } catch (err) {
      if (disposed || isAbortError(err)) return;
      const apiErr = err instanceof ModrinthApiError ? err : null;
      const message = err instanceof Error ? err.message : String(err);
      if (append) {
        browseMoreError = message;
      } else {
        const retryAt =
          apiErr?.kind === 'rate_limit' && apiErr.retryAfterSec
            ? Date.now() + apiErr.retryAfterSec * 1000
            : null;
        browseError = {
          kind: apiErr?.kind ?? 'network',
          message,
          retryAt,
        };
        if (retryAt !== null) {
          rateLimitInterval = window.setInterval(() => {
            if (disposed || !browseError || browseError.retryAt === null) {
              stopRateLimitTimer();
              return;
            }
            if (Date.now() >= browseError.retryAt) {
              stopRateLimitTimer();
            }
            if (activeTab === 'browse') {
              renderBrowsePanel();
            }
          }, 1000);
        }
      }
    } finally {
      if (!disposed) {
        browseLoading = false;
        browseLoadingMore = false;
        renderBrowsePanel();
      }
    }
  };

  const startModInstall = async (
    project: {
      project_id: string;
      slug: string;
      title: string;
      icon_url?: string | null;
      description?: string | null;
      author?: string | null;
    },
    version?: ModrinthVersion | null,
    includeRequiredDeps = true,
  ): Promise<void> => {
    if (activeInstalls.has(project.project_id)) return;
    const ac = new AbortController();
    const entry: ActiveInstallEntry = {
      projectId: project.project_id,
      versionId: version?.id ?? null,
      abort: ac,
      progress: {
        phase: 'resolving',
        currentModName: project.title,
        currentIndex: 0,
        totalCount: 1,
        loadedBytes: 0,
        totalBytes: 0,
      },
    };
    activeInstalls.set(project.project_id, entry);
    renderBrowsePanel();
    renderInstalledPanel();
    if (detailModal?.open && detailModal.projectId === project.project_id) {
      renderDetailModal();
    }

    let lastRenderAt = 0;
    try {
      const result = await installModrinthMod({
        project,
        version,
        mcVersion: TARGET_MC_VERSION,
        includeRequiredDeps,
        enableDisabledDeps: true,
        signal: ac.signal,
        onProgress: (progress) => {
          entry.progress = progress;
          const now = performance.now();
          if (now - lastRenderAt > 80 || progress.phase !== 'downloading') {
            lastRenderAt = now;
            if (!disposed) {
              if (activeTab === 'browse') renderBrowsePanel();
              else renderInstalledPanel();
              if (detailModal?.open && detailModal.projectId === project.project_id) {
                renderDetailModal();
              }
            }
          }
        },
      });

      if (disposed) return;
      const depCount = Math.max(0, result.installed.length - 1) + result.enabledExisting.length;
      if (depCount > 0) {
        showToast(
          L(
            `${project.title} を導入しました（依存 Mod ${depCount} 件も適用）`,
            `Installed ${project.title} (+${depCount} dependenc${depCount === 1 ? 'y' : 'ies'})`,
          ),
          3000,
        );
      } else {
        showToast(L(`${project.title} を導入しました`, `Installed ${project.title}`));
      }

      if (result.unresolvedDependencyIds.length > 0) {
        showToast(
          L(
            `一部の必須依存 Mod (${result.unresolvedDependencyIds.length} 件) に ${TARGET_MC_VERSION} 対応版が見つかりませんでした`,
            `${result.unresolvedDependencyIds.length} required dependenc${result.unresolvedDependencyIds.length === 1 ? 'y has' : 'ies have'} no ${TARGET_MC_VERSION} release`,
          ),
          3800,
        );
      }
    } catch (err) {
      if (disposed) return;
      if (isAbortError(err)) {
        showToast(L(`${project.title} の導入をキャンセルしました`, `Canceled installing ${project.title}`));
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(L(`導入エラー: ${msg}`, `Install failed: ${msg}`), 4000);
      }
    } finally {
      activeInstalls.delete(project.project_id);
      if (!disposed) {
        await refreshInstalledMods();
      }
    }
  };

  const openDetailModal = async (seed: {
    projectId: string;
    slug: string;
    title: string;
    author?: string;
    iconUrl?: string | null;
    description?: string | null;
  }): Promise<void> => {
    lastDetailTriggerEl = document.activeElement as HTMLElement | null;
    detailAbort?.abort();
    detailAbort = new AbortController();
    const signal = detailAbort.signal;

    detailModal = {
      open: true,
      projectId: seed.projectId,
      slug: seed.slug,
      title: seed.title,
      author: seed.author ?? '',
      iconUrl: seed.iconUrl ?? null,
      description: seed.description ?? '',
      project: null,
      versions: [],
      depProjects: new Map(),
      loading: true,
      error: null,
      includeDeps: true,
    };
    renderDetailModal();
    detailCloseBtn.focus();

    try {
      const [proj, versions] = await Promise.all([
        getModrinthProject(seed.projectId, signal),
        getModrinthProjectVersions(seed.projectId, TARGET_MC_VERSION, signal),
      ]);
      if (disposed || signal.aborted || !detailModal) return;

      detailModal.project = proj;
      detailModal.slug = proj.slug || detailModal.slug;
      detailModal.title = proj.title || detailModal.title;
      detailModal.iconUrl = proj.icon_url ?? detailModal.iconUrl;
      detailModal.description = proj.description || detailModal.description;
      detailModal.versions = versions;

      const depIds = new Set<string>();
      for (const ver of versions) {
        for (const dep of ver.dependencies ?? []) {
          if (dep.dependency_type === 'required' && dep.project_id && dep.project_id !== proj.id) {
            depIds.add(dep.project_id);
          }
        }
      }
      if (depIds.size > 0) {
        const depMap = await getModrinthProjectsBatch(Array.from(depIds), signal).catch(
          () => new Map<string, ModrinthProject>(),
        );
        if (!disposed && !signal.aborted && detailModal) {
          detailModal.depProjects = depMap;
        }
      }

      if (!disposed && !signal.aborted && detailModal) {
        detailModal.loading = false;
        renderDetailModal();
      }
    } catch (err) {
      if (disposed || isAbortError(err) || !detailModal) return;
      detailModal.loading = false;
      detailModal.error = err instanceof Error ? err.message : String(err);
      renderDetailModal();
    }
  };

  const closeDetailModal = (): void => {
    if (!detailModal?.open) return;
    detailAbort?.abort();
    detailAbort = null;
    detailModal = null;
    detailBackdrop.classList.add('is-hidden');
    lastDetailTriggerEl?.focus();
    lastDetailTriggerEl = null;
  };

  const handleImportFiles = async (files: FileList | File[]): Promise<void> => {
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;

    let added = 0;
    let noFabricMeta = 0;
    const errors: string[] = [];

    for (let i = 0; i < fileArr.length; i++) {
      const f = fileArr[i];
      importBanner = {
        active: true,
        current: i + 1,
        total: fileArr.length,
        fileName: f.name,
        error: null,
      };
      renderInstalledPanel();

      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const saved = await addModFile(f.name, bytes, { source: 'local' });
        added++;
        if (saved.hasFabricModJson === false) {
          noFabricMeta++;
        }
      } catch (err) {
        errors.push(
          `${f.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (disposed) return;
    if (errors.length > 0) {
      importBanner = {
        active: false,
        current: fileArr.length,
        total: fileArr.length,
        fileName: '',
        error: errors.join(' / '),
      };
    } else {
      importBanner = null;
    }

    if (added > 0) {
      activeTab = 'installed';
      syncHeaderAndTabs();
      showToast(
        noFabricMeta > 0
          ? L(
              `${added} 件追加しました（うち ${noFabricMeta} 件は fabric.mod.json 未検出）`,
              `Added ${added} mod${added === 1 ? '' : 's'} (${noFabricMeta} missing fabric.mod.json)`,
            )
          : L(
              `${added} 件の Mod を追加しました`,
              `Added ${added} mod${added === 1 ? '' : 's'}`,
            ),
        2800,
      );
    }
    await refreshInstalledMods();
  };

  const runCheckUpdates = async (): Promise<void> => {
    if (checkingUpdates || installedMods.length === 0) return;
    checkingUpdates = true;
    updateCheckError = null;
    renderInstalledPanel();

    try {
      const updates = await checkModrinthUpdates(installedMods, TARGET_MC_VERSION);
      if (disposed) return;
      availableUpdates = updates;
      if (updates.size === 0) {
        showToast(L('すべての Mod は最新です', 'All mods are up to date'));
      } else {
        showToast(
          L(
            `${updates.size} 件のアップデートが見つかりました`,
            `Found ${updates.size} update${updates.size === 1 ? '' : 's'}`,
          ),
        );
      }
    } catch (err) {
      if (disposed) return;
      updateCheckError = err instanceof Error ? err.message : String(err);
    } finally {
      if (!disposed) {
        checkingUpdates = false;
        renderInstalledPanel();
      }
    }
  };

  const updateSingleMod = async (modId: string): Promise<void> => {
    const mod = installedMods.find((m) => m.id === modId);
    const nextVer = availableUpdates.get(modId);
    if (!mod || !nextVer) return;
    const projectId = mod.modrinthProjectId || nextVer.project_id;
    let slug = mod.modrinthSlug || projectId;
    let iconUrl = mod.iconUrl ?? null;
    let description = mod.description ?? null;
    let title = mod.name;

    if (!mod.modrinthProjectId) {
      const proj = await getModrinthProject(projectId).catch(() => null);
      if (proj) {
        slug = proj.slug;
        title = proj.title;
        iconUrl = proj.icon_url ?? iconUrl;
        description = proj.description ?? description;
      }
    }

    await startModInstall(
      {
        project_id: projectId,
        slug,
        title,
        icon_url: iconUrl,
        description,
        author: mod.authors?.[0] ?? null,
      },
      nextVer,
      true,
    );
    // If the old record had no modrinthProjectId (originally local JAR), remove old SHA-1 record now.
    if (!mod.modrinthProjectId) {
      await removeMod(mod.id).catch(() => {});
    }
    availableUpdates.delete(modId);
    await refreshInstalledMods();
  };

  const fixMissingDependencies = async (): Promise<void> => {
    if (fixingMissingDeps) return;
    const missing = computeMissingRequiredDeps();
    if (missing.missingProjectIds.length === 0 && missing.disabledMods.length === 0) return;
    fixingMissingDeps = true;
    renderInstalledPanel();

    try {
      for (const disabledMod of missing.disabledMods) {
        await setModEnabled(disabledMod.id, true);
      }
      if (missing.missingProjectIds.length > 0) {
        const projMap = await getModrinthProjectsBatch(missing.missingProjectIds).catch(
          () => new Map<string, ModrinthProject>(),
        );
        for (const depProjectId of missing.missingProjectIds) {
          const proj = projMap.get(depProjectId);
          await installModrinthMod({
            project: {
              project_id: depProjectId,
              slug: proj?.slug ?? depProjectId,
              title: proj?.title ?? depProjectId,
              icon_url: proj?.icon_url ?? null,
              description: proj?.description ?? null,
            },
            mcVersion: TARGET_MC_VERSION,
            includeRequiredDeps: true,
            enableDisabledDeps: true,
          });
        }
      }
      if (!disposed) {
        showToast(L('不足していた依存 Mod を導入・有効化しました', 'Missing dependencies installed/enabled'));
      }
    } catch (err) {
      if (!disposed) {
        showToast(
          L(
            `依存 Mod の解決に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to resolve dependencies: ${err instanceof Error ? err.message : String(err)}`,
          ),
          3800,
        );
      }
    } finally {
      if (!disposed) {
        fixingMissingDeps = false;
        await refreshInstalledMods();
      }
    }
  };

  const switchTab = (tab: ModManagerTab): void => {
    activeTab = tab;
    syncHeaderAndTabs();
    if (tab === 'browse' && !browseLoadedOnce && !browseLoading) {
      void runBrowseSearch(false);
    } else if (tab === 'installed') {
      renderInstalledPanel();
    } else if (tab === 'browse') {
      renderBrowsePanel();
    }
  };

  // --- Event Listeners ---

  backBtn.addEventListener('click', () => options.onBack());
  themeBtn.addEventListener('click', () => options.onToggleTheme());
  langBtn.addEventListener('click', () => options.onToggleLocale());
  switchFabricBtn.addEventListener('click', () => {
    options.onSwitchToFabric();
  });

  uploadBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void handleImportFiles(fileInput.files);
    }
  });

  tabInstalledBtn.addEventListener('click', () => switchTab('installed'));
  tabBrowseBtn.addEventListener('click', () => switchTab('browse'));

  // Drag & Drop handlers on the Mod Manager card
  const hasFilePayload = (ev: DragEvent): boolean =>
    Boolean(ev.dataTransfer?.types && Array.from(ev.dataTransfer.types).includes('Files'));

  const onDragEnter = (ev: DragEvent): void => {
    if (!hasFilePayload(ev)) return;
    ev.preventDefault();
    dragDepth++;
    dropOverlayEl.classList.remove('is-hidden');
  };

  const onDragOver = (ev: DragEvent): void => {
    if (!hasFilePayload(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer) {
      ev.dataTransfer.dropEffect = 'copy';
    }
  };

  const onDragLeave = (ev: DragEvent): void => {
    if (!hasFilePayload(ev)) return;
    ev.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      dropOverlayEl.classList.add('is-hidden');
    }
  };

  const onDrop = (ev: DragEvent): void => {
    ev.preventDefault();
    dragDepth = 0;
    dropOverlayEl.classList.add('is-hidden');
    if (ev.dataTransfer?.files && ev.dataTransfer.files.length > 0) {
      void handleImportFiles(ev.dataTransfer.files);
    }
  };

  cardEl.addEventListener('dragenter', onDragEnter);
  cardEl.addEventListener('dragover', onDragOver);
  cardEl.addEventListener('dragleave', onDragLeave);
  cardEl.addEventListener('drop', onDrop);

  // Installed toolbar listeners
  installedSearchInput.addEventListener('input', () => {
    installedQuery = installedSearchInput.value;
    installedSearchClearBtn.classList.toggle('is-hidden', !installedQuery);
    renderInstalledPanel();
  });

  installedSearchClearBtn.addEventListener('click', () => {
    installedQuery = '';
    installedSearchInput.value = '';
    installedSearchClearBtn.classList.add('is-hidden');
    installedSearchInput.focus();
    renderInstalledPanel();
  });

  for (const btn of installedFilterBtns) {
    btn.addEventListener('click', () => {
      const f = btn.dataset.installedFilter;
      if (f === 'all' || f === 'enabled' || f === 'disabled') {
        installedFilter = f;
        renderInstalledPanel();
      }
    });
  }

  checkUpdatesBtn.addEventListener('click', () => {
    void runCheckUpdates();
  });

  toggleAllBtn.addEventListener('click', () => {
    const enable = toggleAllBtn.dataset.bulkAction === 'enable';
    void setAllModsEnabled(enable).then(
      () => {
        showToast(
          enable
            ? L('すべてのユーザー Mod を有効にしました', 'Enabled all custom mods')
            : L('すべてのユーザー Mod を無効にしました', 'Disabled all custom mods'),
        );
      },
      (err) => {
        showToast(err instanceof Error ? err.message : String(err), 3500);
      },
    );
  });

  presetsResetBtn.addEventListener('click', () => {
    resetOptimizationModPrefs();
    showToast(L('プリセット軽量化 Mod をすべて有効に戻しました', 'Reset optimization presets to defaults'));
  });

  // Delegated listeners for Installed Alerts
  installedAlertsEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('[data-dismiss-import-err]')) {
      importBanner = null;
      renderInstalledPanel();
      return;
    }
    if (target.closest('[data-retry-updates]')) {
      void runCheckUpdates();
      return;
    }
    if (target.closest('[data-fix-missing-deps]')) {
      void fixMissingDependencies();
      return;
    }
    if (target.closest('[data-update-all]')) {
      if (updatingAll) return;
      updatingAll = true;
      renderInstalledPanel();
      void (async () => {
        try {
          const ids = Array.from(availableUpdates.keys());
          for (const id of ids) {
            if (disposed) break;
            await updateSingleMod(id);
          }
        } finally {
          if (!disposed) {
            updatingAll = false;
            renderInstalledPanel();
          }
        }
      })();
    }
  });

  // Delegated listeners for Installed List
  installedListEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('[data-goto-browse]')) {
      switchTab('browse');
      return;
    }
    if (target.closest('[data-trigger-upload]')) {
      fileInput.value = '';
      fileInput.click();
      return;
    }
    if (target.closest('[data-clear-installed-filter]')) {
      installedQuery = '';
      installedFilter = 'all';
      installedSearchInput.value = '';
      installedSearchClearBtn.classList.add('is-hidden');
      renderInstalledPanel();
      return;
    }
    if (target.closest('[data-retry-installed]')) {
      installedLoading = true;
      installedError = null;
      renderInstalledPanel();
      void refreshInstalledMods();
      return;
    }

    const cancelBtn = target.closest<HTMLElement>('[data-cancel-install]');
    if (cancelBtn?.dataset.cancelInstall) {
      activeInstalls.get(cancelBtn.dataset.cancelInstall)?.abort.abort();
      return;
    }

    const updateBtn = target.closest<HTMLElement>('[data-update-mod]');
    if (updateBtn?.dataset.updateMod) {
      void updateSingleMod(updateBtn.dataset.updateMod);
      return;
    }

    const toggleBtn = target.closest<HTMLElement>('[data-toggle-mod]');
    if (toggleBtn?.dataset.toggleMod) {
      const id = toggleBtn.dataset.toggleMod;
      const mod = installedMods.find((m) => m.id === id);
      if (!mod) return;
      const prev = mod.enabled;
      const next = !prev;
      rowErrors.delete(id);
      mod.enabled = next;
      syncHeaderAndTabs();
      renderInstalledPanel();
      void setModEnabled(id, next).catch((err) => {
        if (disposed) return;
        // Visible rollback on persistence failure
        mod.enabled = prev;
        rowErrors.set(
          id,
          L(
            `保存に失敗したため元に戻しました: ${err instanceof Error ? err.message : String(err)}`,
            `Failed to save; rolled back: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        syncHeaderAndTabs();
        renderInstalledPanel();
      });
      return;
    }

    const detailBtn = target.closest<HTMLElement>('[data-open-installed-detail]');
    if (detailBtn?.dataset.openInstalledDetail) {
      const mod = installedMods.find((m) => m.id === detailBtn.dataset.openInstalledDetail);
      if (mod?.modrinthProjectId) {
        void openDetailModal({
          projectId: mod.modrinthProjectId,
          slug: mod.modrinthSlug || mod.modrinthProjectId,
          title: mod.name,
          author: mod.authors?.[0] ?? '',
          iconUrl: mod.iconUrl,
          description: mod.description,
        });
      }
      return;
    }

    const exportBtn = target.closest<HTMLElement>('[data-export-mod]');
    if (exportBtn?.dataset.exportMod) {
      const id = exportBtn.dataset.exportMod;
      void getModFileBytes(id).then((res) => {
        if (!res) return;
        const blob = new Blob([res.bytes.slice()], { type: 'application/java-archive' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = res.fileName.endsWith('.jar') ? res.fileName : `${res.fileName}.jar`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
        showToast(L(`${res.fileName} を保存しました`, `Exported ${res.fileName}`));
      });
      return;
    }

    const removeBtn = target.closest<HTMLElement>('[data-remove-mod]');
    if (removeBtn?.dataset.removeMod) {
      const id = removeBtn.dataset.removeMod;
      const mod = installedMods.find((m) => m.id === id);
      if (!mod || deletingIds.has(id)) return;

      if (!confirmDeleteIds.has(id)) {
        confirmDeleteIds.add(id);
        const prevTimer = confirmDeleteTimers.get(id);
        if (prevTimer) window.clearTimeout(prevTimer);
        confirmDeleteTimers.set(
          id,
          window.setTimeout(() => {
            confirmDeleteIds.delete(id);
            confirmDeleteTimers.delete(id);
            if (!disposed) renderInstalledPanel();
          }, 3500),
        );
        renderInstalledPanel();
        return;
      }

      // Confirmed deletion: dim row while IndexedDB confirms (no optimistic drop)
      confirmDeleteIds.delete(id);
      const t = confirmDeleteTimers.get(id);
      if (t) {
        window.clearTimeout(t);
        confirmDeleteTimers.delete(id);
      }
      deletingIds.add(id);
      rowErrors.delete(id);
      renderInstalledPanel();

      void removeMod(id)
        .then(() => {
          if (disposed) return;
          deletingIds.delete(id);
          availableUpdates.delete(id);
          showToast(L(`${mod.name} を削除しました`, `Removed ${mod.name}`));
        })
        .catch((err) => {
          if (disposed) return;
          deletingIds.delete(id);
          rowErrors.set(
            id,
            L(
              `削除に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
              `Failed to remove: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
          renderInstalledPanel();
        });
    }
  });

  // Delegated listeners for Built-in Optimization Presets
  presetsListEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    const toggleBtn = target?.closest<HTMLElement>('[data-preset-toggle]');
    if (!toggleBtn?.dataset.presetToggle) return;
    const slug = toggleBtn.dataset.presetToggle;
    const currentlyEnabled = !getDisabledOptimizationModSlugs().has(slug);
    setOptimizationModEnabled(slug, !currentlyEnabled);
    renderPresetsSection();
  });

  // Browse toolbar listeners
  const scheduleBrowseSearch = (immediate = false): void => {
    if (browseDebounceTimer !== null) {
      window.clearTimeout(browseDebounceTimer);
      browseDebounceTimer = null;
    }
    if (immediate) {
      void runBrowseSearch(false);
    } else {
      browseDebounceTimer = window.setTimeout(() => {
        browseDebounceTimer = null;
        void runBrowseSearch(false);
      }, 300);
    }
  };

  browseSearchInput.addEventListener('input', () => {
    const prevEmpty = !browseQuery.trim();
    browseQuery = browseSearchInput.value;
    const nowEmpty = !browseQuery.trim();
    browseSearchClearBtn.classList.toggle('is-hidden', !browseQuery);

    if (!browseSortTouched) {
      if (prevEmpty && !nowEmpty) {
        browseSort = 'relevance';
        browseSortSelect.value = browseSort;
      } else if (!prevEmpty && nowEmpty) {
        browseSort = 'downloads';
        browseSortSelect.value = browseSort;
      }
    }
    scheduleBrowseSearch(false);
  });

  browseSearchInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      scheduleBrowseSearch(true);
    }
  });

  browseSearchClearBtn.addEventListener('click', () => {
    browseQuery = '';
    browseSearchInput.value = '';
    browseSearchClearBtn.classList.add('is-hidden');
    if (!browseSortTouched) {
      browseSort = 'downloads';
      browseSortSelect.value = browseSort;
    }
    browseSearchInput.focus();
    scheduleBrowseSearch(true);
  });

  browseSortSelect.addEventListener('change', () => {
    const val = browseSortSelect.value as ModrinthSortIndex;
    browseSort = val;
    browseSortTouched = true;
    scheduleBrowseSearch(true);
  });

  clientOnlyCheckbox.addEventListener('change', () => {
    browseClientOnly = clientOnlyCheckbox.checked;
    scheduleBrowseSearch(true);
  });

  for (const pill of catPillBtns) {
    pill.addEventListener('click', () => {
      const nextCat = pill.dataset.modCat ?? '';
      if (nextCat === browseCategory) return;
      browseCategory = nextCat;
      scheduleBrowseSearch(true);
    });
  }

  // Delegated listeners for Browse results & pagination
  browseListEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('[data-retry-browse]')) {
      void runBrowseSearch(false);
      return;
    }
    if (target.closest('[data-reset-browse]')) {
      browseQuery = '';
      browseCategory = '';
      browseClientOnly = true;
      browseSort = 'downloads';
      browseSortTouched = false;
      browseSearchInput.value = '';
      browseSearchClearBtn.classList.add('is-hidden');
      browseSortSelect.value = browseSort;
      clientOnlyCheckbox.checked = true;
      void runBrowseSearch(false);
      return;
    }

    const cancelBtn = target.closest<HTMLElement>('[data-cancel-install]');
    if (cancelBtn?.dataset.cancelInstall) {
      activeInstalls.get(cancelBtn.dataset.cancelInstall)?.abort.abort();
      return;
    }

    const installBtn = target.closest<HTMLElement>('[data-quick-install]');
    if (installBtn?.dataset.quickInstall) {
      const hit = browseHits.find((h) => h.project_id === installBtn.dataset.quickInstall);
      if (hit) {
        void startModInstall(hit, null, true);
      }
      return;
    }

    const detailBtn = target.closest<HTMLElement>('[data-open-detail]');
    if (detailBtn?.dataset.openDetail) {
      const hit = browseHits.find((h) => h.project_id === detailBtn.dataset.openDetail);
      if (hit) {
        void openDetailModal({
          projectId: hit.project_id,
          slug: hit.slug,
          title: hit.title,
          author: hit.author,
          iconUrl: hit.icon_url,
          description: hit.description,
        });
      }
    }
  });

  browseFooterEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (target?.closest('[data-load-more]')) {
      void runBrowseSearch(true);
    }
  });

  // Detail modal listeners
  detailCloseBtn.addEventListener('click', closeDetailModal);
  detailBackdrop.addEventListener('click', (ev) => {
    if (ev.target === detailBackdrop) {
      closeDetailModal();
    }
  });

  detailBodyEl.addEventListener('change', (ev) => {
    const target = ev.target as HTMLInputElement | null;
    if (target?.id === 'ml-detail-include-deps' && detailModal) {
      detailModal.includeDeps = target.checked;
      renderDetailModal();
    }
  });

  detailBodyEl.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target || !detailModal) return;

    if (target.closest('[data-retry-detail]')) {
      void openDetailModal({
        projectId: detailModal.projectId,
        slug: detailModal.slug,
        title: detailModal.title,
        author: detailModal.author,
        iconUrl: detailModal.iconUrl,
        description: detailModal.description,
      });
      return;
    }

    const cancelBtn = target.closest<HTMLElement>('[data-cancel-install]');
    if (cancelBtn?.dataset.cancelInstall) {
      activeInstalls.get(cancelBtn.dataset.cancelInstall)?.abort.abort();
      return;
    }

    const verBtn = target.closest<HTMLElement>('[data-install-version]');
    if (verBtn?.dataset.installVersion) {
      const ver = detailModal.versions.find((v) => v.id === verBtn.dataset.installVersion);
      if (ver) {
        void startModInstall(
          {
            project_id: detailModal.projectId,
            slug: detailModal.slug,
            title: detailModal.title,
            icon_url: detailModal.iconUrl,
            description: detailModal.description,
            author: detailModal.author || null,
          },
          ver,
          detailModal.includeDeps,
        );
      }
    }
  });

  // Auto-retry offline Browse error when browser comes back online
  const onOnline = (): void => {
    if (!disposed && activeTab === 'browse' && browseError?.kind === 'offline') {
      void runBrowseSearch(false);
    }
  };
  window.addEventListener('online', onOnline);

  const unsubMods = subscribeModsChange(() => {
    if (!disposed) {
      void refreshInstalledMods();
    }
  });

  // Initial load
  syncHeaderAndTabs();
  renderInstalledPanel();
  void refreshInstalledMods();
  if (activeTab === 'browse') {
    void runBrowseSearch(false);
  }

  return {
    setLoader(nextLoader) {
      loader = nextLoader;
      syncHeaderAndTabs();
    },
    setThemeResolved(nextTheme) {
      themeResolved = nextTheme;
      themeBtn.innerHTML = renderThemeIconHtml();
    },
    setBusy(busy) {
      isLauncherBusy = busy;
      syncHeaderAndTabs();
      renderInstalledPanel();
      if (activeTab === 'browse') renderBrowsePanel();
      if (detailModal?.open) renderDetailModal();
    },
    openTab(tab) {
      if (tab) {
        switchTab(tab);
      } else {
        syncHeaderAndTabs();
        void refreshInstalledMods();
        if (activeTab === 'browse' && !browseLoadedOnce && !browseLoading) {
          void runBrowseSearch(false);
        }
      }
    },
    handleEscape() {
      if (detailModal?.open) {
        closeDetailModal();
        return true;
      }
      return false;
    },
    getState() {
      return {
        tab: activeTab,
        installedQuery,
        installedFilter,
        browseQuery,
        browseCategory,
        browseSort,
        browseSortTouched,
        browseClientOnly,
      };
    },
    dispose() {
      disposed = true;
      unsubMods();
      window.removeEventListener('online', onOnline);
      cardEl.removeEventListener('dragenter', onDragEnter);
      cardEl.removeEventListener('dragover', onDragOver);
      cardEl.removeEventListener('dragleave', onDragLeave);
      cardEl.removeEventListener('drop', onDrop);
      if (browseDebounceTimer !== null) {
        window.clearTimeout(browseDebounceTimer);
        browseDebounceTimer = null;
      }
      stopRateLimitTimer();
      for (const t of confirmDeleteTimers.values()) {
        window.clearTimeout(t);
      }
      confirmDeleteTimers.clear();
      browseAbort?.abort();
      detailAbort?.abort();
      for (const entry of activeInstalls.values()) {
        entry.abort.abort();
      }
      activeInstalls.clear();
    },
  };
}

// Re-export locale helper reference check to prevent unused import lint issues if any.
export function getModManagerLocale(): 'ja' | 'en' {
  return getLocale();
}
