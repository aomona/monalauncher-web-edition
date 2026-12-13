import { L } from '../i18n';
import { computeSha1Hex } from '../mojang/downloader';

export type ModLoaderType = 'vanilla' | 'fabric';

const LOADER_STORAGE_KEY = 'mineweb.modLoader';
const MODS_DB_NAME = 'mineweb-mods-v1';
const MODS_DB_VERSION = 1;
const STORE_MODS = 'mods';

export interface StoredModRecord {
  id: string;
  fileName: string;
  modId: string | null;
  name: string;
  version: string | null;
  loader: 'fabric';
  size: number;
  enabled: boolean;
  addedAt: number;
  bytes: ArrayBuffer;
}

export type StoredModMeta = Omit<StoredModRecord, 'bytes'>;

export interface MountedModJar {
  id: string;
  fileName: string;
  modId: string | null;
  name: string;
  version: string | null;
  bytes: Uint8Array;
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

function stripMeta(rec: StoredModRecord): StoredModMeta {
  return {
    id: rec.id,
    fileName: rec.fileName,
    modId: rec.modId,
    name: rec.name,
    version: rec.version,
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
}

async function parseFabricModMetadata(
  fileName: string,
  bytes: Uint8Array,
): Promise<{ modId: string | null; name: string; version: string | null }> {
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
      return { modId, name, version };
    }
  } catch {
    // Fall back to sanitized file name when fabric.mod.json is absent or malformed.
  }
  return { modId: null, name: sanitizedFileName, version: null };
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

export async function addModFile(fileName: string, bytes: Uint8Array): Promise<StoredModMeta> {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error(
      L(
        `${fileName} は有効な JAR/ZIP ファイルではありません。`,
        `${fileName} is not a valid JAR/ZIP file.`,
      ),
    );
  }
  const id = await computeSha1Hex(bytes);
  const meta = await parseFabricModMetadata(fileName, bytes);
  const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_') || `${id.slice(0, 8)}.jar`;
  const record: StoredModRecord = {
    id,
    fileName: safeFileName,
    modId: meta.modId,
    name: meta.name,
    version: meta.version,
    loader: 'fabric',
    size: bytes.byteLength,
    enabled: true,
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

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(L('Mod の保存に失敗しました。', 'Failed to save mod.')));
      tx.onabort = () => reject(tx.error ?? new Error(L('Mod の保存が中断されました。', 'Saving mod was aborted.')));
    } catch (err) {
      reject(err);
    }
  });

  return stripMeta(record);
}

export async function setModEnabled(id: string, enabled: boolean): Promise<void> {
  const db = await openModsDb();
  if (!db) return;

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
      tx.onerror = () => reject(tx.error ?? new Error(L('Mod 状態の更新に失敗しました。', 'Failed to update mod state.')));
    } catch (err) {
      reject(err);
    }
  });
}

export async function removeMod(id: string): Promise<void> {
  const db = await openModsDb();
  if (!db) return;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(L('Mod の削除に失敗しました。', 'Failed to remove mod.')));
    } catch (err) {
      reject(err);
    }
  });
}

export async function clearMods(): Promise<void> {
  const db = await openModsDb();
  if (!db) return;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction(STORE_MODS, 'readwrite');
      tx.objectStore(STORE_MODS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(L('Mod 一覧の削除に失敗しました。', 'Failed to clear mod list.')));
    } catch (err) {
      reject(err);
    }
  });
}
