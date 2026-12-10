import { L } from '../i18n';
import { getCachedFilesBatch, putCachedFile } from '../mojang/cache';
import {
  computeSha1Hex,
  isAbortError,
  type DownloadProgress,
  type DownloadedJar,
} from '../mojang/downloader';

export const DEFAULT_FABRIC_LOADER_VERSION = '0.20.1';

const FABRIC_META_ORIGIN = 'https://meta.fabricmc.net';
const FABRIC_MAVEN_ORIGIN = 'https://maven.fabricmc.net';
const PROFILE_STORAGE_PREFIX = 'mineweb.fabricProfile.';
const PROFILE_TTL_MS = 12 * 60 * 60 * 1000; // 12h TTL avoids 2 sequential meta.fabricmc.net calls on warm launches
const SHA1_STORAGE_PREFIX = 'mineweb.fabricSha1.';

export interface FabricDownloadBundle {
  loaderVersion: string;
  mainClass: string;
  libraries: DownloadedJar[];
  jvmProperties: string[];
}

interface FabricLoaderVersionEntry {
  loader?: {
    version?: string;
    stable?: boolean;
  };
}

interface FabricProfileLibrary {
  name: string;
  url?: string;
  sha1?: string;
  size?: number;
}

interface FabricProfileJson {
  id?: string;
  mainClass?: string | { client?: string };
  arguments?: {
    jvm?: string[];
  };
  libraries?: FabricProfileLibrary[];
}

interface CachedFabricProfile {
  loaderVersion: string;
  profile: FabricProfileJson;
  savedAt?: number;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException(L('ダウンロードがキャンセルされました', 'Download aborted'), 'AbortError');
  }
}

export function mavenCoordToPath(coord: string): string {
  const parts = coord.trim().split(':');
  if (parts.length < 3) {
    throw new Error(`Invalid Maven coordinate: ${coord}`);
  }
  const [group, artifact, version, classifier] = parts;
  const groupPath = group.replace(/\./g, '/');
  const jarName = classifier
    ? `${artifact}-${version}-${classifier}.jar`
    : `${artifact}-${version}.jar`;
  return `${groupPath}/${artifact}/${version}/${jarName}`;
}

async function fetchDirectResponse(
  directUrl: string,
  signal?: AbortSignal,
): Promise<{ response: Response; sourceOrigin: string }> {
  throwIfAborted(signal);
  const res = await fetch(directUrl, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} (${res.statusText}) while fetching ${directUrl}`);
  }
  return { response: res, sourceOrigin: new URL(directUrl).host };
}

function readStoredProfile(mcVersion: string): CachedFabricProfile | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${PROFILE_STORAGE_PREFIX}${mcVersion}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedFabricProfile;
    if (parsed && parsed.loaderVersion && parsed.profile && Array.isArray(parsed.profile.libraries)) {
      return parsed;
    }
  } catch {
    // Ignore corrupt localStorage entries.
  }
  return null;
}

function writeStoredProfile(mcVersion: string, data: CachedFabricProfile): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`${PROFILE_STORAGE_PREFIX}${mcVersion}`, JSON.stringify(data));
    }
  } catch {
    // Ignore storage quota errors.
  }
}

function readStoredSha1(coord: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const v = window.localStorage.getItem(`${SHA1_STORAGE_PREFIX}${coord}`);
    return v && /^[0-9a-f]{40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

function writeStoredSha1(coord: string, sha1: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`${SHA1_STORAGE_PREFIX}${coord}`, sha1);
    }
  } catch {
    // Ignore storage quota errors.
  }
}

async function resolveFabricProfile(
  mcVersion: string,
  signal?: AbortSignal,
): Promise<{ loaderVersion: string; profile: FabricProfileJson; fromCache: boolean }> {
  const cached = readStoredProfile(mcVersion);
  if (cached && typeof cached.savedAt === 'number' && Date.now() - cached.savedAt < PROFILE_TTL_MS) {
    return { loaderVersion: cached.loaderVersion, profile: cached.profile, fromCache: true };
  }
  try {
    const loadersUrl = `${FABRIC_META_ORIGIN}/v2/versions/loader/${encodeURIComponent(mcVersion)}`;
    const { response: loadersRes } = await fetchDirectResponse(loadersUrl, signal);
    const loaders = (await loadersRes.json()) as FabricLoaderVersionEntry[];
    const picked =
      loaders.find((entry) => entry.loader?.stable && entry.loader.version) ??
      loaders.find((entry) => entry.loader?.version);
    const loaderVersion = picked?.loader?.version || DEFAULT_FABRIC_LOADER_VERSION;

    const profileUrl = `${FABRIC_META_ORIGIN}/v2/versions/loader/${encodeURIComponent(
      mcVersion,
    )}/${encodeURIComponent(loaderVersion)}/profile/json`;
    const { response: profileRes } = await fetchDirectResponse(profileUrl, signal);
    const profile = (await profileRes.json()) as FabricProfileJson;
    if (!Array.isArray(profile.libraries)) {
      throw new Error(
        L(
          'Fabric プロファイル JSON に libraries 配列が含まれていません。',
          'Fabric profile JSON is missing the libraries array.',
        ),
      );
    }
    writeStoredProfile(mcVersion, { loaderVersion, profile, savedAt: Date.now() });
    return { loaderVersion, profile, fromCache: false };
  } catch (err) {
    if (isAbortError(err)) throw err;
    if (cached) {
      return { loaderVersion: cached.loaderVersion, profile: cached.profile, fromCache: true };
    }
    throw err;
  }
}

async function resolveLibrarySha1(
  lib: FabricProfileLibrary,
  directUrl: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (lib.sha1 && /^[0-9a-f]{40}$/i.test(lib.sha1.trim())) {
    return lib.sha1.trim().toLowerCase();
  }
  const stored = readStoredSha1(lib.name);
  if (stored) {
    return stored;
  }
  try {
    const { response } = await fetchDirectResponse(`${directUrl}.sha1`, signal);
    const text = (await response.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (/^[0-9a-f]{40}$/.test(text)) {
      writeStoredSha1(lib.name, text);
      return text;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
  }
  return null;
}

export async function downloadFabricLoader(options: {
  mcVersion: string;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}): Promise<FabricDownloadBundle> {
  const { mcVersion, signal, onProgress } = options;

  onProgress?.({
    stage: 'libraries',
    currentFile: L(
      `Fabric Loader (${mcVersion}) メタデータを取得中...`,
      `Fetching Fabric Loader (${mcVersion}) metadata...`,
    ),
    completedFiles: 0,
    totalFiles: 1,
    downloadedBytes: 0,
    totalBytes: 0,
    sourceOrigin: 'meta.fabricmc.net',
    message: L(
      `Minecraft ${mcVersion} 用 Fabric Loader 情報を取得中...`,
      `Fetching Fabric Loader metadata for Minecraft ${mcVersion}...`,
    ),
  });

  const { loaderVersion, profile } = await resolveFabricProfile(mcVersion, signal);
  const libs = profile.libraries ?? [];
  const totalBytesEstimate = libs.reduce((sum, l) => sum + (l.size ?? 0), 0);
  let completedFiles = 0;
  let downloadedBytes = 0;

  const metaEntries = await Promise.all(
    libs.map(async (lib, idx) => {
      const relPath = mavenCoordToPath(lib.name);
      const baseOrigin = (lib.url || FABRIC_MAVEN_ORIGIN).replace(/\/+$/, '');
      const directUrl = `${baseOrigin}/${relPath}`;
      const baseName = relPath.slice(relPath.lastIndexOf('/') + 1);
      const vfsName = `fabric-${String(idx).padStart(2, '0')}-${baseName}`;
      const cacheKey = `fabric/${relPath}`;
      const expectedSha1 = await resolveLibrarySha1(lib, directUrl, signal);
      return { lib, directUrl, baseName, vfsName, cacheKey, expectedSha1 };
    }),
  );

  const sha1sToLookup = metaEntries
    .map((m) => m.expectedSha1)
    .filter((s): s is string => Boolean(s));
  const cachedMap = sha1sToLookup.length > 0 ? await getCachedFilesBatch(sha1sToLookup) : new Map();

  const downloaded: DownloadedJar[] = await Promise.all(
    metaEntries.map(async ({ lib, directUrl, baseName, vfsName, cacheKey, expectedSha1: initSha1 }) => {
      throwIfAborted(signal);
      let expectedSha1 = initSha1;
      let bytes: Uint8Array | null = null;
      let sourceOrigin = 'maven.fabricmc.net';

      if (expectedSha1) {
        const cached = cachedMap.get(expectedSha1);
        if (cached && (!lib.size || cached.bytes.byteLength === lib.size)) {
          bytes = new Uint8Array(cached.bytes);
          sourceOrigin = 'cache';
        }
      }

      if (!bytes) {
        const { response, sourceOrigin: netOrigin } = await fetchDirectResponse(directUrl, signal);
        bytes = new Uint8Array(await response.arrayBuffer());
        const actualSha1 = await computeSha1Hex(bytes);
        if (expectedSha1 && actualSha1 !== expectedSha1) {
          throw new Error(
            `SHA-1 mismatch for Fabric library ${lib.name}: expected ${expectedSha1}, got ${actualSha1}`,
          );
        }
        expectedSha1 = actualSha1;
        writeStoredSha1(lib.name, actualSha1);
        await putCachedFile(actualSha1, cacheKey, bytes);
        sourceOrigin = netOrigin;
      }

      completedFiles++;
      downloadedBytes += bytes.byteLength;
      onProgress?.({
        stage: 'libraries',
        currentFile: baseName,
        completedFiles,
        totalFiles: libs.length,
        downloadedBytes,
        totalBytes: Math.max(totalBytesEstimate, downloadedBytes),
        sourceOrigin,
        message: L(
          `Fabric Loader (${loaderVersion}) ライブラリを取得中 (${completedFiles}/${libs.length})...`,
          `Downloading Fabric Loader (${loaderVersion}) libraries (${completedFiles}/${libs.length})...`,
        ),
      });

      return {
        name: lib.name,
        vfsName,
        sha1: expectedSha1!,
        size: bytes.byteLength,
        bytes,
        sourceOrigin,
      };
    }),
  );

  const jvmProperties: string[] = [];
  for (const arg of profile.arguments?.jvm ?? []) {
    if (typeof arg === 'string' && arg.startsWith('-D')) {
      jvmProperties.push(arg.slice(2));
    }
  }

  const rawMain = profile.mainClass;
  const mainClass =
    typeof rawMain === 'string'
      ? rawMain
      : typeof rawMain?.client === 'string'
        ? rawMain.client
        : 'net.fabricmc.loader.impl.launch.knot.KnotClient';

  return {
    loaderVersion,
    mainClass,
    libraries: downloaded,
    jvmProperties,
  };
}
