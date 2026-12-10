import { L } from '../i18n';
import { isEulaAccepted } from '../ui/eula';
import {
  getCachedFile,
  getCachedFilesBatch,
  getCachedMetaMap,
  putCachedFile,
  type CachedFileRecord,
} from './cache';

export const MOJANG_VERSION_MANIFEST_URL =
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
export const TARGET_MC_VERSION = '26.4';

export type DownloadStage =
  | 'manifest'
  | 'version'
  | 'client'
  | 'libraries'
  | 'asset-index'
  | 'assets'
  | 'complete';

export type SourceOrigin =
  | 'cache'
  | 'piston-meta.mojang.com'
  | 'piston-data.mojang.com'
  | 'libraries.minecraft.net'
  | 'resources.download.minecraft.net'
  | string;

export interface DownloadProgress {
  stage: DownloadStage;
  currentFile: string;
  completedFiles: number;
  totalFiles: number;
  downloadedBytes: number;
  totalBytes: number;
  sourceOrigin: SourceOrigin;
  message?: string;
}

export interface DownloadedJar {
  name: string;
  vfsName: string;
  sha1: string;
  size: number;
  bytes: Uint8Array;
  sourceOrigin: SourceOrigin;
}

export interface DownloadedAsset {
  logicalPath: string;
  logicalPaths: string[];
  hash: string;
  size: number;
  bytes: Uint8Array | null;
  lazyInCache?: boolean;
  sourceOrigin: SourceOrigin;
}

export interface MinecraftDownloadBundle {
  versionId: string;
  versionType: string;
  mainClass: string;
  assetIndexId: string;
  assetIndexBytes: Uint8Array;
  clientJar: DownloadedJar;
  libraries: DownloadedJar[];
  assets: DownloadedAsset[];
  totalObjectCountInIndex: number;
}

export interface DownloadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}

interface VersionManifestV2 {
  versions: Array<{
    id: string;
    type: string;
    url: string;
    sha1?: string;
  }>;
}

export interface MojangLibraryRule {
  action: 'allow' | 'disallow';
  os?: {
    name?: string;
    arch?: string;
    version?: string;
  };
  features?: Record<string, boolean>;
}

export interface MojangLibraryEntry {
  name: string;
  rules?: MojangLibraryRule[];
  downloads?: {
    artifact?: {
      path?: string;
      sha1: string;
      size: number;
      url: string;
    };
    classifiers?: Record<string, unknown>;
  };
  natives?: Record<string, string>;
}

interface VersionJson263 {
  id: string;
  type?: string;
  mainClass?: string;
  assetIndex?: {
    id: string;
    sha1: string;
    size: number;
    totalSize?: number;
    url: string;
  };
  downloads?: {
    client?: {
      sha1: string;
      size: number;
      url: string;
    };
  };
  libraries?: MojangLibraryEntry[];
}

interface AssetIndexJson {
  objects: Record<
    string,
    {
      hash: string;
      size: number;
    }
  >;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException(L('ダウンロードがキャンセルされました', 'Download aborted'), 'AbortError');
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function toConcreteArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) {
    return data;
  }
  if (
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength &&
    data.buffer instanceof ArrayBuffer
  ) {
    return data.buffer;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy.buffer;
}

export async function computeSha1Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = toConcreteArrayBuffer(data);
  const digest = await crypto.subtle.digest('SHA-1', buf);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function shouldIncludeLibrary(lib: MojangLibraryEntry): boolean {
  if (!lib.downloads?.artifact?.url || !lib.downloads.artifact.sha1) {
    return false;
  }
  const name = lib.name ?? '';
  if (name.includes(':natives-') || name.includes('java-objc-bridge')) {
    return false;
  }
  // Minecraft 26.4 splits OSHI 7.7 into oshi-common (includes pure-Java native-free Linux provider)
  // and oshi-core-ffm (Java 25 Foreign Function & Memory native bindings unavailable in CheerpJ).
  if (name.includes('oshi-core-ffm')) {
    return false;
  }
  // Skip platform-specific Netty or native classifier artifacts (e.g. :linux-x86_64, :osx-aarch_64)
  if (/:(?:linux|osx|macos|windows)(?:-|$)/i.test(name)) {
    return false;
  }

  if (lib.rules && lib.rules.length > 0) {
    let allowed = false;
    for (const rule of lib.rules) {
      if (rule.features) continue;
      const matchesLinux = !rule.os || !rule.os.name || rule.os.name === 'linux';
      if (matchesLinux) {
        allowed = rule.action === 'allow';
      }
    }
    if (!allowed) return false;
  }

  return true;
}

function originFromUrl(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function fetchBytesWithProgress(
  url: string,
  signal: AbortSignal | undefined,
  onChunk?: (deltaBytes: number, loadedBytes: number, contentLength: number) => void,
): Promise<Uint8Array> {
  throwIfAborted(signal);
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText}) while fetching ${url}`);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) || 0 : 0;

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    onChunk?.(buf.byteLength, buf.byteLength, contentLength || buf.byteLength);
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
      onChunk?.(value.byteLength, loaded, contentLength);
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function downloadVerifiedWithCache(params: {
  cacheKey: string;
  expectedSha1: string;
  expectedSize?: number;
  directUrl: string;
  preloadedCache?: Map<string, CachedFileRecord>;
  signal?: AbortSignal;
  onChunk?: (deltaBytes: number, loadedBytes: number, contentLength: number) => void;
}): Promise<{ bytes: Uint8Array; sourceOrigin: SourceOrigin }> {
  const {
    cacheKey,
    expectedSha1,
    expectedSize,
    directUrl,
    preloadedCache,
    signal,
    onChunk,
  } = params;

  throwIfAborted(signal);
  const normalizedSha1 = expectedSha1.trim().toLowerCase();
  const sourceOrigin: SourceOrigin = originFromUrl(directUrl);

  let cached: CachedFileRecord | null = null;
  if (preloadedCache) {
    const entry = preloadedCache.get(normalizedSha1);
    if (entry) {
      cached = entry;
      preloadedCache.delete(normalizedSha1);
    }
  } else {
    cached = await getCachedFile(normalizedSha1);
  }
  if (cached && (!expectedSize || cached.bytes.byteLength === expectedSize)) {
    const bytes = new Uint8Array(cached.bytes);
    onChunk?.(bytes.byteLength, bytes.byteLength, bytes.byteLength);
    return { bytes, sourceOrigin: 'cache' };
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfAborted(signal);
    let streamedInAttempt = 0;
    try {
      const bytes = await fetchBytesWithProgress(
        directUrl,
        signal,
        onChunk
          ? (delta, loaded, total) => {
              streamedInAttempt += delta;
              onChunk(delta, loaded, total);
            }
          : undefined,
      );

      const actualSha1 = await computeSha1Hex(bytes);
      if (actualSha1 !== normalizedSha1) {
        throw new Error(
          `SHA-1 mismatch for ${cacheKey}: expected ${normalizedSha1}, got ${actualSha1}`,
        );
      }

      await putCachedFile(normalizedSha1, cacheKey, bytes);
      return { bytes, sourceOrigin };
    } catch (err) {
      if (isAbortError(err)) throw err;
      lastErr = err;
      // Rewind streamed byte counter if retrying after partial failure
      if (onChunk && streamedInAttempt > 0) {
        onChunk(-streamedInAttempt, 0, expectedSize ?? 0);
      }
      if (attempt < 2) {
        await new Promise<void>((resolve) => {
          const timer = globalThis.setTimeout(resolve, 350 * (attempt + 1));
          signal?.addEventListener(
            'abort',
            () => {
              globalThis.clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
      }
    }
  }

  if (
    lastErr instanceof TypeError &&
    (sourceOrigin === 'libraries.minecraft.net' || sourceOrigin === 'resources.download.minecraft.net')
  ) {
    throw new Error(
      L(
        `公式サーバー (${sourceOrigin}) への直接接続に失敗しました。MonaLauncher Web Helper 拡張機能がインストール・有効化されているか確認してください。`,
        `Failed to connect directly to official server (${sourceOrigin}). Please verify that the MonaLauncher Web Helper extension is installed and enabled.`,
      ),
    );
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function fetchAndCacheResourceObject(
  sha1: string,
  expectedSize?: number,
): Promise<Uint8Array> {
  const normalizedSha1 = sha1.trim().toLowerCase();
  const hh = normalizedSha1.slice(0, 2);
  const res = await downloadVerifiedWithCache({
    cacheKey: `assets/objects/${hh}/${normalizedSha1}`,
    expectedSha1: normalizedSha1,
    expectedSize,
    directUrl: `https://resources.download.minecraft.net/${hh}/${normalizedSha1}`,
  });
  return res.bytes;
}

async function runConcurrentPool<T>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      throwIfAborted(signal);
      const current = nextIndex++;
      if (current >= items.length) return;
      await worker(items[current], current);
    }
  });

  await Promise.all(runners);
}

export async function downloadMinecraft263(
  options: DownloadOptions = {},
): Promise<MinecraftDownloadBundle> {
  if (!isEulaAccepted()) {
    throw new Error(
      L(
        'Minecraft EULA への同意が必要です。EULA に同意してからダウンロードを実行してください。',
        'You must agree to the Minecraft EULA before downloading.',
      ),
    );
  }

  const { signal, onProgress } = options;
  const utf8 = new TextDecoder('utf-8');

  const emit = (progress: DownloadProgress): void => {
    onProgress?.(progress);
  };

  // Stage 1: Version Manifest V2 (direct from piston-meta.mojang.com)
  throwIfAborted(signal);
  emit({
    stage: 'manifest',
    currentFile: 'version_manifest_v2.json',
    completedFiles: 0,
    totalFiles: 1,
    downloadedBytes: 0,
    totalBytes: 0,
    sourceOrigin: 'piston-meta.mojang.com',
    message: L(
      'Mojang 公式バージョンマニフェストを取得中...',
      'Fetching official Mojang version manifest...',
    ),
  });

  const manifestBytes = await fetchBytesWithProgress(MOJANG_VERSION_MANIFEST_URL, signal);
  const manifest = JSON.parse(utf8.decode(manifestBytes)) as VersionManifestV2;
  const versionEntry = manifest.versions.find((v) => v.id === TARGET_MC_VERSION);
  if (!versionEntry?.url) {
    throw new Error(
      L(
        `公式マニフェストから Minecraft ${TARGET_MC_VERSION} が見つかりませんでした。`,
        `Minecraft ${TARGET_MC_VERSION} was not found in the official manifest.`,
      ),
    );
  }

  // Stage 2: 26.4.json (direct from piston-meta.mojang.com + optional SHA-1 & cache)
  throwIfAborted(signal);
  emit({
    stage: 'version',
    currentFile: `${TARGET_MC_VERSION}.json`,
    completedFiles: 0,
    totalFiles: 1,
    downloadedBytes: 0,
    totalBytes: 0,
    sourceOrigin: 'piston-meta.mojang.com',
    message: L(`${TARGET_MC_VERSION}.json を取得中...`, `Fetching ${TARGET_MC_VERSION}.json...`),
  });

  let versionBytes: Uint8Array;
  let versionOrigin: SourceOrigin = 'piston-meta.mojang.com';
  if (versionEntry.sha1) {
    const res = await downloadVerifiedWithCache({
      cacheKey: `versions/${TARGET_MC_VERSION}.json`,
      expectedSha1: versionEntry.sha1,
      directUrl: versionEntry.url,
      signal,
    });
    versionBytes = res.bytes;
    versionOrigin = res.sourceOrigin;
  } else {
    versionBytes = await fetchBytesWithProgress(versionEntry.url, signal);
  }

  const versionJson = JSON.parse(utf8.decode(versionBytes)) as VersionJson263;
  emit({
    stage: 'version',
    currentFile: `${TARGET_MC_VERSION}.json`,
    completedFiles: 1,
    totalFiles: 1,
    downloadedBytes: versionBytes.byteLength,
    totalBytes: versionBytes.byteLength,
    sourceOrigin: versionOrigin,
  });

  const clientInfo = versionJson.downloads?.client;
  const assetIndexInfo = versionJson.assetIndex;
  if (!clientInfo?.url || !clientInfo.sha1) {
    throw new Error(
      L(
        `${TARGET_MC_VERSION}.json に downloads.client 情報がありません。`,
        `${TARGET_MC_VERSION}.json is missing downloads.client info.`,
      ),
    );
  }
  if (!assetIndexInfo?.url || !assetIndexInfo.sha1 || !assetIndexInfo.id) {
    throw new Error(
      L(
        `${TARGET_MC_VERSION}.json に assetIndex 情報がありません。`,
        `${TARGET_MC_VERSION}.json is missing assetIndex info.`,
      ),
    );
  }

  // Stage 3: client.jar (direct from piston-data.mojang.com with streaming + SHA-1 + IDB)
  throwIfAborted(signal);
  let clientLoaded = 0;
  let lastClientReportAt = 0;
  emit({
    stage: 'client',
    currentFile: 'client.jar',
    completedFiles: 0,
    totalFiles: 1,
    downloadedBytes: 0,
    totalBytes: clientInfo.size,
    sourceOrigin: 'piston-data.mojang.com',
    message: L(
      'client.jar をダウンロード & SHA-1 検証中...',
      'Downloading & verifying SHA-1 for client.jar...',
    ),
  });

  const clientResult = await downloadVerifiedWithCache({
    cacheKey: `versions/${TARGET_MC_VERSION}/client.jar`,
    expectedSha1: clientInfo.sha1,
    expectedSize: clientInfo.size,
    directUrl: clientInfo.url,
    signal,
    onChunk: (delta) => {
      clientLoaded = Math.max(0, clientLoaded + delta);
      const now = performance.now();
      if (now - lastClientReportAt >= 60 || clientLoaded >= clientInfo.size) {
        lastClientReportAt = now;
        emit({
          stage: 'client',
          currentFile: 'client.jar',
          completedFiles: clientLoaded >= clientInfo.size ? 1 : 0,
          totalFiles: 1,
          downloadedBytes: clientLoaded,
          totalBytes: clientInfo.size,
          sourceOrigin: 'piston-data.mojang.com',
        });
      }
    },
  });

  const clientJar: DownloadedJar = {
    name: `${TARGET_MC_VERSION}:client`,
    vfsName: 'client.jar',
    sha1: clientInfo.sha1.toLowerCase(),
    size: clientResult.bytes.byteLength,
    bytes: clientResult.bytes,
    sourceOrigin: clientResult.sourceOrigin,
  };

  emit({
    stage: 'client',
    currentFile: 'client.jar',
    completedFiles: 1,
    totalFiles: 1,
    downloadedBytes: clientJar.size,
    totalBytes: clientInfo.size,
    sourceOrigin: clientJar.sourceOrigin,
  });

  // Stage 4: Pure-Java Libraries + fallback LWJGL jars
  const filteredLibs = (versionJson.libraries ?? []).filter(shouldIncludeLibrary);
  const totalLibBytes = filteredLibs.reduce((sum, l) => sum + (l.downloads?.artifact?.size ?? 0), 0);
  const downloadedLibs = new Array<DownloadedJar>(filteredLibs.length);
  let completedLibs = 0;
  let downloadedLibBytes = 0;
  let lastLibReportAt = 0;

  emit({
    stage: 'libraries',
    currentFile: L(
      `${filteredLibs.length} 個の Java ライブラリ`,
      `${filteredLibs.length} Java libraries`,
    ),
    completedFiles: 0,
    totalFiles: filteredLibs.length,
    downloadedBytes: 0,
    totalBytes: totalLibBytes,
    sourceOrigin: 'libraries.minecraft.net',
    message: L(
      `Java ライブラリ (${filteredLibs.length} 件) を取得 & SHA-1 検証中...`,
      `Downloading & verifying ${filteredLibs.length} Java libraries...`,
    ),
  });

  const libSha1s: string[] = [];
  for (const lib of filteredLibs) {
    const sha1 = lib.downloads?.artifact?.sha1;
    if (sha1) libSha1s.push(sha1);
  }
  const preloadedLibCache = await getCachedFilesBatch(libSha1s);

  await runConcurrentPool(filteredLibs, 6, signal, async (lib, idx) => {
    const artifact = lib.downloads!.artifact!;
    const rawPath = artifact.path ?? artifact.url;
    const baseName = rawPath.split('/').pop() || `lib-${idx}.jar`;
    const vfsName = `${String(idx).padStart(2, '0')}-${baseName}`;

    const res = await downloadVerifiedWithCache({
      cacheKey: `libraries/${artifact.path ?? baseName}`,
      expectedSha1: artifact.sha1,
      expectedSize: artifact.size,
      directUrl: artifact.url,
      preloadedCache: preloadedLibCache,
      signal,
    });

    downloadedLibs[idx] = {
      name: lib.name,
      vfsName,
      sha1: artifact.sha1.toLowerCase(),
      size: res.bytes.byteLength,
      bytes: res.bytes,
      sourceOrigin: res.sourceOrigin,
    };

    completedLibs++;
    downloadedLibBytes += res.bytes.byteLength;
    const now = performance.now();
    if (now - lastLibReportAt >= 50 || completedLibs === filteredLibs.length) {
      lastLibReportAt = now;
      emit({
        stage: 'libraries',
        currentFile: baseName,
        completedFiles: completedLibs,
        totalFiles: filteredLibs.length,
        downloadedBytes: downloadedLibBytes,
        totalBytes: totalLibBytes,
        sourceOrigin: res.sourceOrigin,
      });
    }
  });

  // Stage 5: Asset Index (36.json)
  throwIfAborted(signal);
  emit({
    stage: 'asset-index',
    currentFile: `${assetIndexInfo.id}.json`,
    completedFiles: 0,
    totalFiles: 1,
    downloadedBytes: 0,
    totalBytes: assetIndexInfo.size,
    sourceOrigin: 'piston-meta.mojang.com',
    message: L(
      `アセットインデックス (${assetIndexInfo.id}.json) を取得中...`,
      `Fetching asset index (${assetIndexInfo.id}.json)...`,
    ),
  });

  const assetIndexResult = await downloadVerifiedWithCache({
    cacheKey: `assets/indexes/${assetIndexInfo.id}.json`,
    expectedSha1: assetIndexInfo.sha1,
    expectedSize: assetIndexInfo.size,
    directUrl: assetIndexInfo.url,
    signal,
  });

  const assetIndexJson = JSON.parse(utf8.decode(assetIndexResult.bytes)) as AssetIndexJson;
  const allEntries = Object.entries(assetIndexJson.objects ?? {});

  emit({
    stage: 'asset-index',
    currentFile: `${assetIndexInfo.id}.json`,
    completedFiles: 1,
    totalFiles: 1,
    downloadedBytes: assetIndexResult.bytes.byteLength,
    totalBytes: assetIndexInfo.size,
    sourceOrigin: assetIndexResult.sourceOrigin,
  });

  // Stage 6: Assets (Full Official Assets)
  // Deduplicate by SHA-1 hash so identical blobs are fetched and mounted once
  const uniqueByHash = new Map<
    string,
    { hash: string; size: number; logicalPath: string; logicalPaths: string[] }
  >();
  for (const [logicalPath, obj] of allEntries) {
    const hash = obj.hash.trim().toLowerCase();
    const existing = uniqueByHash.get(hash);
    if (existing) {
      existing.logicalPaths.push(logicalPath);
    } else {
      uniqueByHash.set(hash, {
        hash,
        size: obj.size,
        logicalPath,
        logicalPaths: [logicalPath],
      });
    }
  }

  const assetTasks = Array.from(uniqueByHash.values());
  const totalAssetBytes = assetTasks.reduce((sum, a) => sum + a.size, 0);
  const downloadedAssets = new Array<DownloadedAsset>(assetTasks.length);
  let completedAssets = 0;
  let downloadedAssetBytes = 0;
  let lastAssetReportAt = 0;

  emit({
    stage: 'assets',
    currentFile: L(`${assetTasks.length} 件のアセット`, `${assetTasks.length} assets`),
    completedFiles: 0,
    totalFiles: assetTasks.length,
    downloadedBytes: 0,
    totalBytes: totalAssetBytes,
    sourceOrigin: 'resources.download.minecraft.net',
    message: L(
      `完全公式アセット (${assetTasks.length} 件) を取得中...`,
      `Downloading full official assets (${assetTasks.length} files)...`,
    ),
  });

  const cachedMetaMap = await getCachedMetaMap();
  const uncachedTasks: Array<{ task: (typeof assetTasks)[number]; idx: number }> = [];

  for (let idx = 0; idx < assetTasks.length; idx++) {
    throwIfAborted(signal);
    const task = assetTasks[idx];
    const normalizedSha1 = task.hash.trim().toLowerCase();
    const meta = cachedMetaMap.get(normalizedSha1);
    if (meta && (!task.size || meta.size === task.size)) {
      downloadedAssets[idx] = {
        logicalPath: task.logicalPath,
        logicalPaths: task.logicalPaths,
        hash: task.hash,
        size: meta.size,
        bytes: null,
        lazyInCache: true,
        sourceOrigin: 'cache',
      };
      completedAssets++;
      downloadedAssetBytes += meta.size;
    } else {
      uncachedTasks.push({ task, idx });
    }
  }

  if (completedAssets > 0) {
    lastAssetReportAt = performance.now();
    emit({
      stage: 'assets',
      currentFile: L(
        `${completedAssets} / ${assetTasks.length} 件のキャッシュを確認済み`,
        `Verified ${completedAssets} / ${assetTasks.length} cached assets`,
      ),
      completedFiles: completedAssets,
      totalFiles: assetTasks.length,
      downloadedBytes: downloadedAssetBytes,
      totalBytes: totalAssetBytes,
      sourceOrigin: 'cache',
    });
  }

  await runConcurrentPool(uncachedTasks, 16, signal, async ({ task, idx }) => {
    const hh = task.hash.slice(0, 2);
    const directUrl = `https://resources.download.minecraft.net/${hh}/${task.hash}`;

    const res = await downloadVerifiedWithCache({
      cacheKey: `assets/objects/${hh}/${task.hash}`,
      expectedSha1: task.hash,
      expectedSize: task.size,
      directUrl,
      signal,
    });

    downloadedAssets[idx] = {
      logicalPath: task.logicalPath,
      logicalPaths: task.logicalPaths,
      hash: task.hash,
      size: res.bytes.byteLength,
      bytes: null,
      lazyInCache: true,
      sourceOrigin: res.sourceOrigin,
    };

    completedAssets++;
    downloadedAssetBytes += res.bytes.byteLength;
    const now = performance.now();
    if (now - lastAssetReportAt >= 50 || completedAssets === assetTasks.length) {
      lastAssetReportAt = now;
      emit({
        stage: 'assets',
        currentFile: task.logicalPath,
        completedFiles: completedAssets,
        totalFiles: assetTasks.length,
        downloadedBytes: downloadedAssetBytes,
        totalBytes: totalAssetBytes,
        sourceOrigin: res.sourceOrigin,
      });
    }
  });

  // Stage 7: Complete
  emit({
    stage: 'complete',
    currentFile: L('SHA-1 検証完了', 'SHA-1 verification complete'),
    completedFiles: assetTasks.length,
    totalFiles: assetTasks.length,
    downloadedBytes: downloadedAssetBytes,
    totalBytes: totalAssetBytes,
    sourceOrigin: 'cache',
    message: L(
      '公式バイナリとアセットの取得・SHA-1 検証が完了しました。',
      'Official binaries and assets downloaded and verified with SHA-1.',
    ),
  });

  return {
    versionId: versionJson.id || TARGET_MC_VERSION,
    versionType: versionJson.type || 'release',
    mainClass: versionJson.mainClass || 'net.minecraft.client.main.Main',
    assetIndexId: assetIndexInfo.id,
    assetIndexBytes: assetIndexResult.bytes,
    clientJar,
    libraries: downloadedLibs,
    assets: downloadedAssets,
    totalObjectCountInIndex: allEntries.length,
  };
}
