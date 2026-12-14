import { L } from '../i18n';
import { computeSha1Hex } from '../mojang/downloader';

export type ModLoaderType = 'vanilla' | 'fabric';
export type ModSourceType = 'modrinth' | 'local';

const LOADER_STORAGE_KEY = 'mineweb.modLoader';
const DISABLED_OPT_MODS_STORAGE_KEY = 'monalauncher.disabledOptMods.v1';
const MODS_DB_NAME = 'mineweb-mods-v1';
const MODS_DB_VERSION = 1;
const STORE_MODS = 'mods';
const MAX_EMBEDDED_ICON_BYTES = 192 * 1024;

/** Known mapping between Modrinth optimization mod slugs and their fabric.mod.json mod IDs. */
export const OPT_MOD_SLUG_TO_IDS: Readonly<Record<string, readonly string[]>> = {
  lithium: ['lithium'],
  'ferrite-core': ['ferritecore', 'ferrite-core'],
  badoptimizations: ['badoptimizations'],
  scalablelux: ['scalablelux'],
  immediatelyfast: ['immediatelyfast'],
};

export interface StoredModDependency {
  projectId: string | null;
  versionId: string | null;
  dependencyType: 'required' | 'optional' | 'incompatible' | 'embedded';
}

export interface StoredModRecord {
  id: string;
  fileName: string;
  modId: string | null;
  name: string;
  version: string | null;
  description?: string | null;
  authors?: string[];
  iconUrl?: string | null;
  source?: ModSourceType;
  modrinthProjectId?: string | null;
  modrinthSlug?: string | null;
  modrinthVersionId?: string | null;
  modrinthVersionNumber?: string | null;
  mcVersions?: string[];
  dependencies?: StoredModDependency[];
  hasFabricModJson?: boolean;
  loader: 'fabric';
  size: number;
  enabled: boolean;
  addedAt: number;
  bytes: ArrayBuffer;
}

export type StoredModMeta = Omit<StoredModRecord, 'bytes'>;

export interface AddModMetadataOptions {
  source?: ModSourceType;
  name?: string;
  version?: string | null;
  description?: string | null;
  authors?: string[];
  iconUrl?: string | null;
  modrinthProjectId?: string | null;
  modrinthSlug?: string | null;
  modrinthVersionId?: string | null;
  modrinthVersionNumber?: string | null;
  mcVersions?: string[];
  dependencies?: StoredModDependency[];
  enabled?: boolean;
  /** When set, replaces any existing stored record belonging to this Modrinth project ID. */
  replaceModrinthProjectId?: string | null;
}

export interface MountedModJar {
  id: string;
  fileName: string;
  modId: string | null;
  name: string;
  version: string | null;
  modrinthSlug?: string | null;
  bytes: Uint8Array;
}

type ModsChangeListener = () => void;
const modsChangeListeners = new Set<ModsChangeListener>();

function notifyModsChange(): void {
  for (const listener of modsChangeListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

export function subscribeModsChange(listener: ModsChangeListener): () => void {
  modsChangeListeners.add(listener);
  return () => {
    modsChangeListeners.delete(listener);
  };
}

export function parseModLoader(raw: string | null | undefined): ModLoaderType {
  return raw === 'vanilla' ? 'vanilla' : 'fabric';
}

export function getStoredLoader(): ModLoaderType {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return parseModLoader(window.localStorage.getItem(LOADER_STORAGE_KEY));
    }
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return 'fabric';
}

export function setStoredLoader(loader: ModLoaderType): void {
  const normalized = parseModLoader(loader);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LOADER_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage write failures in restricted environments.
  }
}

export function getDisabledOptimizationModSlugs(): Set<string> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(DISABLED_OPT_MODS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return new Set(
            parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0),
          );
        }
      }
    }
  } catch {
    // Ignore corrupt or restricted localStorage.
  }
  return new Set<string>();
}

function writeDisabledOptimizationModSlugs(slugs: Set<string>): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const arr = Array.from(slugs).sort();
      if (arr.length === 0) {
        window.localStorage.removeItem(DISABLED_OPT_MODS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(DISABLED_OPT_MODS_STORAGE_KEY, JSON.stringify(arr));
      }
    }
  } catch {
    // Ignore storage write failures.
  }
  notifyModsChange();
}

export function isOptimizationModEnabled(slug: string): boolean {
  return !getDisabledOptimizationModSlugs().has(slug);
}

export function setOptimizationModEnabled(slug: string, enabled: boolean): void {
  const disabled = getDisabledOptimizationModSlugs();
  if (enabled) {
    disabled.delete(slug);
  } else {
    disabled.add(slug);
  }
  writeDisabledOptimizationModSlugs(disabled);
}

export function resetOptimizationModPrefs(): void {
  writeDisabledOptimizationModSlugs(new Set<string>());
}

/**
 * Checks whether a built-in optimization mod slug is already provided by an enabled user mod.
 */
export function isOptimizationModOverriddenByUser(
  slug: string,
  userMods: ReadonlyArray<Pick<StoredModMeta, 'enabled' | 'modId' | 'modrinthSlug'>>,
): boolean {
  const targetSlug = slug.toLowerCase();
  const knownIds = new Set(
    (OPT_MOD_SLUG_TO_IDS[targetSlug] ?? [targetSlug]).map((v) => v.toLowerCase()),
  );
  for (const mod of userMods) {
    if (!mod.enabled) continue;
    if (mod.modrinthSlug && mod.modrinthSlug.toLowerCase() === targetSlug) {
      return true;
    }
    if (mod.modId && knownIds.has(mod.modId.toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the set of optimization mod slugs that should be skipped at launch time
 * (either disabled by the user or overridden by an enabled user-installed mod).
 */
export function collectSkippedOptimizationSlugs(
  userMods: ReadonlyArray<Pick<StoredModMeta, 'enabled' | 'modId' | 'modrinthSlug'>>,
  disabledSlugs: ReadonlySet<string> = getDisabledOptimizationModSlugs(),
): Set<string> {
  const skip = new Set<string>();
  for (const slug of disabledSlugs) {
    skip.add(slug.toLowerCase());
  }
  for (const slug of Object.keys(OPT_MOD_SLUG_TO_IDS)) {
    if (isOptimizationModOverriddenByUser(slug, userMods)) {
      skip.add(slug.toLowerCase());
    }
  }
  return skip;
}

/**
 * Merges preset optimization mods and user mods into a single deduplicated list for `/str/mods`.
 * User mods always take precedence when sharing a `modId` or SHA-1 `id`.
 */
export function mergeFabricMods(
  optimizationMods: ReadonlyArray<MountedModJar>,
  userMods: ReadonlyArray<MountedModJar>,
): MountedModJar[] {
  const result: MountedModJar[] = [];
  const seenIds = new Set<string>();
  const seenModIds = new Set<string>();

  // User mods take precedence so custom versions override presets cleanly.
  const userModIdSet = new Set<string>();
  const userSlugSet = new Set<string>();
  for (const mod of userMods) {
    if (mod.modId) {
      userModIdSet.add(mod.modId.toLowerCase());
    }
    if (mod.modrinthSlug) {
      userSlugSet.add(mod.modrinthSlug.toLowerCase());
    }
  }

  for (const mod of optimizationMods) {
    const modKey = mod.modId?.toLowerCase() ?? null;
    const slugKey = mod.modrinthSlug?.toLowerCase() ?? modKey;
    const aliasIds = slugKey ? (OPT_MOD_SLUG_TO_IDS[slugKey] ?? []) : [];
    const overriddenByAlias = aliasIds.some((alias) => userModIdSet.has(alias.toLowerCase()));
    if (seenIds.has(mod.id)) continue;
    if (slugKey && userSlugSet.has(slugKey)) continue;
    if (overriddenByAlias) continue;
    if (modKey && (userModIdSet.has(modKey) || seenModIds.has(modKey))) continue;
    seenIds.add(mod.id);
    if (modKey) seenModIds.add(modKey);
    result.push(mod);
  }

  for (const mod of userMods) {
    const modKey = mod.modId?.toLowerCase() ?? null;
    if (seenIds.has(mod.id)) continue;
    if (modKey && seenModIds.has(modKey)) continue;
    seenIds.add(mod.id);
    if (modKey) seenModIds.add(modKey);
    result.push(mod);
  }

  return result;
}

let modsDbPromise: Promise<IDBDatabase | null> | null = null;

function openModsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (modsDbPromise) return modsDbPromise;

  modsDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(MODS_DB_NAME, MODS_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MODS)) {
          db.createObjectStore(STORE_MODS, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          modsDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        modsDbPromise = null;
        resolve(null);
      };
    } catch {
      modsDbPromise = null;
      resolve(null);
    }
  });

  return modsDbPromise;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer.slice(0);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function findZipEocdOffset(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.length - 65558);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Extracts a single binary entry from a standard ZIP/JAR archive using EOCD + Central Directory.
 * Supports compression method 0 (STORED) and 8 (DEFLATED).
 */
export async function extractZipEntry(
  bytes: Uint8Array,
  entryName: string,
): Promise<Uint8Array | null> {
  if (bytes.byteLength < 22) return null;
  const targetName = entryName.replace(/^\/+/, '');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findZipEocdOffset(bytes);
  if (eocdOffset < 0) return null;

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  if (cdOffset + cdSize > bytes.byteLength) return null;

  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;

  for (let i = 0; i < totalEntries && pos + 46 <= cdEnd; i++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;

    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const nameEnd = pos + 46 + nameLen;
    if (nameEnd > cdEnd) break;
    const name = decoder.decode(bytes.subarray(pos + 46, nameEnd));
    pos = nameEnd + extraLen + commentLen;

    if (name !== targetName) continue;

    if (localHeaderOffset + 30 > bytes.byteLength) return null;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) return null;

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.byteLength) return null;

    const compressedSlice = bytes.subarray(dataStart, dataEnd);
    if (method === 0) {
      return compressedSlice;
    }
    if (method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        return null;
      }
      const stream = new Blob([toExactArrayBuffer(compressedSlice)])
        .stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      const inflated = new Uint8Array(await new Response(stream).arrayBuffer());
      return inflated;
    }
    return null;
  }

  return null;
}

export async function extractZipEntryText(bytes: Uint8Array, entryName: string): Promise<string | null> {
  const entry = await extractZipEntry(bytes, entryName);
  return entry && new TextDecoder().decode(entry);
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function detectImageMime(path: string, bytes: Uint8Array): string | null {
  if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  return null;
}

function stripMeta(rec: StoredModRecord): StoredModMeta {
  return {
    id: rec.id,
    fileName: rec.fileName,
    modId: rec.modId,
    name: rec.name,
    version: rec.version,
    description: rec.description ?? null,
    authors: Array.isArray(rec.authors) ? rec.authors : [],
    iconUrl: rec.iconUrl ?? null,
    source: rec.source ?? (rec.modrinthProjectId ? 'modrinth' : 'local'),
    modrinthProjectId: rec.modrinthProjectId ?? null,
    modrinthSlug: rec.modrinthSlug ?? null,
    modrinthVersionId: rec.modrinthVersionId ?? null,
    modrinthVersionNumber: rec.modrinthVersionNumber ?? null,
    mcVersions: Array.isArray(rec.mcVersions) ? rec.mcVersions : [],
    dependencies: Array.isArray(rec.dependencies) ? rec.dependencies : [],
    hasFabricModJson: rec.hasFabricModJson ?? Boolean(rec.modId),
    loader: rec.loader,
    size: rec.size,
    enabled: rec.enabled,
    addedAt: rec.addedAt,
  };
}

interface FabricModJson {
  id?: unknown;
  name?: unknown;
  version?: unknown;
  description?: unknown;
  authors?: unknown;
  icon?: unknown;
}

export interface ParsedFabricModMetadata {
  modId: string | null;
  name: string;
  version: string | null;
  description: string | null;
  authors: string[];
  iconDataUrl: string | null;
  hasFabricModJson: boolean;
}

function pickFabricIconPath(iconField: unknown): string | null {
  if (typeof iconField === 'string' && iconField.trim()) {
    return iconField.trim();
  }
  if (iconField && typeof iconField === 'object' && !Array.isArray(iconField)) {
    const entries = Object.entries(iconField as Record<string, unknown>)
      .filter(([, val]) => typeof val === 'string' && val.trim().length > 0)
      .map(([k, val]) => ({ size: Number.parseInt(k, 10) || 0, path: String(val).trim() }))
      .sort((a, b) => Math.abs(a.size - 128) - Math.abs(b.size - 128));
    if (entries.length > 0) {
      return entries[0].path;
    }
  }
  return null;
}

function parseFabricAuthors(authorsField: unknown): string[] {
  if (!Array.isArray(authorsField)) return [];
  const out: string[] = [];
  for (const item of authorsField) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const name = String((item as { name: string }).name).trim();
      if (name) out.push(name);
    }
    if (out.length >= 6) break;
  }
  return out;
}

export async function parseFabricModMetadata(
  fileName: string,
  bytes: Uint8Array,
  options?: { extractIcon?: boolean },
): Promise<ParsedFabricModMetadata> {
  const sanitizedFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'mod.jar';
  try {
    const raw = await extractZipEntryText(bytes, 'fabric.mod.json');
    if (raw) {
      const parsed = JSON.parse(raw) as FabricModJson;
      const modId = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : null;
      const name =
        typeof parsed.name === 'string' && parsed.name.trim()
          ? parsed.name.trim()
          : modId || sanitizedFileName;
      const version =
        typeof parsed.version === 'string' && parsed.version.trim()
          ? parsed.version.trim()
          : null;
      const description =
        typeof parsed.description === 'string' && parsed.description.trim()
          ? parsed.description.trim()
          : null;
      const authors = parseFabricAuthors(parsed.authors);

      let iconDataUrl: string | null = null;
      if (options?.extractIcon !== false && typeof btoa === 'function') {
        const iconPath = pickFabricIconPath(parsed.icon);
        if (iconPath) {
          try {
            const iconBytes = await extractZipEntry(bytes, iconPath);
            if (iconBytes && iconBytes.byteLength > 0 && iconBytes.byteLength <= MAX_EMBEDDED_ICON_BYTES) {
              const mime = detectImageMime(iconPath, iconBytes);
              if (mime) {
                iconDataUrl = `data:${mime};base64,${bytesToBase64(iconBytes)}`;
              }
            }
          } catch {
            // Ignore malformed embedded icon entries.
          }
        }
      }

      return { modId, name, version, description, authors, iconDataUrl, hasFabricModJson: true };
    }
  } catch {
    // Fall back to sanitized file name when fabric.mod.json is absent or malformed.
  }
  return {
    modId: null,
    name: sanitizedFileName,
    version: null,
    description: null,
    authors: [],
    iconDataUrl: null,
    hasFabricModJson: false,
  };
}

export async function listMods(): Promise<StoredModMeta[]> {
  const db = await openModsDb();
  if (!db) return [];

  return new Promise<StoredModMeta[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readonly');
      const req = tx.objectStore(STORE_MODS).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredModRecord[] | undefined) ?? [];
        records.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
        resolve(records.map(stripMeta));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function getEnabledModJars(): Promise<MountedModJar[]> {
  const db = await openModsDb();
  if (!db) return [];

  return new Promise<MountedModJar[]>((resolve) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readonly');
      const req = tx.objectStore(STORE_MODS).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredModRecord[] | undefined) ?? [];
        records.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
        resolve(
          records
            .filter((rec) => rec.enabled)
            .map((rec) => ({
              id: rec.id,
              fileName: rec.fileName,
              modId: rec.modId,
              name: rec.name,
              version: rec.version,
              modrinthSlug: rec.modrinthSlug ?? null,
              bytes: new Uint8Array(rec.bytes),
            })),
        );
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function getModFileBytes(
  id: string,
): Promise<{ fileName: string; bytes: Uint8Array } | null> {
  const db = await openModsDb();
  if (!db) return null;

  return new Promise<{ fileName: string; bytes: Uint8Array } | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readonly');
      const req = tx.objectStore(STORE_MODS).get(id);
      req.onsuccess = () => {
        const rec = req.result as StoredModRecord | undefined;
        if (!rec || !rec.bytes) {
          resolve(null);
          return;
        }
        resolve({
          fileName: rec.fileName,
          bytes: new Uint8Array(rec.bytes),
        });
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function addModFile(
  fileName: string,
  bytes: Uint8Array,
  extra?: AddModMetadataOptions,
): Promise<StoredModMeta> {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      L(
        `${fileName} は有効な JAR/ZIP ファイルではありません。`,
        `${fileName} is not a valid JAR/ZIP file.`,
      ),
    );
  }
  const id = await computeSha1Hex(bytes);
  const meta = await parseFabricModMetadata(fileName, bytes, {
    extractIcon: !extra?.iconUrl,
  });
  const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || `${id.slice(0, 8)}.jar`;
  const resolvedSource: ModSourceType =
    extra?.source ?? (extra?.modrinthProjectId ? 'modrinth' : 'local');
  const record: StoredModRecord = {
    id,
    fileName: safeFileName,
    modId: meta.modId,
    name: (extra?.name && extra.name.trim()) || meta.name,
    version: extra?.version ?? meta.version,
    description: extra?.description ?? meta.description,
    authors: extra?.authors && extra.authors.length > 0 ? extra.authors : meta.authors,
    iconUrl: extra?.iconUrl ?? meta.iconDataUrl ?? null,
    source: resolvedSource,
    modrinthProjectId: extra?.modrinthProjectId ?? null,
    modrinthSlug: extra?.modrinthSlug ?? null,
    modrinthVersionId: extra?.modrinthVersionId ?? null,
    modrinthVersionNumber: extra?.modrinthVersionNumber ?? null,
    mcVersions: extra?.mcVersions ?? [],
    dependencies: extra?.dependencies ?? [],
    hasFabricModJson: meta.hasFabricModJson,
    loader: 'fabric',
    size: bytes.byteLength,
    enabled: extra?.enabled ?? true,
    addedAt: Date.now(),
    bytes: toExactArrayBuffer(bytes),
  };

  const db = await openModsDb();
  if (!db) {
    throw new Error(
      L(
        'IndexedDB が利用できないため Mod を保存できません。',
        'IndexedDB is unavailable; cannot save mod.',
      ),
    );
  }

  const replaceProjectId = extra?.replaceModrinthProjectId ?? extra?.modrinthProjectId ?? null;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      const store = tx.objectStore(STORE_MODS);

      if (replaceProjectId) {
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const existing = (allReq.result as StoredModRecord[] | undefined) ?? [];
          for (const rec of existing) {
            if (rec.id !== record.id && rec.modrinthProjectId === replaceProjectId) {
              store.delete(rec.id);
            }
          }
          store.put(record);
        };
      } else {
        store.put(record);
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error(L('Mod の保存に失敗しました。', 'Failed to save mod.')));
      tx.onabort = () =>
        reject(tx.error ?? new Error(L('Mod の保存が中断されました。', 'Saving mod was aborted.')));
    } catch (err) {
      reject(err);
    }
  });

  notifyModsChange();
  return stripMeta(record);
}

export async function setModEnabled(id: string, enabled: boolean): Promise<void> {
  const db = await openModsDb();
  if (!db) {
    throw new Error(
      L('IndexedDB が利用できません。', 'IndexedDB is unavailable.'),
    );
  }

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      const store = tx.objectStore(STORE_MODS);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const rec = getReq.result as StoredModRecord | undefined;
        if (rec) {
          rec.enabled = enabled;
          store.put(rec);
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(
          tx.error ?? new Error(L('Mod 状態の更新に失敗しました。', 'Failed to update mod state.')),
        );
    } catch (err) {
      reject(err);
    }
  });

  notifyModsChange();
}

export async function setAllModsEnabled(enabled: boolean): Promise<void> {
  const db = await openModsDb();
  if (!db) return;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      const store = tx.objectStore(STORE_MODS);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const records = (getAllReq.result as StoredModRecord[] | undefined) ?? [];
        for (const rec of records) {
          if (rec.enabled !== enabled) {
            rec.enabled = enabled;
            store.put(rec);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(
          tx.error ??
            new Error(L('Mod 一括更新に失敗しました。', 'Failed to update mods.')),
        );
    } catch (err) {
      reject(err);
    }
  });

  notifyModsChange();
}

export async function removeMod(id: string): Promise<void> {
  const db = await openModsDb();
  if (!db) {
    throw new Error(
      L('IndexedDB が利用できません。', 'IndexedDB is unavailable.'),
    );
  }

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error(L('Mod の削除に失敗しました。', 'Failed to remove mod.')));
    } catch (err) {
      reject(err);
    }
  });

  notifyModsChange();
}

export async function clearMods(): Promise<void> {
  const db = await openModsDb();
  if (!db) return;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(
          tx.error ?? new Error(L('Mod 一覧の削除に失敗しました。', 'Failed to clear mod list.')),
        );
    } catch (err) {
      reject(err);
    }
  });

  notifyModsChange();
}
