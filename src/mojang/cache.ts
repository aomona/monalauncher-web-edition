import {
  isOpfsKnownReady,
  opfsClearCache,
  opfsGetBytes,
  opfsPutBytes,
  probeOpfsReady,
} from '../storage/opfs';

export const MOJANG_CACHE_DB_NAME = 'mineweb-mojang-cache-v1';
export const MOJANG_CACHE_DB_VERSION = 1;
const STORE_FILES = 'files';
const STORE_META = 'meta';

export type CacheBackendKind = 'OPFS' | 'IndexedDB';

let lastUsedBackend: CacheBackendKind = isOpfsKnownReady() ? 'OPFS' : 'IndexedDB';

export function getActiveCacheBackend(): CacheBackendKind {
  return isOpfsKnownReady() ? 'OPFS' : lastUsedBackend;
}

export async function ensureStorageReady(): Promise<CacheBackendKind> {
  const ready = await probeOpfsReady();
  lastUsedBackend = ready ? 'OPFS' : 'IndexedDB';
  return lastUsedBackend;
}

export interface CachedFileRecord {
  sha1: string;
  key: string;
  size: number;
  bytes: ArrayBuffer;
  savedAt: number;
}

export interface CachedMetaRecord {
  sha1: string;
  key: string;
  size: number;
  savedAt: number;
}

export interface CacheStats {
  fileCount: number;
  totalBytes: number;
  oldestSavedAt: number | null;
  newestSavedAt: number | null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(MOJANG_CACHE_DB_NAME, MOJANG_CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) {
          db.createObjectStore(STORE_FILES, { keyPath: 'sha1' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'sha1' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        console.warn('[MineWeb Cache] Failed to open IndexedDB:', req.error?.message ?? req.error);
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        console.warn('[MineWeb Cache] IndexedDB open blocked by another tab.');
      };
    } catch (err) {
      console.warn('[MineWeb Cache] IndexedDB unavailable:', err);
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function toTightArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function getCachedFile(sha1: string): Promise<CachedFileRecord | null> {
  const normalized = sha1.trim().toLowerCase();
  if (!normalized) return null;

  const opfsReady = await probeOpfsReady();
  if (opfsReady) {
    lastUsedBackend = 'OPFS';
    const opfsBytes = await opfsGetBytes(normalized);
    if (opfsBytes) {
      return {
        sha1: normalized,
        key: normalized,
        size: opfsBytes.byteLength,
        bytes: opfsBytes,
        savedAt: 0,
      };
    }
  }

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<CachedFileRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_FILES, 'readonly');
      const store = tx.objectStore(STORE_FILES);
      const req = store.get(normalized);
      req.onsuccess = () => {
        const result = req.result as CachedFileRecord | undefined;
        if (result && result.bytes instanceof ArrayBuffer) {
          if (opfsReady) {
            void opfsPutBytes(normalized, result.bytes);
          }
          resolve(result);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

export async function getCachedFilesBatch(
  sha1s: readonly string[],
): Promise<Map<string, CachedFileRecord>> {
  const resultMap = new Map<string, CachedFileRecord>();
  if (sha1s.length === 0) return resultMap;

  const unique = new Set<string>();
  for (const raw of sha1s) {
    const normalized = raw.trim().toLowerCase();
    if (normalized) unique.add(normalized);
  }
  if (unique.size === 0) return resultMap;

  const opfsReady = await probeOpfsReady();
  const missingFromOpfs: string[] = [];

  if (opfsReady) {
    lastUsedBackend = 'OPFS';
    const list = Array.from(unique);
    const CONCURRENCY = 24;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, list.length) }, async () => {
        while (cursor < list.length) {
          const idx = cursor++;
          const sha1 = list[idx];
          const bytes = await opfsGetBytes(sha1);
          if (bytes) {
            resultMap.set(sha1, {
              sha1,
              key: sha1,
              size: bytes.byteLength,
              bytes,
              savedAt: 0,
            });
          } else {
            missingFromOpfs.push(sha1);
          }
        }
      }),
    );
  } else {
    missingFromOpfs.push(...unique);
  }

  if (missingFromOpfs.length === 0) {
    return resultMap;
  }

  const db = await openCacheDb();
  if (!db) return resultMap;

  return new Promise<Map<string, CachedFileRecord>>((resolve) => {
    try {
      const tx = db.transaction(STORE_FILES, 'readonly');
      const store = tx.objectStore(STORE_FILES);
      for (const sha1 of missingFromOpfs) {
        const req = store.get(sha1);
        req.onsuccess = () => {
          const rec = req.result as CachedFileRecord | undefined;
          if (rec && rec.bytes instanceof ArrayBuffer) {
            resultMap.set(sha1, rec);
            if (opfsReady) {
              void opfsPutBytes(sha1, rec.bytes);
            }
          }
        };
      }
      tx.oncomplete = () => resolve(resultMap);
      tx.onerror = () => resolve(resultMap);
      tx.onabort = () => resolve(resultMap);
    } catch {
      resolve(resultMap);
    }
  });
}

const pendingMetaWrites = new Map<string, CachedMetaRecord>();
let metaFlushTimer: ReturnType<typeof setTimeout> | null = null;
let metaFlushInFlight: Promise<void> | null = null;

export async function flushPendingMetaWrites(): Promise<void> {
  if (metaFlushTimer !== null) {
    clearTimeout(metaFlushTimer);
    metaFlushTimer = null;
  }
  if (metaFlushInFlight) {
    await metaFlushInFlight;
  }
  if (pendingMetaWrites.size === 0) return;

  const batch = Array.from(pendingMetaWrites.values());
  pendingMetaWrites.clear();

  const run = (async () => {
    const db = await openCacheDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_META], 'readwrite');
        const store = tx.objectStore(STORE_META);
        for (const rec of batch) {
          store.put(rec);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  })();
  metaFlushInFlight = run;
  await run;
  if (metaFlushInFlight === run) {
    metaFlushInFlight = null;
  }
  if (pendingMetaWrites.size > 0) {
    await flushPendingMetaWrites();
  }
}

function enqueueMetaWrite(metaRecord: CachedMetaRecord): void {
  pendingMetaWrites.set(metaRecord.sha1, metaRecord);
  if (pendingMetaWrites.size >= 100) {
    void flushPendingMetaWrites();
  } else if (metaFlushTimer === null) {
    metaFlushTimer = setTimeout(() => {
      metaFlushTimer = null;
      void flushPendingMetaWrites();
    }, 150);
  }
}

export async function putCachedFile(
  sha1: string,
  key: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<void> {
  const normalized = sha1.trim().toLowerCase();
  if (!normalized) return;

  const buffer = toTightArrayBuffer(bytes);
  const storedInOpfs = await opfsPutBytes(normalized, buffer);
  if (storedInOpfs) {
    lastUsedBackend = 'OPFS';
    enqueueMetaWrite({
      sha1: normalized,
      key,
      size: buffer.byteLength,
      savedAt: Date.now(),
    });
    return;
  }

  const db = await openCacheDb();
  if (!db) return;

  const savedAt = Date.now();
  const metaRecord: CachedMetaRecord = {
    sha1: normalized,
    key,
    size: buffer.byteLength,
    savedAt,
  };

  await new Promise<void>((resolve) => {
    try {
      lastUsedBackend = 'IndexedDB';
      const fileRecord: CachedFileRecord = {
        sha1: normalized,
        key,
        size: buffer.byteLength,
        bytes: buffer,
        savedAt,
      };
      const tx = db.transaction([STORE_FILES, STORE_META], 'readwrite');
      tx.objectStore(STORE_FILES).put(fileRecord);
      tx.objectStore(STORE_META).put(metaRecord);
      tx.oncomplete = () => resolve();
      tx.onerror = () => {
        console.warn('[MineWeb Cache] Failed to store cached file:', key, tx.error?.message ?? tx.error);
        resolve();
      };
      tx.onabort = () => {
        console.warn('[MineWeb Cache] Cache write aborted (likely quota):', key, tx.error?.message ?? tx.error);
        resolve();
      };
    } catch (err) {
      console.warn('[MineWeb Cache] Cache write exception:', key, err);
      resolve();
    }
  });
}

export async function getCachedMetaMap(): Promise<Map<string, CachedMetaRecord>> {
  await flushPendingMetaWrites();
  const map = new Map<string, CachedMetaRecord>();
  const db = await openCacheDb();
  if (!db) return map;

  return new Promise<Map<string, CachedMetaRecord>>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).getAll();
      req.onsuccess = () => {
        const records = (req.result as CachedMetaRecord[] | undefined) ?? [];
        for (const rec of records) {
          if (rec && rec.sha1) {
            map.set(rec.sha1, rec);
          }
        }
        resolve(map);
      };
      req.onerror = () => resolve(map);
      tx.onabort = () => resolve(map);
    } catch {
      resolve(map);
    }
  });
}

export async function getCacheStats(): Promise<CacheStats> {
  await flushPendingMetaWrites();
  const empty: CacheStats = {
    fileCount: 0,
    totalBytes: 0,
    oldestSavedAt: null,
    newestSavedAt: null,
  };
  const db = await openCacheDb();
  if (!db) return empty;

  return new Promise<CacheStats>((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).getAll();
      req.onsuccess = () => {
        const records = (req.result as CachedMetaRecord[] | undefined) ?? [];
        if (records.length === 0) {
          resolve(empty);
          return;
        }
        let totalBytes = 0;
        let oldest = Number.POSITIVE_INFINITY;
        let newest = 0;
        for (const rec of records) {
          totalBytes += rec.size || 0;
          if (typeof rec.savedAt === 'number') {
            if (rec.savedAt < oldest) oldest = rec.savedAt;
            if (rec.savedAt > newest) newest = rec.savedAt;
          }
        }
        resolve({
          fileCount: records.length,
          totalBytes,
          oldestSavedAt: Number.isFinite(oldest) ? oldest : null,
          newestSavedAt: newest > 0 ? newest : null,
        });
      };
      req.onerror = () => resolve(empty);
    } catch {
      resolve(empty);
    }
  });
}

export async function clearCache(): Promise<void> {
  pendingMetaWrites.clear();
  if (metaFlushTimer !== null) {
    clearTimeout(metaFlushTimer);
    metaFlushTimer = null;
  }
  await opfsClearCache();
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve, reject) => {
    try {
      const tx = db.transaction([STORE_FILES, STORE_META], 'readwrite');
      tx.objectStore(STORE_FILES).clear();
      tx.objectStore(STORE_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear cache'));
      tx.onabort = () => reject(tx.error ?? new Error('Cache clear aborted'));
    } catch (err) {
      reject(err);
    }
  });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}
