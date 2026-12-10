import { L } from '../i18n';
import { getCachedFilesBatch, putCachedFile } from '../mojang/cache';
import {
  computeSha1Hex,
  isAbortError,
  type DownloadProgress,
  type SourceOrigin,
} from '../mojang/downloader';
import type { MountedModJar } from './store';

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

const MODRINTH_API_ORIGIN = 'https://api.modrinth.com';
const META_STORAGE_PREFIX = 'monalauncher.modrinthMeta.';
const META_TTL_MS = 24 * 60 * 60 * 1000;

interface ModrinthVersionFile {
  url?: string;
  filename?: string;
  primary?: boolean;
  size?: number;
  hashes?: {
    sha1?: string;
  };
}

interface ModrinthVersionEntry {
  version_number?: string;
  files?: ModrinthVersionFile[];
}

interface ResolvedModFileMeta {
  versionNumber: string;
  filename: string;
  url: string;
  sha1: string;
  size: number;
  cachedAt: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException(L('ダウンロードがキャンセルされました', 'Download aborted'), 'AbortError');
  }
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
    const versions = (await response.json()) as ModrinthVersionEntry[];
    if (!Array.isArray(versions) || versions.length === 0) {
      console.warn(
        L(
          `[MineWeb] Modrinth に Minecraft ${mcVersion} (Fabric) 対応の ${spec.name} がまだ公開されていないためスキップします。`,
          `[MineWeb] Skipping ${spec.name}: no Minecraft ${mcVersion} (Fabric) release found on Modrinth yet.`,
        ),
      );
      return null;
    }

    const picked = versions[0];
    const files = Array.isArray(picked.files) ? picked.files : [];
    const primary = files.find((f) => f.primary) ?? files[0];
    const sha1 = primary?.hashes?.sha1?.trim().toLowerCase() ?? '';
    if (!primary?.url || !primary.filename || !/^[0-9a-f]{40}$/.test(sha1)) {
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
      sha1,
      size: typeof primary.size === 'number' && primary.size > 0 ? primary.size : spec.approxBytes,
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
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}): Promise<MountedModJar[]> {
  const { mcVersion, signal, onProgress } = options;
  const specCount = OPTIMIZATION_MOD_SPECS.length;

  onProgress?.({
    stage: 'libraries',
    currentFile: L('Modrinth 軽量化 Mod 一覧を確認中...', 'Checking Modrinth optimization mods...'),
    completedFiles: 0,
    totalFiles: specCount,
    downloadedBytes: 0,
    totalBytes: OPTIMIZATION_PACK_ESTIMATE_BYTES,
    sourceOrigin: 'api.modrinth.com',
    message: L(
      `Modrinth から軽量化 Mod (${OPTIMIZATION_MOD_SPECS.map((m) => m.name).join(' / ')}) を確認中...`,
      `Checking optimization mods from Modrinth (${OPTIMIZATION_MOD_SPECS.map((m) => m.name).join(' / ')})...`,
    ),
  });

  const resolvedRaw = await Promise.all(
    OPTIMIZATION_MOD_SPECS.map(async (spec) => {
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
        name: spec.name,
        version: meta.versionNumber,
        bytes,
      };
    }),
  );

  return mods;
}
