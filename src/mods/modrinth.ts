import { L } from '../i18n';
import { getCachedFilesBatch, putCachedFile } from '../mojang/cache';
import {
  computeSha1Hex,
  isAbortError,
  TARGET_MC_VERSION,
  type DownloadProgress,
  type SourceOrigin,
} from '../mojang/downloader';
import {
  addModFile,
  listMods,
  setModEnabled,
  type MountedModJar,
  type StoredModDependency,
  type StoredModMeta,
} from './store';

export interface OptimizationModSpec {
  slug: string;
  name: string;
  description: string;
  descriptionEn: string;
  approxBytes: number;
}

export function getOptimizationModDescription(spec: OptimizationModSpec): string {
  return L(spec.description, spec.descriptionEn);
}

export const OPTIMIZATION_MOD_SPECS: readonly OptimizationModSpec[] = [
  {
    slug: 'lithium',
    name: 'Lithium',
    description: '物理・AI・チャンク処理の高速化',
    descriptionEn: 'Speeds up physics, mob AI, and chunk ticking',
    approxBytes: 930_000,
  },
  {
    slug: 'ferrite-core',
    name: 'FerriteCore',
    description: 'ブロック状態・モデルのメモリ消費削減',
    descriptionEn: 'Reduces memory usage of block states and models',
    approxBytes: 75_000,
  },
  {
    slug: 'badoptimizations',
    name: 'BadOptimizations',
    description: 'クライアント描画・ライトマップ等の最適化',
    descriptionEn: 'Optimizes client rendering, lightmaps, and HUD caching',
    approxBytes: 80_000,
  },
  {
    slug: 'scalablelux',
    name: 'ScalableLux',
    description: 'チャンク読込時のライティング計算を高速化',
    descriptionEn: 'Accelerates lighting calculations during chunk loading',
    approxBytes: 195_000,
  },
  {
    slug: 'immediatelyfast',
    name: 'ImmediatelyFast',
    description: 'エンティティ・看板・HUD描画をバッチ化',
    descriptionEn: 'Batches entity, sign, and HUD immediate-mode rendering',
    approxBytes: 100_000,
  },
] as const;

export const OPTIMIZATION_PACK_ESTIMATE_BYTES = 1_380_000;

export type ModrinthSortIndex = 'relevance' | 'downloads' | 'follows' | 'updated' | 'newest';

export interface ModrinthCategoryOption {
  slug: string;
  labelJa: string;
  labelEn: string;
}

export const MODRINTH_CATEGORIES: readonly ModrinthCategoryOption[] = [
  { slug: '', labelJa: 'すべて', labelEn: 'All' },
  { slug: 'optimization', labelJa: '軽量化', labelEn: 'Optimization' },
  { slug: 'utility', labelJa: 'ユーティリティ', labelEn: 'Utility' },
  { slug: 'library', labelJa: 'ライブラリ', labelEn: 'Library' },
  { slug: 'decoration', labelJa: '装飾', labelEn: 'Decoration' },
  { slug: 'worldgen', labelJa: 'ワールド生成', labelEn: 'Worldgen' },
  { slug: 'adventure', labelJa: '冒険', labelEn: 'Adventure' },
  { slug: 'equipment', labelJa: '装備', labelEn: 'Equipment' },
  { slug: 'technology', labelJa: '工業・技術', labelEn: 'Technology' },
  { slug: 'magic', labelJa: '魔法', labelEn: 'Magic' },
  { slug: 'storage', labelJa: 'ストレージ', labelEn: 'Storage' },
  { slug: 'mobs', labelJa: 'モブ', labelEn: 'Mobs' },
  { slug: 'food', labelJa: '食料', labelEn: 'Food' },
  { slug: 'game-mechanics', labelJa: 'ゲームシステム', labelEn: 'Game Mechanics' },
  { slug: 'social', labelJa: 'ソーシャル', labelEn: 'Social' },
] as const;

export type ModrinthErrorKind =
  | 'offline'
  | 'rate_limit'
  | 'server'
  | 'not_found'
  | 'client'
  | 'network';

export class ModrinthApiError extends Error {
  readonly kind: ModrinthErrorKind;
  readonly status: number;
  readonly retryAfterSec: number | null;

  constructor(
    kind: ModrinthErrorKind,
    message: string,
    status = 0,
    retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = 'ModrinthApiError';
    this.kind = kind;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export interface ModrinthVersionFile {
  url: string;
  filename: string;
  primary: boolean;
  size: number;
  hashes: {
    sha1?: string;
    sha512?: string;
  };
}

export interface ModrinthDependency {
  version_id: string | null;
  project_id: string | null;
  file_name: string | null;
  dependency_type: 'required' | 'optional' | 'incompatible' | 'embedded';
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  changelog: string | null;
  date_published: string;
  downloads: number;
  version_type: 'release' | 'beta' | 'alpha';
  game_versions: string[];
  loaders: string[];
  files: ModrinthVersionFile[];
  dependencies: ModrinthDependency[];
}

export interface ModrinthSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  author: string;
  categories: string[];
  display_categories: string[];
  versions: string[];
  downloads: number;
  follows: number;
  icon_url: string | null;
  date_created: string;
  date_modified: string;
  latest_version: string | null;
  license: string;
  client_side: 'required' | 'optional' | 'unsupported' | 'unknown' | string;
  server_side: 'required' | 'optional' | 'unsupported' | 'unknown' | string;
}

export interface ModrinthSearchResponse {
  hits: ModrinthSearchHit[];
  offset: number;
  limit: number;
  total_hits: number;
}

export interface ModrinthProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  categories: string[];
  additional_categories?: string[];
  downloads: number;
  followers: number;
  icon_url: string | null;
  client_side: string;
  server_side: string;
  license?: { id?: string; name?: string; url?: string | null } | string | null;
  source_url?: string | null;
  issues_url?: string | null;
  wiki_url?: string | null;
  discord_url?: string | null;
  published: string;
  updated: string;
}

export interface ResolvedPrimaryJarFile {
  url: string;
  filename: string;
  sha1: string;
  size: number;
}

export interface ModrinthInstallStep {
  projectId: string;
  slug: string;
  title: string;
  iconUrl: string | null;
  description: string | null;
  author: string | null;
  version: ModrinthVersion;
  file: ResolvedPrimaryJarFile;
  isDependency: boolean;
}

export interface ModrinthInstallPlan {
  steps: ModrinthInstallStep[];
  disabledExisting: StoredModMeta[];
  unresolvedDependencyIds: string[];
}

export interface ModrinthInstallProgress {
  phase: 'resolving' | 'downloading' | 'saving';
  currentModName: string;
  currentIndex: number;
  totalCount: number;
  loadedBytes: number;
  totalBytes: number;
}

export interface ModrinthInstallResult {
  installed: StoredModMeta[];
  enabledExisting: StoredModMeta[];
  unresolvedDependencyIds: string[];
}

const MODRINTH_API_ORIGIN = 'https://api.modrinth.com';
const META_STORAGE_PREFIX = 'monalauncher.modrinthMeta.';
const META_TTL_MS = 24 * 60 * 60 * 1000;
const SEARCH_CACHE_TTL_MS = 60 * 1000;
const PROJECT_CACHE_TTL_MS = 5 * 60 * 1000;
const VERSIONS_CACHE_TTL_MS = 3 * 60 * 1000;

interface ResolvedModFileMeta {
  versionNumber: string;
  filename: string;
  url: string;
  sha1: string;
  size: number;
  cachedAt: number;
}

interface CacheBox<T> {
  value: T;
  savedAt: number;
}

const searchCache = new Map<string, CacheBox<ModrinthSearchResponse>>();
const projectCache = new Map<string, CacheBox<ModrinthProject>>();
const versionsCache = new Map<string, CacheBox<ModrinthVersion[]>>();

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException(L('ダウンロードがキャンセルされました', 'Download aborted'), 'AbortError');
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      reject(new DOMException(L('通信がキャンセルされました', 'Request aborted'), 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number.parseInt(trimmed, 10);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(1, Math.ceil((parsedDate - Date.now()) / 1000));
  }
  return null;
}

function classifyHttpError(status: number, statusText: string, retryAfterHeader: string | null): ModrinthApiError {
  if (status === 429) {
    const retryAfterSec = parseRetryAfter(retryAfterHeader) ?? 30;
    return new ModrinthApiError(
      'rate_limit',
      L(
        `Modrinth API のリクエスト上限に達しました。約 ${retryAfterSec} 秒後に再試行してください。`,
        `Modrinth API rate limit reached. Try again in about ${retryAfterSec}s.`,
      ),
      status,
      retryAfterSec,
    );
  }
  if (status === 404) {
    return new ModrinthApiError(
      'not_found',
      L('指定された Mod は Modrinth に見つかりませんでした。', 'Mod was not found on Modrinth.'),
      status,
    );
  }
  if (status >= 500) {
    return new ModrinthApiError(
      'server',
      L(
        `Modrinth サーバーが一時的に応答できません (HTTP ${status})。しばらくしてから再試行してください。`,
        `Modrinth server is temporarily unavailable (HTTP ${status}). Please try again.`,
      ),
      status,
    );
  }
  return new ModrinthApiError(
    'client',
    L(
      `Modrinth API リクエストエラー (HTTP ${status} ${statusText})`,
      `Modrinth API request error (HTTP ${status} ${statusText})`,
    ),
    status,
  );
}

async function fetchModrinthJson<T>(
  url: string,
  options?: {
    method?: 'GET' | 'POST';
    body?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    retryTransient?: boolean;
  },
): Promise<T> {
  const method = options?.method ?? 'GET';
  const signal = options?.signal;
  const allowRetry = options?.retryTransient ?? method === 'GET';
  const maxAttempts = allowRetry ? 3 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    throwIfAborted(signal);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new ModrinthApiError(
        'offline',
        L(
          'オフラインのため Modrinth に接続できません。ネットワーク復帰後に再試行してください。',
          'You appear to be offline. Reconnect to the internet to browse Modrinth.',
        ),
      );
    }

    try {
      const res = await fetch(url, {
        method,
        headers: options?.headers,
        body: options?.body,
        signal,
      });

      if (res.ok) {
        return (await res.json()) as T;
      }

      const apiErr = classifyHttpError(res.status, res.statusText, res.headers.get('retry-after'));
      const canRetry = allowRetry && attempt < maxAttempts - 1 && apiErr.kind === 'server';
      if (canRetry) {
        const delayMs = Math.round((800 + Math.random() * 400) * Math.pow(2, attempt));
        await sleepWithAbort(delayMs, signal);
        continue;
      }
      throw apiErr;
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (err instanceof ModrinthApiError) throw err;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        throw new ModrinthApiError(
          'offline',
          L(
            'オフラインのため Modrinth に接続できません。ネットワーク復帰後に再試行してください。',
            'You appear to be offline. Reconnect to the internet to browse Modrinth.',
          ),
        );
      }

      if (allowRetry && attempt < maxAttempts - 1) {
        const delayMs = Math.round((800 + Math.random() * 400) * Math.pow(2, attempt));
        await sleepWithAbort(delayMs, signal);
        continue;
      }

      throw new ModrinthApiError(
        'network',
        L(
          `Modrinth への接続に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
          `Failed to connect to Modrinth: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  }

  throw new ModrinthApiError('network', L('Modrinth への接続に失敗しました。', 'Failed to reach Modrinth.'));
}

export function extractPrimaryVersionFile(version: ModrinthVersion): ResolvedPrimaryJarFile | null {
  const files = Array.isArray(version.files) ? version.files : [];
  const primary = files.find((f) => f.primary) ?? files[0];
  if (!primary?.url || !primary.filename) return null;
  const sha1 = primary.hashes?.sha1?.trim().toLowerCase() ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha1)) return null;
  return {
    url: primary.url,
    filename: primary.filename,
    sha1,
    size: typeof primary.size === 'number' && primary.size > 0 ? primary.size : 0,
  };
}

/**
 * Picks the best default Modrinth version for one-click install:
 * prefers the latest stable `release` with a valid primary JAR + SHA-1,
 * falling back to `beta`, then `alpha`.
 */
export function pickPreferredModrinthVersion(
  versions: ReadonlyArray<ModrinthVersion>,
): ModrinthVersion | null {
  const valid = versions.filter((v) => extractPrimaryVersionFile(v) !== null);
  if (valid.length === 0) return null;
  return (
    valid.find((v) => v.version_type === 'release') ??
    valid.find((v) => v.version_type === 'beta') ??
    valid[0]
  );
}

export async function searchModrinthMods(options: {
  query?: string;
  mcVersion?: string;
  category?: string;
  sort?: ModrinthSortIndex;
  clientCompatibleOnly?: boolean;
  offset?: number;
  limit?: number;
  signal?: AbortSignal;
}): Promise<ModrinthSearchResponse> {
  const query = (options.query ?? '').trim();
  const mcVersion = options.mcVersion ?? TARGET_MC_VERSION;
  const category = (options.category ?? '').trim();
  const sort: ModrinthSortIndex = options.sort ?? (query ? 'relevance' : 'downloads');
  const clientCompatibleOnly = options.clientCompatibleOnly !== false;
  const offset = Math.max(0, options.offset ?? 0);
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));

  const facets: string[][] = [
    ['project_type:mod'],
    ['categories:fabric'],
    [`versions:${mcVersion}`],
  ];
  if (category) {
    facets.push([`categories:${category}`]);
  }
  if (clientCompatibleOnly) {
    facets.push(['client_side:required', 'client_side:optional']);
  }

  const params = new URLSearchParams();
  if (query) params.set('query', query);
  params.set('index', sort);
  params.set('offset', String(offset));
  params.set('limit', String(limit));
  params.set('facets', JSON.stringify(facets));

  const url = `${MODRINTH_API_ORIGIN}/v2/search?${params.toString()}`;
  const cached = searchCache.get(url);
  if (cached && Date.now() - cached.savedAt < SEARCH_CACHE_TTL_MS) {
    return cached.value;
  }

  const data = await fetchModrinthJson<ModrinthSearchResponse>(url, {
    signal: options.signal,
  });
  const normalized: ModrinthSearchResponse = {
    hits: Array.isArray(data.hits) ? data.hits : [],
    offset: typeof data.offset === 'number' ? data.offset : offset,
    limit: typeof data.limit === 'number' ? data.limit : limit,
    total_hits: typeof data.total_hits === 'number' ? data.total_hits : 0,
  };
  searchCache.set(url, { value: normalized, savedAt: Date.now() });
  return normalized;
}

export async function getModrinthProject(
  idOrSlug: string,
  signal?: AbortSignal,
): Promise<ModrinthProject> {
  const key = idOrSlug.trim();
  const cached = projectCache.get(key);
  if (cached && Date.now() - cached.savedAt < PROJECT_CACHE_TTL_MS) {
    return cached.value;
  }
  const url = `${MODRINTH_API_ORIGIN}/v2/project/${encodeURIComponent(key)}`;
  const proj = await fetchModrinthJson<ModrinthProject>(url, { signal });
  const now = Date.now();
  projectCache.set(proj.id, { value: proj, savedAt: now });
  projectCache.set(proj.slug, { value: proj, savedAt: now });
  return proj;
}

export async function getModrinthProjectsBatch(
  ids: ReadonlyArray<string>,
  signal?: AbortSignal,
): Promise<Map<string, ModrinthProject>> {
  const result = new Map<string, ModrinthProject>();
  const missing: string[] = [];
  const now = Date.now();

  for (const rawId of ids) {
    const id = rawId.trim();
    if (!id || result.has(id)) continue;
    const cached = projectCache.get(id);
    if (cached && now - cached.savedAt < PROJECT_CACHE_TTL_MS) {
      result.set(id, cached.value);
    } else if (!missing.includes(id)) {
      missing.push(id);
    }
  }

  for (let i = 0; i < missing.length; i += 50) {
    throwIfAborted(signal);
    const chunk = missing.slice(i, i + 50);
    const url = `${MODRINTH_API_ORIGIN}/v2/projects?ids=${encodeURIComponent(JSON.stringify(chunk))}`;
    const fetched = await fetchModrinthJson<ModrinthProject[]>(url, { signal });
    const ts = Date.now();
    for (const proj of fetched) {
      projectCache.set(proj.id, { value: proj, savedAt: ts });
      projectCache.set(proj.slug, { value: proj, savedAt: ts });
      result.set(proj.id, proj);
      result.set(proj.slug, proj);
    }
  }

  return result;
}

export async function getModrinthProjectVersions(
  idOrSlug: string,
  mcVersion = TARGET_MC_VERSION,
  signal?: AbortSignal,
  options?: { bypassCache?: boolean },
): Promise<ModrinthVersion[]> {
  const cacheKey = `${idOrSlug.trim()}::${mcVersion}`;
  if (!options?.bypassCache) {
    const cached = versionsCache.get(cacheKey);
    if (cached && Date.now() - cached.savedAt < VERSIONS_CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const url =
    `${MODRINTH_API_ORIGIN}/v2/project/${encodeURIComponent(idOrSlug.trim())}/version` +
    `?loaders=${encodeURIComponent('["fabric"]')}` +
    `&game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}`;
  const versions = await fetchModrinthJson<ModrinthVersion[]>(url, { signal });
  const list = Array.isArray(versions) ? versions : [];
  versionsCache.set(cacheKey, { value: list, savedAt: Date.now() });
  return list;
}

export async function getModrinthVersion(
  versionId: string,
  signal?: AbortSignal,
): Promise<ModrinthVersion> {
  const url = `${MODRINTH_API_ORIGIN}/v2/version/${encodeURIComponent(versionId.trim())}`;
  return fetchModrinthJson<ModrinthVersion>(url, { signal });
}

/**
 * Checks all installed mods for newer Fabric releases on Modrinth in a single batch call.
 * Returns a map from stored mod `id` (SHA-1) to its newer `ModrinthVersion`.
 */
export async function checkModrinthUpdates(
  installedMods: ReadonlyArray<StoredModMeta>,
  mcVersion = TARGET_MC_VERSION,
  signal?: AbortSignal,
): Promise<Map<string, ModrinthVersion>> {
  const updates = new Map<string, ModrinthVersion>();
  const sha1Candidates = installedMods.filter((m) => /^[0-9a-f]{40}$/i.test(m.id));
  if (sha1Candidates.length === 0) return updates;

  const url = `${MODRINTH_API_ORIGIN}/v2/version_files/update`;
  const payload = JSON.stringify({
    hashes: sha1Candidates.map((m) => m.id.toLowerCase()),
    algorithm: 'sha1',
    loaders: ['fabric'],
    game_versions: [mcVersion],
  });

  const resp = await fetchModrinthJson<Record<string, ModrinthVersion>>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    signal,
    retryTransient: true,
  });

  for (const mod of sha1Candidates) {
    const latest = resp?.[mod.id.toLowerCase()];
    if (!latest) continue;
    const latestFile = extractPrimaryVersionFile(latest);
    if (!latestFile) continue;
    if (latestFile.sha1 !== mod.id.toLowerCase() && latest.id !== mod.modrinthVersionId) {
      updates.set(mod.id, latest);
    }
  }

  return updates;
}

async function fetchJarBytesWithProgress(
  url: string,
  expectedSize: number,
  signal: AbortSignal | undefined,
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<Uint8Array> {
  throwIfAborted(signal);
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw classifyHttpError(res.status, res.statusText, res.headers.get('retry-after'));
  }

  const headerLen = res.headers.get('content-length');
  const parsedHeaderLen = headerLen ? Number.parseInt(headerLen, 10) : 0;
  const totalBytes = parsedHeaderLen > 0 ? parsedHeaderLen : expectedSize;

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onProgress?.(buf.byteLength, Math.max(totalBytes, buf.byteLength));
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    throwIfAborted(signal);
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, Math.max(totalBytes, loaded));
    }
  }

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function mapDependencies(deps: ReadonlyArray<ModrinthDependency> | undefined): StoredModDependency[] {
  if (!Array.isArray(deps)) return [];
  return deps
    .filter((d) => Boolean(d.project_id || d.version_id))
    .map((d) => ({
      projectId: d.project_id ?? null,
      versionId: d.version_id ?? null,
      dependencyType: d.dependency_type,
    }));
}

export async function resolveModrinthInstallPlan(options: {
  project: {
    project_id: string;
    slug: string;
    title: string;
    icon_url?: string | null;
    description?: string | null;
    author?: string | null;
  };
  version?: ModrinthVersion | null;
  mcVersion?: string;
  installedMods?: ReadonlyArray<StoredModMeta>;
  includeRequiredDeps?: boolean;
  signal?: AbortSignal;
}): Promise<ModrinthInstallPlan> {
  const mcVersion = options.mcVersion ?? TARGET_MC_VERSION;
  const includeRequiredDeps = options.includeRequiredDeps !== false;
  const signal = options.signal;
  const installedMods = options.installedMods ?? (await listMods());

  const installedByProjectId = new Map<string, StoredModMeta>();
  for (const mod of installedMods) {
    if (mod.modrinthProjectId) {
      installedByProjectId.set(mod.modrinthProjectId, mod);
    }
  }

  let rootVersion = options.version ?? null;
  if (!rootVersion) {
    const versions = await getModrinthProjectVersions(options.project.project_id, mcVersion, signal);
    rootVersion = pickPreferredModrinthVersion(versions);
  }
  if (!rootVersion) {
    throw new Error(
      L(
        `${options.project.title} の Minecraft ${mcVersion} (Fabric) 対応バージョンが見つかりませんでした。`,
        `No compatible Minecraft ${mcVersion} (Fabric) release found for ${options.project.title}.`,
      ),
    );
  }
  const rootFile = extractPrimaryVersionFile(rootVersion);
  if (!rootFile) {
    throw new Error(
      L(
        `${options.project.title} のバージョンに有効な JAR ファイルがありません。`,
        `No valid JAR file found in ${options.project.title} release metadata.`,
      ),
    );
  }

  const steps: ModrinthInstallStep[] = [];
  const disabledExisting: StoredModMeta[] = [];
  const unresolvedDependencyIds: string[] = [];
  const visitedProjects = new Set<string>([options.project.project_id]);

  const resolveDepsRecursive = async (
    deps: ReadonlyArray<ModrinthDependency>,
    depth: number,
  ): Promise<void> => {
    if (!includeRequiredDeps || depth > 4) return;

    const requiredDeps = deps.filter((d) => d.dependency_type === 'required' && (d.project_id || d.version_id));
    if (requiredDeps.length === 0) return;

    const projectIdsToFetch = requiredDeps
      .map((d) => d.project_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && !visitedProjects.has(id));
    const projectMap =
      projectIdsToFetch.length > 0
        ? await getModrinthProjectsBatch(projectIdsToFetch, signal).catch(() => new Map<string, ModrinthProject>())
        : new Map<string, ModrinthProject>();

    for (const dep of requiredDeps) {
      throwIfAborted(signal);
      let depProjectId = dep.project_id;
      let depVersion: ModrinthVersion | null = null;

      if (dep.version_id) {
        try {
          const pinned = await getModrinthVersion(dep.version_id, signal);
          if (!depProjectId) depProjectId = pinned.project_id;
          if (
            pinned.loaders.includes('fabric') &&
            pinned.game_versions.includes(mcVersion) &&
            extractPrimaryVersionFile(pinned)
          ) {
            depVersion = pinned;
          }
        } catch (err) {
          if (isAbortError(err)) throw err;
        }
      }

      if (!depProjectId || visitedProjects.has(depProjectId)) continue;
      visitedProjects.add(depProjectId);

      const already = installedByProjectId.get(depProjectId);
      if (already) {
        if (!already.enabled && !disabledExisting.some((m) => m.id === already.id)) {
          disabledExisting.push(already);
        }
        continue;
      }

      if (!depVersion) {
        try {
          const versions = await getModrinthProjectVersions(depProjectId, mcVersion, signal);
          depVersion = pickPreferredModrinthVersion(versions);
        } catch (err) {
          if (isAbortError(err)) throw err;
          depVersion = null;
        }
      }

      const depFile = depVersion ? extractPrimaryVersionFile(depVersion) : null;
      if (!depVersion || !depFile) {
        unresolvedDependencyIds.push(depProjectId);
        continue;
      }

      // Resolve transitive dependencies first so install order is bottom-up.
      if (Array.isArray(depVersion.dependencies) && depVersion.dependencies.length > 0) {
        await resolveDepsRecursive(depVersion.dependencies, depth + 1);
      }

      let proj = projectMap.get(depProjectId);
      if (!proj) {
        proj = await getModrinthProject(depProjectId, signal).catch(() => undefined);
      }

      steps.push({
        projectId: depProjectId,
        slug: proj?.slug ?? depProjectId,
        title: proj?.title ?? depProjectId,
        iconUrl: proj?.icon_url ?? null,
        description: proj?.description ?? null,
        author: null,
        version: depVersion,
        file: depFile,
        isDependency: true,
      });
    }
  };

  await resolveDepsRecursive(rootVersion.dependencies ?? [], 1);

  steps.push({
    projectId: options.project.project_id,
    slug: options.project.slug,
    title: options.project.title,
    iconUrl: options.project.icon_url ?? null,
    description: options.project.description ?? null,
    author: options.project.author ?? null,
    version: rootVersion,
    file: rootFile,
    isDependency: false,
  });

  return {
    steps,
    disabledExisting,
    unresolvedDependencyIds,
  };
}

export async function installModrinthMod(options: {
  project: {
    project_id: string;
    slug: string;
    title: string;
    icon_url?: string | null;
    description?: string | null;
    author?: string | null;
  };
  version?: ModrinthVersion | null;
  mcVersion?: string;
  includeRequiredDeps?: boolean;
  enableDisabledDeps?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: ModrinthInstallProgress) => void;
}): Promise<ModrinthInstallResult> {
  const { signal, onProgress } = options;

  onProgress?.({
    phase: 'resolving',
    currentModName: options.project.title,
    currentIndex: 0,
    totalCount: 1,
    loadedBytes: 0,
    totalBytes: 0,
  });

  const plan = await resolveModrinthInstallPlan({
    project: options.project,
    version: options.version,
    mcVersion: options.mcVersion,
    includeRequiredDeps: options.includeRequiredDeps,
    signal,
  });

  const installed: StoredModMeta[] = [];
  const enabledExisting: StoredModMeta[] = [];
  const totalCount = plan.steps.length;

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    throwIfAborted(signal);

    onProgress?.({
      phase: 'downloading',
      currentModName: step.title,
      currentIndex: i + 1,
      totalCount,
      loadedBytes: 0,
      totalBytes: step.file.size,
    });

    const bytes = await fetchJarBytesWithProgress(
      step.file.url,
      step.file.size,
      signal,
      (loadedBytes, totalBytes) => {
        onProgress?.({
          phase: 'downloading',
          currentModName: step.title,
          currentIndex: i + 1,
          totalCount,
          loadedBytes,
          totalBytes,
        });
      },
    );

    const actualSha1 = await computeSha1Hex(bytes);
    if (actualSha1 !== step.file.sha1) {
      throw new Error(
        L(
          `SHA-1 検証エラー (${step.title}): ファイルが破損している可能性があります。`,
          `SHA-1 checksum mismatch for ${step.title}: downloaded file may be corrupted.`,
        ),
      );
    }

    onProgress?.({
      phase: 'saving',
      currentModName: step.title,
      currentIndex: i + 1,
      totalCount,
      loadedBytes: bytes.byteLength,
      totalBytes: bytes.byteLength,
    });

    const saved = await addModFile(step.file.filename, bytes, {
      source: 'modrinth',
      name: step.title,
      version: step.version.version_number,
      description: step.description,
      authors: step.author ? [step.author] : undefined,
      iconUrl: step.iconUrl,
      modrinthProjectId: step.projectId,
      modrinthSlug: step.slug,
      modrinthVersionId: step.version.id,
      modrinthVersionNumber: step.version.version_number,
      mcVersions: step.version.game_versions,
      dependencies: mapDependencies(step.version.dependencies),
      enabled: true,
      replaceModrinthProjectId: step.projectId,
    });
    installed.push(saved);
  }

  if (options.enableDisabledDeps !== false) {
    for (const depMod of plan.disabledExisting) {
      throwIfAborted(signal);
      await setModEnabled(depMod.id, true);
      enabledExisting.push({ ...depMod, enabled: true });
    }
  }

  return {
    installed,
    enabledExisting,
    unresolvedDependencyIds: plan.unresolvedDependencyIds,
  };
}

function readStoredMeta(mcVersion: string, slug: string): ResolvedModFileMeta | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${META_STORAGE_PREFIX}${mcVersion}.${slug}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ResolvedModFileMeta>;
    if (
      typeof parsed.filename === 'string' &&
      typeof parsed.url === 'string' &&
      typeof parsed.sha1 === 'string' &&
      /^[0-9a-f]{40}$/i.test(parsed.sha1) &&
      typeof parsed.cachedAt === 'number'
    ) {
      return parsed as ResolvedModFileMeta;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

function writeStoredMeta(mcVersion: string, slug: string, meta: ResolvedModFileMeta): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        `${META_STORAGE_PREFIX}${mcVersion}.${slug}`,
        JSON.stringify(meta),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

async function fetchDirectResponse(
  directUrl: string,
  signal?: AbortSignal,
): Promise<{ response: Response; sourceOrigin: SourceOrigin }> {
  throwIfAborted(signal);
  const res = await fetch(directUrl, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText}) while fetching ${directUrl}`);
  }
  return { response: res, sourceOrigin: new URL(directUrl).host };
}

async function resolveModrinthVersionMeta(
  spec: OptimizationModSpec,
  mcVersion: string,
  signal?: AbortSignal,
): Promise<ResolvedModFileMeta | null> {
  const stored = readStoredMeta(mcVersion, spec.slug);
  if (stored && Date.now() - stored.cachedAt < META_TTL_MS) {
    return stored;
  }

  const directUrl =
    `${MODRINTH_API_ORIGIN}/v2/project/${encodeURIComponent(spec.slug)}/version` +
    `?loaders=${encodeURIComponent('["fabric"]')}` +
    `&game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}`;

  try {
    const { response } = await fetchDirectResponse(directUrl, signal);
    const versions = (await response.json()) as ModrinthVersion[];
    if (!Array.isArray(versions) || versions.length === 0) {
      console.warn(
        L(
          `[MineWeb] Modrinth に Minecraft ${mcVersion} (Fabric) 対応の ${spec.name} がまだ公開されていないためスキップします。`,
          `[MineWeb] Skipping ${spec.name}: no Minecraft ${mcVersion} (Fabric) release found on Modrinth yet.`,
        ),
      );
      return null;
    }

    const picked = pickPreferredModrinthVersion(versions) ?? versions[0];
    const primary = extractPrimaryVersionFile(picked);
    if (!primary) {
      throw new Error(
        L(
          `Modrinth の ${spec.name} メタデータに有効な JAR / SHA-1 がありません。`,
          `Modrinth metadata for ${spec.name} does not contain a valid JAR / SHA-1.`,
        ),
      );
    }

    const meta: ResolvedModFileMeta = {
      versionNumber: picked.version_number ?? 'latest',
      filename: primary.filename,
      url: primary.url,
      sha1: primary.sha1,
      size: primary.size > 0 ? primary.size : spec.approxBytes,
      cachedAt: Date.now(),
    };
    writeStoredMeta(mcVersion, spec.slug, meta);
    return meta;
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (stored) {
      return stored;
    }
    throw new Error(
      L(
        `Modrinth から ${spec.name} を取得できませんでした: ${err instanceof Error ? err.message : String(err)}`,
        `Failed to fetch ${spec.name} from Modrinth: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }
}

export async function downloadOptimizationMods(options: {
  mcVersion: string;
  skipSlugs?: ReadonlySet<string>;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}): Promise<MountedModJar[]> {
  const { mcVersion, skipSlugs, signal, onProgress } = options;
  const activeSpecs = OPTIMIZATION_MOD_SPECS.filter(
    (spec) => !skipSlugs?.has(spec.slug.toLowerCase()),
  );
  if (activeSpecs.length === 0) {
    return [];
  }

  const specCount = activeSpecs.length;
  const approxTotal = activeSpecs.reduce((sum, s) => sum + s.approxBytes, 0);

  onProgress?.({
    stage: 'libraries',
    currentFile: L('Modrinth 軽量化 Mod 一覧を確認中...', 'Checking Modrinth optimization mods...'),
    completedFiles: 0,
    totalFiles: specCount,
    downloadedBytes: 0,
    totalBytes: approxTotal,
    sourceOrigin: 'api.modrinth.com',
    message: L(
      `Modrinth から軽量化 Mod (${activeSpecs.map((m) => m.name).join(' / ')}) を確認中...`,
      `Checking optimization mods from Modrinth (${activeSpecs.map((m) => m.name).join(' / ')})...`,
    ),
  });

  const resolvedRaw = await Promise.all(
    activeSpecs.map(async (spec) => {
      throwIfAborted(signal);
      const meta = await resolveModrinthVersionMeta(spec, mcVersion, signal);
      return meta ? { spec, meta } : null;
    }),
  );
  const resolvedList = resolvedRaw.filter(
    (item): item is { spec: OptimizationModSpec; meta: ResolvedModFileMeta } => item !== null,
  );

  const totalCount = resolvedList.length;
  const totalBytesEstimate = resolvedList.reduce((sum, item) => sum + item.meta.size, 0);
  const cachedMap =
    resolvedList.length > 0
      ? await getCachedFilesBatch(resolvedList.map((item) => item.meta.sha1))
      : new Map();
  let completedFiles = 0;
  let downloadedBytes = 0;

  const mods: MountedModJar[] = await Promise.all(
    resolvedList.map(async ({ spec, meta }) => {
      throwIfAborted(signal);
      let bytes: Uint8Array | null = null;
      let sourceOrigin: SourceOrigin = 'cdn.modrinth.com';

      const cached = cachedMap.get(meta.sha1);
      if (cached && (!meta.size || cached.bytes.byteLength === meta.size)) {
        bytes = new Uint8Array(cached.bytes);
        sourceOrigin = 'cache';
      }

      if (!bytes) {
        const { response, sourceOrigin: netOrigin } = await fetchDirectResponse(meta.url, signal);
        bytes = new Uint8Array(await response.arrayBuffer());
        const actualSha1 = await computeSha1Hex(bytes);
        if (actualSha1 !== meta.sha1) {
          throw new Error(
            L(
              `SHA-1 検証エラー (${spec.name}): expected ${meta.sha1}, got ${actualSha1}`,
              `SHA-1 verification error (${spec.name}): expected ${meta.sha1}, got ${actualSha1}`,
            ),
          );
        }
        await putCachedFile(meta.sha1, `modrinth/${spec.slug}/${meta.filename}`, bytes);
        sourceOrigin = netOrigin;
      }

      const safeFileName =
        meta.filename.replace(/[^a-zA-Z0-9._-]/g, '_') || `${spec.slug}.jar`;

      completedFiles++;
      downloadedBytes += bytes.byteLength;
      onProgress?.({
        stage: 'libraries',
        currentFile: safeFileName,
        completedFiles,
        totalFiles: totalCount,
        downloadedBytes,
        totalBytes: Math.max(totalBytesEstimate, downloadedBytes),
        sourceOrigin,
        message: L(
          `Modrinth 軽量化 Mod を取得中: ${spec.name} (${completedFiles}/${totalCount})...`,
          `Downloading optimization mod from Modrinth: ${spec.name} (${completedFiles}/${totalCount})...`,
        ),
      });

      return {
        id: meta.sha1,
        fileName: safeFileName,
        modId: spec.slug,
        modrinthSlug: spec.slug,
        name: spec.name,
        version: meta.versionNumber,
        bytes,
      };
    }),
  );

  return mods;
}
