/**
 * OPFS FileSystemSyncAccessHandle random-access VFS replacement for CheerpOS 5.0's
 * IndexedDB-backed `/files/` mount.
 *
 * Key properties:
 * - Only activates inside a Dedicated Worker where OPFS `createSyncAccessHandle()` is
 *   actually supported (verified by a live probe); falls back cleanly to CheerpOS's
 *   default IndexedDB `/files/` mount on Main Thread or unsupported browsers.
 * - True random-access 4KB-page writeback cache + bounded LRU pool of open
 *   `FileSystemSyncAccessHandle`s (default cap 28) so Minecraft `.mca` 4KB-sector
 *   reads/writes complete synchronously without stalling frames or hitting browser
 *   handle limits.
 * - One-time safe migration from CheerpOS's `cjFS_/files/` IndexedDB store into OPFS
 *   (marker written only after all files are copied & flushed; original IDB untouched).
 * - Exact CheerpOS 5.0 writable mount contract verified against `cheerpOS.js` v5.0:
 *   `mountOps`: statAsync, listAsync, makeFileData, createDirAsync, renameAsync,
 *               linkAsync, unlinkAsync
 *   `inodeOps`: readAsync (7 args), writeAsync (6 args), close (2 args)
 */

import {
  isDedicatedWorkerContext,
  isOpfsSupported,
  probeOpfsSyncAccessSupport,
  type DirectoryHandleWithEntries,
  type FileHandleWithSync,
  type SyncAccessHandleLike,
} from './opfs';

const DEFAULT_OPFS_VFS_ROOT_DIR = 'mineweb-vfs-files-v1';
const DATA_SUBDIR_NAME = 'root';
const MIGRATION_MARKER_NAME = 'migrated-v1.json';
const META_FILE_NAME = 'meta-v1.json';
const CHEERPOS_IDB_NAME = 'cjFS_/files/';
const CHEERPOS_IDB_STORE = 'files';

const PAGE_SIZE = 4096;
const PAGE_SHIFT = 12;
const DEFAULT_MAX_OPEN_HANDLES = 28;
const DEFAULT_FLUSH_INTERVAL_MS = 2000;
const MAX_CLEAN_PAGES = 1024; // 4 MiB clean page read cache
const MAX_DIRTY_PAGES = 4096; // 16 MiB soft writeback cap before eager writeback
const BULK_READ_UNCACHED_THRESHOLD_PAGES = 16; // > 64 KiB reads bypass clean cache
const COPY_BUFFER_SIZE = 64 * 1024;
const MAX_SYMLINK_DEPTH = 16;

// POSIX stat mode constants (matching CheerpJFileData constants in cheerpOS.js)
const S_IFDIR_FALLBACK = 0x4000;
const S_IFREG_FALLBACK = 0x8000;
const S_IFLNK_FALLBACK = 0xa000;
const S_IFSOCK_FALLBACK = 0xc000;
const S_IFMT_FALLBACK = 0xf000;

export interface UpgradeFilesMountOptions {
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
  /** Optional custom OPFS subdirectory name (defaults to 'mineweb-vfs-files-v1'). */
  opfsRootDirName?: string;
  /** Skip one-time migration from CheerpOS `cjFS_/files/` IndexedDB (defaults to `true` when a custom non-default `opfsRootDirName` is supplied, `false` otherwise). */
  skipIdbMigration?: boolean;
  /** Periodic writeback flush interval in ms (defaults to 2000; 0 disables timer). */
  flushIntervalMs?: number;
  /** Maximum simultaneously open SyncAccessHandles in the LRU pool (defaults to 28). */
  maxOpenHandles?: number;
  /** Internal test overrides (used only by Node.js unit tests). */
  _testOverrides?: OpfsVfsTestOverrides;
}

export interface OpfsVfsTestOverrides {
  getRootDirectory?: () => Promise<FileSystemDirectoryHandle>;
  indexedDB?: IDBFactory | null;
  forceWorkerContext?: boolean;
}

export interface UpgradeFilesMountResult {
  enabled: boolean;
  migratedFiles: number;
  reason?: string;
}

export interface OpfsFilesStats {
  enabled: boolean;
  openHandles: number;
  dirtyPages: number;
  reads: number;
  writes: number;
}

interface CheerpOSFileRef {
  parent?: unknown;
  fileLength?: number;
  permType?: number;
  inodeId?: number;
  uid?: number;
  gid?: number;
  lastModified?: number;
  targetPath?: string;
  exists?: number;
}

interface CheerpOSFileData {
  refCount: number;
  cacheRefCount: number;
  length: number;
  dirty: number;
  parent: CheerpOSWritableMount | null;
  path: string | null;
  inodeId: number;
  data: Uint8Array | null;
  chunks: unknown;
  mount: CheerpOSInodeOps | null;
  permType: number;
  uid: number;
  gid: number;
  lastModified: number;
  flags: number;
}

interface CheerpOSFileDataCtor {
  new (
    parent: unknown,
    path: string | null,
    len: number,
    inodeId: number,
    permType: number,
    lastModified: number,
    uid: number,
    gid: number,
  ): CheerpOSFileData;
  S_IFDIR: number;
  S_IFREG: number;
  S_IFLNK?: number;
  S_IFSOCK?: number;
  S_IFMT?: number;
}

type ByteBufferLike = Uint8Array | Int8Array | Record<number, number>;

interface CheerpOSMountOps {
  statAsync: (mp: CheerpOSWritableMount, path: string, fileRef: CheerpOSFileRef, cb: () => void) => void;
  listAsync: (mp: CheerpOSWritableMount, path: string, fileRef: string[], cb: () => void) => void;
  makeFileData: (
    mp: CheerpOSWritableMount,
    path: string,
    mode: string,
    uid: number,
    gid: number,
    cb: (fileData: CheerpOSFileData | null) => void,
  ) => void;
  createDirAsync: (
    mp: CheerpOSWritableMount,
    path: string,
    fileRef: CheerpOSFileRef,
    mode: number,
    uid: number,
    gid: number,
    cb: () => void,
  ) => void;
  renameAsync: (mp: CheerpOSWritableMount, srcPath: string, dstPath: string, cb: (ret: number) => void) => void;
  linkAsync: (mp: CheerpOSWritableMount, srcPath: string, dstPath: string, cb: (ret: number) => void) => void;
  unlinkAsync: (mp: CheerpOSWritableMount, path: string, cb: (ok: boolean) => void) => void;
}

interface CheerpOSInodeOps {
  readAsync: (
    fileData: CheerpOSFileData,
    fileOffset: number,
    buf: ByteBufferLike,
    off: number,
    len: number,
    flags: number,
    cb: (bytesRead: number) => void,
  ) => void;
  writeAsync: (
    fileData: CheerpOSFileData,
    fileOffset: number,
    buf: ByteBufferLike,
    off: number,
    len: number,
    cb: (bytesWritten: number) => void,
  ) => void;
  close: (fileData: CheerpOSFileData, cb: () => void) => void;
}

interface CheerpOSWritableMount {
  mountPoint: string;
  isSplit: boolean;
  devId?: number;
  mountOps: CheerpOSMountOps;
  inodeOps: CheerpOSInodeOps;
  fileCache: Record<string, number>;
  inodeCache: Array<CheerpOSFileData | undefined>;
  dbConnection?: IDBDatabase | null;
  dEntries?: Record<string, unknown>;
  clearCached: (fileName: string) => void;
  __minewebOpfsVfs?: OpfsVfsInstance;
}

interface CheerpOSGlobals {
  cheerpjFSMounts?: CheerpOSWritableMount[];
  CheerpJFileData?: CheerpOSFileDataCtor;
  cheerpOSWatchNotify?: (fullPath: string) => void;
}

interface VfsDirNode {
  kind: 'dir';
  path: string;
  inodeId: number;
  permType: number;
  uid: number;
  gid: number;
  lastModified: number;
  children: Set<string>;
  dirHandle: DirectoryHandleWithEntries;
}

interface VfsFileNode {
  kind: 'file';
  path: string;
  inodeId: number;
  permType: number;
  uid: number;
  gid: number;
  lastModified: number;
  size: number;
  diskValidSize: number;
  pendingTruncate: boolean;
  truncatedSize: number;
  fileHandle: FileHandleWithSync;
  dirtyPages: Map<number, Uint8Array>;
  cleanPages: Map<number, Uint8Array>;
  removed: boolean;
}

interface VfsSymlinkNode {
  kind: 'symlink';
  path: string;
  inodeId: number;
  permType: number;
  uid: number;
  gid: number;
  lastModified: number;
  target: string;
}

interface VfsSpecialNode {
  kind: 'special';
  path: string;
  inodeId: number;
  permType: number;
  uid: number;
  gid: number;
  lastModified: number;
}

type VfsNode = VfsDirNode | VfsFileNode | VfsSymlinkNode | VfsSpecialNode;

interface OpenHandleEntry {
  inodeId: number;
  node: VfsFileNode;
  sync: SyncAccessHandleLike;
  needsSyncFlush: boolean;
  pinned: number;
  closed: boolean;
}

interface PersistedMetaV1 {
  version: 1;
  symlinks: Record<string, string>;
  specials: Record<string, number>;
}

interface MigrationMarkerV1 {
  version: 1;
  migratedAt: number;
  migratedFiles: number;
  source: 'cjFS_/files/' | 'fresh';
}

interface CheerpOSIdbRecord {
  type?: string;
  contents?: unknown;
  inodeId?: number;
  permType?: number;
  uid?: number;
  gid?: number;
  lastModified?: number;
  refCount?: number;
}

let activeVfs: OpfsVfsInstance | null = null;

function nowSec(): number {
  return (Date.now() / 1000) | 0;
}

function normalizeRelPath(raw: string): string {
  if (!raw || raw === '/') return '';
  let p = raw.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) {
    p = p.slice(0, -1);
  }
  if (p === '/') return '';
  if (!p.startsWith('/')) {
    p = `/${p}`;
  }
  return p;
}

function normalizeRelativeTarget(parentPath: string, target: string): string {
  const combined = target.startsWith('/') ? target : `${parentPath}/${target}`;
  const parts = combined.split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
    } else {
      out.push(part);
    }
  }
  return out.length === 0 ? '' : `/${out.join('/')}`;
}

function splitParent(path: string): { parentPath: string; name: string } {
  const idx = path.lastIndexOf('/');
  if (idx <= 0) {
    return { parentPath: '', name: path.slice(1) };
  }
  return {
    parentPath: path.slice(0, idx),
    name: path.slice(idx + 1),
  };
}

function encodeSegment(name: string): string {
  // Fast path: 99.9% of Minecraft filenames contain none of %, \, or NUL.
  if (!name.includes('%') && !name.includes('\\') && !name.includes('\0')) {
    return name;
  }
  return name.replace(/%/g, '%25').replace(/\\/g, '%5C').replace(/\0/g, '%00');
}

function decodeSegment(encoded: string): string {
  if (!encoded.includes('%')) {
    return encoded;
  }
  return encoded.replace(/%00/gi, '\0').replace(/%5C/gi, '\\').replace(/%25/gi, '%');
}

function isByteTypedArray(buf: ByteBufferLike): buf is Uint8Array | Int8Array {
  return ArrayBuffer.isView(buf) && (buf as Uint8Array).BYTES_PER_ELEMENT === 1;
}

function getBufLength(buf: ByteBufferLike): number {
  if (ArrayBuffer.isView(buf)) return buf.byteLength;
  const maybeLen = (buf as { length?: unknown }).length;
  return typeof maybeLen === 'number' ? maybeLen : -1;
}

function copyToBuf(
  src: Uint8Array,
  srcOff: number,
  dst: ByteBufferLike,
  dstOff: number,
  len: number,
): void {
  if (len <= 0) return;
  const uDstOff = dstOff >>> 0;
  if (isByteTypedArray(dst)) {
    const dstView = new Uint8Array(dst.buffer, dst.byteOffset + uDstOff, len);
    dstView.set(src.subarray(srcOff, srcOff + len));
  } else {
    for (let i = 0; i < len; i++) {
      dst[uDstOff + i] = src[srcOff + i];
    }
  }
}

function fillZeroBuf(dst: ByteBufferLike, dstOff: number, len: number): void {
  if (len <= 0) return;
  const uDstOff = dstOff >>> 0;
  if (isByteTypedArray(dst)) {
    new Uint8Array(dst.buffer, dst.byteOffset + uDstOff, len).fill(0);
  } else {
    for (let i = 0; i < len; i++) {
      dst[uDstOff + i] = 0;
    }
  }
}

function copyFromBuf(
  src: ByteBufferLike,
  srcOff: number,
  dst: Uint8Array,
  dstOff: number,
  len: number,
): void {
  if (len <= 0) return;
  const uSrcOff = srcOff >>> 0;
  if (isByteTypedArray(src)) {
    const srcView = new Uint8Array(src.buffer, src.byteOffset + uSrcOff, len);
    dst.set(srcView, dstOff);
  } else {
    for (let i = 0; i < len; i++) {
      dst[dstOff + i] = src[uSrcOff + i] & 0xff;
    }
  }
}

function syncReadExact(sync: SyncAccessHandleLike, dst: Uint8Array, at: number): number {
  let total = 0;
  while (total < dst.byteLength) {
    const n = sync.read(total === 0 ? dst : dst.subarray(total), { at: at + total });
    if (n <= 0) break;
    total += n;
  }
  return total;
}

function syncWriteExact(sync: SyncAccessHandleLike, src: Uint8Array, at: number): number {
  let total = 0;
  while (total < src.byteLength) {
    const n = sync.write(total === 0 ? src : src.subarray(total), { at: at + total });
    if (n <= 0) break;
    total += n;
  }
  return total;
}

async function openSyncHandleWithRetry(handle: FileHandleWithSync): Promise<SyncAccessHandleLike> {
  if (typeof handle.createSyncAccessHandle !== 'function') {
    throw new Error('OPFS FileSystemFileHandle.createSyncAccessHandle is unavailable');
  }
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await handle.createSyncAccessHandle();
    } catch (err) {
      lastErr = err;
      const errName = err && typeof err === 'object' ? (err as { name?: string }).name : '';
      if (attempt < 2 && (errName === 'NoModificationAllowedError' || errName === 'InvalidStateError')) {
        await new Promise<void>((r) => globalThis.setTimeout(r, attempt === 0 ? 15 : 40));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function writeSmallOpfsFile(
  dir: DirectoryHandleWithEntries,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  const fh = (await dir.getFileHandle(name, { create: true })) as FileHandleWithSync;
  const sync = await openSyncHandleWithRetry(fh);
  try {
    sync.truncate(0);
    if (bytes.byteLength > 0) {
      syncWriteExact(sync, bytes, 0);
    }
    sync.flush();
  } finally {
    sync.close();
  }
}

async function readSmallOpfsText(
  dir: DirectoryHandleWithEntries,
  name: string,
): Promise<string | null> {
  try {
    const fh = (await dir.getFileHandle(name, { create: false })) as FileHandleWithSync;
    if (typeof fh.getFile === 'function') {
      const file = await fh.getFile();
      return await file.text();
    }
    const sync = await openSyncHandleWithRetry(fh);
    try {
      const size = sync.getSize();
      const buf = new Uint8Array(size);
      if (size > 0) syncReadExact(sync, buf, 0);
      return new TextDecoder().decode(buf);
    } finally {
      sync.close();
    }
  } catch {
    return null;
  }
}

async function iterateDirEntries(
  dir: DirectoryHandleWithEntries,
): Promise<Array<[string, FileSystemHandle]>> {
  const out: Array<[string, FileSystemHandle]> = [];
  if (typeof dir.entries === 'function') {
    for await (const entry of dir.entries()) {
      out.push(entry);
    }
    return out;
  }
  const maybeValues = (dir as unknown as { values?: () => AsyncIterableIterator<FileSystemHandle> }).values;
  if (typeof maybeValues === 'function') {
    for await (const handle of maybeValues.call(dir)) {
      out.push([handle.name, handle]);
    }
  }
  return out;
}

async function ensureNestedOpfsDir(
  rootDir: DirectoryHandleWithEntries,
  relPath: string,
): Promise<DirectoryHandleWithEntries> {
  const norm = normalizeRelPath(relPath);
  if (!norm) return rootDir;
  const parts = norm.slice(1).split('/').filter(Boolean);
  let cur = rootDir;
  for (const part of parts) {
    cur = (await cur.getDirectoryHandle(encodeSegment(part), { create: true })) as DirectoryHandleWithEntries;
  }
  return cur;
}

function toUint8ArrayBytes(contents: unknown): Uint8Array {
  if (!contents) return new Uint8Array(0);
  if (contents instanceof Uint8Array) return contents;
  if (contents instanceof ArrayBuffer) return new Uint8Array(contents);
  if (ArrayBuffer.isView(contents)) {
    return new Uint8Array(contents.buffer, contents.byteOffset, contents.byteLength);
  }
  return new Uint8Array(0);
}

/**
 * Safely read all records from CheerpOS's `cjFS_/files/` IndexedDB database without
 * creating a new empty DB if none exists.
 */
async function readCheerpOSIndexedDbSnapshot(
  idb: IDBFactory | null | undefined,
): Promise<Map<string | number, unknown> | null> {
  if (!idb) return null;

  try {
    if (typeof idb.databases === 'function') {
      const dbs = await idb.databases();
      const exists = dbs.some((d) => d && d.name === CHEERPOS_IDB_NAME);
      if (!exists) {
        return null;
      }
    }
  } catch {
    // Some environments reject `indexedDB.databases()`; fall through to safe open check.
  }

  return await new Promise<Map<string | number, unknown> | null>((resolve, reject) => {
    let settled = false;
    let newlyCreated = false;
    const finish = (val: Map<string | number, unknown> | null, err?: unknown): void => {
      if (settled) return;
      settled = true;
      if (err !== undefined) reject(err);
      else resolve(val);
    };

    let req: IDBOpenDBRequest;
    try {
      req = idb.open(CHEERPOS_IDB_NAME);
    } catch (err) {
      finish(null, err);
      return;
    }

    req.onupgradeneeded = (ev) => {
      // If oldVersion === 0, the database did not exist previously. Abort so we do not create an empty DB.
      if ((ev as IDBVersionChangeEvent).oldVersion === 0) {
        newlyCreated = true;
        try {
          req.transaction?.abort();
        } catch {
          // Some mock IDB implementations may not support abort inside onupgradeneeded.
        }
      }
    };

    req.onerror = () => {
      if (newlyCreated) {
        finish(null);
      } else {
        finish(null, req.error ?? new Error('Failed to open cjFS_/files/ IndexedDB'));
      }
    };

    req.onsuccess = () => {
      const db = req.result;
      if (newlyCreated || !db.objectStoreNames.contains(CHEERPOS_IDB_STORE)) {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish(null);
        return;
      }

      const records = new Map<string | number, unknown>();
      try {
        const tx = db.transaction(CHEERPOS_IDB_STORE, 'readonly');
        const store = tx.objectStore(CHEERPOS_IDB_STORE);
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const key = cursor.key;
            if (typeof key === 'string' || typeof key === 'number') {
              records.set(key, cursor.value);
            }
            cursor.continue();
          }
        };
        cursorReq.onerror = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          finish(null, cursorReq.error ?? new Error('Failed reading cjFS_/files/ cursor'));
        };
        tx.oncomplete = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          finish(records);
        };
        tx.onerror = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          finish(null, tx.error ?? new Error('cjFS_/files/ readonly transaction failed'));
        };
        tx.onabort = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          finish(null, tx.error ?? new Error('cjFS_/files/ readonly transaction aborted'));
        };
      } catch (err) {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish(null, err);
      }
    };
  });
}

async function migrateIndexedDbToOpfsIfNeeded(
  containerDir: DirectoryHandleWithEntries,
  dataRootDir: DirectoryHandleWithEntries,
  idb: IDBFactory | null | undefined,
  log: (level: 'info' | 'warn' | 'error', msg: string) => void,
): Promise<{ migratedFiles: number; source: 'already-migrated' | 'cjFS_/files/' | 'fresh' }> {
  const existingMarkerText = await readSmallOpfsText(containerDir, MIGRATION_MARKER_NAME);
  if (existingMarkerText) {
    try {
      const parsed = JSON.parse(existingMarkerText) as Partial<MigrationMarkerV1>;
      if (parsed && parsed.version === 1) {
        return { migratedFiles: 0, source: 'already-migrated' };
      }
    } catch {
      // Corrupt/incomplete marker -> re-run safe idempotent migration.
    }
  }

  const snapshot = await readCheerpOSIndexedDbSnapshot(idb);
  let migratedFiles = 0;
  let source: 'cjFS_/files/' | 'fresh' = 'fresh';

  if (snapshot && snapshot.size > 0) {
    source = 'cjFS_/files/';
    const meta: PersistedMetaV1 = { version: 1, symlinks: {}, specials: {} };
    let metaChanged = false;

    const existingMetaText = await readSmallOpfsText(containerDir, META_FILE_NAME);
    if (existingMetaText) {
      try {
        const parsed = JSON.parse(existingMetaText) as Partial<PersistedMetaV1>;
        if (parsed && parsed.version === 1) {
          if (parsed.symlinks) Object.assign(meta.symlinks, parsed.symlinks);
          if (parsed.specials) Object.assign(meta.specials, parsed.specials);
        }
      } catch {
        // Ignore invalid old meta file.
      }
    }

    // Collect all string path entries (excluding root "") and sort parents before children.
    const pathEntries: Array<[string, unknown]> = [];
    for (const [k, v] of snapshot.entries()) {
      if (typeof k === 'string' && k.startsWith('/') && k.length > 1) {
        pathEntries.push([normalizeRelPath(k), v]);
      }
    }
    pathEntries.sort((a, b) => {
      const depthA = a[0].split('/').length;
      const depthB = b[0].split('/').length;
      return depthA !== depthB ? depthA - depthB : a[0].localeCompare(b[0]);
    });

    for (const [path, rawVal] of pathEntries) {
      let rec: CheerpOSIdbRecord | undefined;
      if (typeof rawVal === 'number') {
        rec = snapshot.get(rawVal) as CheerpOSIdbRecord | undefined;
      } else if (rawVal && typeof rawVal === 'object') {
        rec = rawVal as CheerpOSIdbRecord;
      }
      if (!rec || !rec.type) continue;

      if (rec.type === 'dir') {
        await ensureNestedOpfsDir(dataRootDir, path);
      } else if (rec.type === 'file') {
        const { parentPath, name } = splitParent(path);
        const parentDir = await ensureNestedOpfsDir(dataRootDir, parentPath);
        const bytes = toUint8ArrayBytes(rec.contents);
        await writeSmallOpfsFile(parentDir, encodeSegment(name), bytes);
        migratedFiles++;
      } else if (rec.type === 'symlink') {
        const { parentPath } = splitParent(path);
        if (parentPath) {
          await ensureNestedOpfsDir(dataRootDir, parentPath);
        }
        meta.symlinks[path] = typeof rec.contents === 'string' ? rec.contents : '';
        metaChanged = true;
        migratedFiles++;
      } else if (rec.type === 'special' || rec.type === 's') {
        const { parentPath } = splitParent(path);
        if (parentPath) {
          await ensureNestedOpfsDir(dataRootDir, parentPath);
        }
        meta.specials[path] = typeof rec.permType === 'number' ? rec.permType : S_IFSOCK_FALLBACK | 0o666;
        metaChanged = true;
      }
    }

    if (metaChanged) {
      await writeSmallOpfsFile(
        containerDir,
        META_FILE_NAME,
        new TextEncoder().encode(JSON.stringify(meta)),
      );
    }

    if (migratedFiles > 0) {
      log('info', `[OPFS VFS] Migrated ${migratedFiles} file(s) from IndexedDB (cjFS_/files/) to OPFS.`);
    }
  }

  // Ensure standard CheerpJ default directories exist.
  await ensureNestedOpfsDir(dataRootDir, '/downloads');
  await ensureNestedOpfsDir(dataRootDir, '/uploads');

  // Write migration marker ONLY after every migrated file has been flushed to OPFS.
  const marker: MigrationMarkerV1 = {
    version: 1,
    migratedAt: Date.now(),
    migratedFiles,
    source,
  };
  await writeSmallOpfsFile(
    containerDir,
    MIGRATION_MARKER_NAME,
    new TextEncoder().encode(JSON.stringify(marker)),
  );

  return { migratedFiles, source };
}

class OpfsVfsInstance {
  private readonly containerDir: DirectoryHandleWithEntries;
  private readonly FileDataCtor: CheerpOSFileDataCtor;
  private readonly mount: CheerpOSWritableMount;
  private readonly maxOpenHandles: number;
  private readonly flushIntervalMs: number;
  private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void;

  private readonly S_IFDIR: number;
  private readonly S_IFREG: number;
  private readonly S_IFLNK: number;
  private readonly S_IFSOCK: number;
  private readonly S_IFMT: number;

  private nextInodeId = 2;
  private readonly nodes = new Map<string, VfsNode>();
  private readonly nodesByInode = new Map<number, VfsNode>();

  // LRU pool of open FileSystemSyncAccessHandles (oldest first, newest last)
  private readonly openHandles = new Map<number, OpenHandleEntry>();
  private readonly openingHandles = new Map<number, Promise<OpenHandleEntry>>();

  // Bounded clean page LRU index (key: `${inodeId}:${pageIndex}`)
  private readonly cleanPageLru = new Map<string, { node: VfsFileNode; pageIndex: number }>();

  // Global counters for stats & backpressure
  private totalDirtyPages = 0;
  private readsCount = 0;
  private writesCount = 0;

  // Periodic flush & structural op serialization
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushInFlight: Promise<void> | null = null;
  private structuralTail: Promise<void> = Promise.resolve();
  private metaDirty = false;
  private bulkScratch = new Uint8Array(COPY_BUFFER_SIZE);

  constructor(params: {
    containerDir: DirectoryHandleWithEntries;
    dataRootDir: DirectoryHandleWithEntries;
    FileDataCtor: CheerpOSFileDataCtor;
    mount: CheerpOSWritableMount;
    maxOpenHandles: number;
    flushIntervalMs: number;
    log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  }) {
    this.containerDir = params.containerDir;
    this.FileDataCtor = params.FileDataCtor;
    this.mount = params.mount;
    this.maxOpenHandles = params.maxOpenHandles;
    this.flushIntervalMs = params.flushIntervalMs;
    this.log = params.log;

    this.S_IFDIR = params.FileDataCtor.S_IFDIR ?? S_IFDIR_FALLBACK;
    this.S_IFREG = params.FileDataCtor.S_IFREG ?? S_IFREG_FALLBACK;
    this.S_IFLNK = params.FileDataCtor.S_IFLNK ?? S_IFLNK_FALLBACK;
    this.S_IFSOCK = params.FileDataCtor.S_IFSOCK ?? S_IFSOCK_FALLBACK;
    this.S_IFMT = params.FileDataCtor.S_IFMT ?? S_IFMT_FALLBACK;

    const rootNode: VfsDirNode = {
      kind: 'dir',
      path: '',
      inodeId: 1,
      permType: this.S_IFDIR | 0o777,
      uid: 0,
      gid: 0,
      lastModified: nowSec(),
      children: new Set<string>(),
      dirHandle: params.dataRootDir,
    };
    this.nodes.set('', rootNode);
    this.nodesByInode.set(1, rootNode);
  }

  private allocInodeId(): number {
    const id = this.nextInodeId | 0;
    this.nextInodeId = (this.nextInodeId + 1) | 0;
    return id;
  }

  async scanInitialTree(): Promise<void> {
    const rootNode = this.nodes.get('') as VfsDirNode;
    const walkDir = async (dirNode: VfsDirNode): Promise<void> => {
      const entries = await iterateDirEntries(dirNode.dirHandle);
      for (const [rawName, handle] of entries) {
        const name = decodeSegment(rawName);
        const childPath = dirNode.path ? `${dirNode.path}/${name}` : `/${name}`;
        dirNode.children.add(name);

        if (handle.kind === 'directory') {
          const childDir: VfsDirNode = {
            kind: 'dir',
            path: childPath,
            inodeId: this.allocInodeId(),
            permType: this.S_IFDIR | 0o777,
            uid: 0,
            gid: 0,
            lastModified: nowSec(),
            children: new Set<string>(),
            dirHandle: handle as DirectoryHandleWithEntries,
          };
          this.nodes.set(childPath, childDir);
          this.nodesByInode.set(childDir.inodeId, childDir);
          await walkDir(childDir);
        } else if (handle.kind === 'file') {
          const fh = handle as FileHandleWithSync;
          let size = 0;
          let mtime = nowSec();
          if (typeof fh.getFile === 'function') {
            try {
              const f = await fh.getFile();
              size = f.size | 0;
              if (typeof f.lastModified === 'number' && f.lastModified > 0) {
                mtime = (f.lastModified / 1000) | 0;
              }
            } catch {
              // Fall back to sync handle size probe below.
              const sync = await openSyncHandleWithRetry(fh);
              try {
                size = sync.getSize() | 0;
              } finally {
                sync.close();
              }
            }
          } else {
            const sync = await openSyncHandleWithRetry(fh);
            try {
              size = sync.getSize() | 0;
            } finally {
              sync.close();
            }
          }

          const fileNode: VfsFileNode = {
            kind: 'file',
            path: childPath,
            inodeId: this.allocInodeId(),
            permType: this.S_IFREG | 0o666,
            uid: 0,
            gid: 0,
            lastModified: mtime,
            size,
            diskValidSize: size,
            pendingTruncate: false,
            truncatedSize: size,
            fileHandle: fh,
            dirtyPages: new Map<number, Uint8Array>(),
            cleanPages: new Map<number, Uint8Array>(),
            removed: false,
          };
          this.nodes.set(childPath, fileNode);
          this.nodesByInode.set(fileNode.inodeId, fileNode);
        }
      }
    };

    await walkDir(rootNode);

    // Load persisted symlinks / specials metadata if present.
    const metaText = await readSmallOpfsText(this.containerDir, META_FILE_NAME);
    if (metaText) {
      try {
        const parsed = JSON.parse(metaText) as Partial<PersistedMetaV1>;
        if (parsed && parsed.version === 1) {
          if (parsed.symlinks) {
            for (const [rawPath, target] of Object.entries(parsed.symlinks)) {
              const p = normalizeRelPath(rawPath);
              if (!p || this.nodes.has(p)) continue;
              const { parentPath, name } = splitParent(p);
              const parent = this.nodes.get(parentPath);
              if (!parent || parent.kind !== 'dir') continue;
              const symNode: VfsSymlinkNode = {
                kind: 'symlink',
                path: p,
                inodeId: this.allocInodeId(),
                permType: this.S_IFLNK | 0o666,
                uid: 0,
                gid: 0,
                lastModified: nowSec(),
                target,
              };
              parent.children.add(name);
              this.nodes.set(p, symNode);
              this.nodesByInode.set(symNode.inodeId, symNode);
            }
          }
          if (parsed.specials) {
            for (const [rawPath, permType] of Object.entries(parsed.specials)) {
              const p = normalizeRelPath(rawPath);
              if (!p || this.nodes.has(p)) continue;
              const { parentPath, name } = splitParent(p);
              const parent = this.nodes.get(parentPath);
              if (!parent || parent.kind !== 'dir') continue;
              const spNode: VfsSpecialNode = {
                kind: 'special',
                path: p,
                inodeId: this.allocInodeId(),
                permType: typeof permType === 'number' ? permType : this.S_IFSOCK | 0o666,
                uid: 0,
                gid: 0,
                lastModified: nowSec(),
              };
              parent.children.add(name);
              this.nodes.set(p, spNode);
              this.nodesByInode.set(spNode.inodeId, spNode);
            }
          }
        }
      } catch {
        // Ignore corrupt sidecar metadata.
      }
    }
  }

  private runStructural<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.structuralTail.then(fn, fn);
    this.structuralTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  getStats(): OpfsFilesStats {
    return {
      enabled: true,
      openHandles: this.openHandles.size,
      dirtyPages: this.totalDirtyPages,
      reads: this.readsCount,
      writes: this.writesCount,
    };
  }

  // ---- Clean & Dirty Page Cache Helpers ----

  private cleanKey(inodeId: number, pageIndex: number): string {
    return `${inodeId}:${pageIndex}`;
  }

  private putCleanPage(node: VfsFileNode, pageIndex: number, data: Uint8Array): void {
    const key = this.cleanKey(node.inodeId, pageIndex);
    if (this.cleanPageLru.has(key)) {
      this.cleanPageLru.delete(key);
    } else if (this.cleanPageLru.size >= MAX_CLEAN_PAGES) {
      const oldestKey = this.cleanPageLru.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.cleanPageLru.get(oldestKey)!;
        this.cleanPageLru.delete(oldestKey);
        oldest.node.cleanPages.delete(oldest.pageIndex);
      }
    }
    node.cleanPages.set(pageIndex, data);
    this.cleanPageLru.set(key, { node, pageIndex });
  }

  private touchCleanPage(node: VfsFileNode, pageIndex: number): Uint8Array | undefined {
    const buf = node.cleanPages.get(pageIndex);
    if (!buf) return undefined;
    const key = this.cleanKey(node.inodeId, pageIndex);
    if (this.cleanPageLru.has(key)) {
      this.cleanPageLru.delete(key);
      this.cleanPageLru.set(key, { node, pageIndex });
    }
    return buf;
  }

  private removeCleanPage(node: VfsFileNode, pageIndex: number): void {
    if (node.cleanPages.delete(pageIndex)) {
      this.cleanPageLru.delete(this.cleanKey(node.inodeId, pageIndex));
    }
  }

  private clearAllCleanPages(node: VfsFileNode): void {
    for (const pageIndex of node.cleanPages.keys()) {
      this.cleanPageLru.delete(this.cleanKey(node.inodeId, pageIndex));
    }
    node.cleanPages.clear();
  }

  private setDirtyPage(node: VfsFileNode, pageIndex: number, data: Uint8Array): void {
    if (!node.dirtyPages.has(pageIndex)) {
      this.totalDirtyPages++;
    }
    this.removeCleanPage(node, pageIndex);
    node.dirtyPages.set(pageIndex, data);
  }

  private clearAllDirtyPages(node: VfsFileNode): void {
    if (node.dirtyPages.size > 0) {
      this.totalDirtyPages = Math.max(0, this.totalDirtyPages - node.dirtyPages.size);
      node.dirtyPages.clear();
    }
  }

  private nodeNeedsFlush(node: VfsFileNode): boolean {
    return node.dirtyPages.size > 0 || node.pendingTruncate || node.diskValidSize !== node.size;
  }

  private truncateNode(node: VfsFileNode, newSize: number): void {
    const target = Math.max(0, newSize | 0);
    const hadPendingTruncate = node.pendingTruncate;
    const prevTruncatedSize = node.truncatedSize;

    node.size = target;
    node.lastModified = nowSec();
    if (target < node.diskValidSize) {
      node.diskValidSize = target;
    }
    if (!hadPendingTruncate || target < prevTruncatedSize) {
      node.truncatedSize = target;
    }
    node.pendingTruncate = true;

    const cutoffPage = target >>> PAGE_SHIFT;
    const cutoffOff = target & (PAGE_SIZE - 1);

    for (const [pageIdx, pageBuf] of Array.from(node.dirtyPages.entries())) {
      if (pageIdx > cutoffPage || (pageIdx === cutoffPage && cutoffOff === 0)) {
        node.dirtyPages.delete(pageIdx);
        this.totalDirtyPages = Math.max(0, this.totalDirtyPages - 1);
      } else if (pageIdx === cutoffPage && cutoffOff > 0) {
        pageBuf.fill(0, cutoffOff);
      }
    }

    for (const [pageIdx, pageBuf] of Array.from(node.cleanPages.entries())) {
      if (pageIdx > cutoffPage || (pageIdx === cutoffPage && cutoffOff === 0)) {
        this.removeCleanPage(node, pageIdx);
      } else if (pageIdx === cutoffPage && cutoffOff > 0) {
        pageBuf.fill(0, cutoffOff);
      }
    }

    const open = this.openHandles.get(node.inodeId);
    if (open && !open.closed) {
      try {
        if (hadPendingTruncate && prevTruncatedSize < target) {
          // Apply deferred smaller truncation first so stale bytes in [prevTruncatedSize..target) are wiped.
          open.sync.truncate(prevTruncatedSize);
        }
        open.sync.truncate(target);
        node.pendingTruncate = false;
        node.truncatedSize = target;
        node.diskValidSize = target;
        open.needsSyncFlush = true;
      } catch {
        // Leave pendingTruncate = true so flush retries cleanly.
      }
    }

    this.scheduleIdleFlush();
  }

  // ---- LRU SyncAccessHandle Pool ----

  private getOpenHandleSync(node: VfsFileNode): OpenHandleEntry | null {
    const entry = this.openHandles.get(node.inodeId);
    if (!entry || entry.closed) return null;
    // Touch MRU position
    this.openHandles.delete(node.inodeId);
    this.openHandles.set(node.inodeId, entry);
    return entry;
  }

  private closeEntrySync(entry: OpenHandleEntry, flushBeforeClose: boolean): void {
    if (this.openHandles.get(entry.inodeId) === entry) {
      this.openHandles.delete(entry.inodeId);
    }
    if (entry.closed) return;
    try {
      if (flushBeforeClose && !entry.node.removed) {
        this.flushNodeToSyncHandle(entry, /*doSyncFlush*/ true);
      }
    } catch (err) {
      this.log('warn', `[OPFS VFS] Flush failed while closing handle for ${entry.node.path}: ${String(err)}`);
    } finally {
      entry.closed = true;
      try {
        entry.sync.close();
      } catch {
        // ignore close errors
      }
    }
  }

  private flushNodeToSyncHandle(entry: OpenHandleEntry, doSyncFlush: boolean): void {
    const { node, sync } = entry;
    let wroteSomething = false;

    if (node.pendingTruncate) {
      sync.truncate(node.truncatedSize);
      node.pendingTruncate = false;
      wroteSomething = true;
    }

    if (node.dirtyPages.size > 0) {
      const pageIndices = Array.from(node.dirtyPages.keys()).sort((a, b) => a - b);
      for (const pageIdx of pageIndices) {
        const pageBuf = node.dirtyPages.get(pageIdx);
        if (!pageBuf) continue;
        const pageStart = pageIdx * PAGE_SIZE;
        if (pageStart < node.size) {
          const writeLen = Math.min(PAGE_SIZE, node.size - pageStart);
          if (writeLen > 0) {
            syncWriteExact(sync, writeLen === PAGE_SIZE ? pageBuf : pageBuf.subarray(0, writeLen), pageStart);
            wroteSomething = true;
          }
        }
        node.dirtyPages.delete(pageIdx);
        this.totalDirtyPages = Math.max(0, this.totalDirtyPages - 1);
        // Promote flushed page into clean cache (capped) so subsequent reads stay fast.
        if (pageStart < node.size) {
          this.putCleanPage(node, pageIdx, pageBuf);
        }
      }
    }

    if (wroteSomething || node.diskValidSize !== node.size) {
      const curDiskSize = sync.getSize();
      if (curDiskSize !== node.size) {
        sync.truncate(node.size);
        wroteSomething = true;
      }
      node.diskValidSize = node.size;
      node.truncatedSize = node.size;
    }

    if (wroteSomething) {
      entry.needsSyncFlush = true;
    }

    if (doSyncFlush && entry.needsSyncFlush) {
      sync.flush();
      entry.needsSyncFlush = false;
    }
  }

  private evictOneLruHandleSync(): boolean {
    for (const entry of this.openHandles.values()) {
      if (entry.pinned > 0) continue;
      // Remove immediately before flushing/closing (atomic, zero awaits).
      this.closeEntrySync(entry, /*flushBeforeClose*/ true);
      return true;
    }
    return false;
  }

  private ensureFreeHandleSlotsSync(needed: number): void {
    while (this.openHandles.size + this.openingHandles.size + needed > this.maxOpenHandles) {
      if (!this.evictOneLruHandleSync()) break;
    }
  }

  private async acquireHandleAsync(node: VfsFileNode): Promise<OpenHandleEntry> {
    const existing = this.getOpenHandleSync(node);
    if (existing) return existing;

    const inFlight = this.openingHandles.get(node.inodeId);
    if (inFlight) return inFlight;

    const promise = (async (): Promise<OpenHandleEntry> => {
      try {
        if (node.removed) {
          throw Object.assign(new Error(`File removed: ${node.path}`), { name: 'NotFoundError' });
        }
        this.ensureFreeHandleSlotsSync(1);
        const sync = await openSyncHandleWithRetry(node.fileHandle);
        if (node.removed) {
          try {
            sync.close();
          } catch {
            // ignore
          }
          throw Object.assign(new Error(`File removed during open: ${node.path}`), {
            name: 'NotFoundError',
          });
        }
        const entry: OpenHandleEntry = {
          inodeId: node.inodeId,
          node,
          sync,
          needsSyncFlush: false,
          pinned: 0,
          closed: false,
        };
        // Ensure capacity after await in case concurrent opens completed.
        while (this.openHandles.size >= this.maxOpenHandles) {
          if (!this.evictOneLruHandleSync()) break;
        }
        this.openHandles.set(node.inodeId, entry);
        return entry;
      } finally {
        this.openingHandles.delete(node.inodeId);
      }
    })();

    this.openingHandles.set(node.inodeId, promise);
    return promise;
  }

  private async withHandleAsync<T>(
    node: VfsFileNode,
    fn: (entry: OpenHandleEntry) => T,
  ): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (node.removed) {
        throw Object.assign(new Error(`File removed: ${node.path}`), { name: 'NotFoundError' });
      }
      const entry = await this.acquireHandleAsync(node);
      if (node.removed) {
        throw Object.assign(new Error(`File removed: ${node.path}`), { name: 'NotFoundError' });
      }
      if (entry.closed) {
        // Evicted or closed between acquireHandleAsync() resolution and continuation; re-acquire.
        continue;
      }
      entry.pinned++;
      try {
        return fn(entry);
      } finally {
        entry.pinned--;
      }
    }
    throw new Error(`Unable to acquire live SyncAccessHandle for ${node.path}`);
  }

  private async closeHandleForNode(node: VfsFileNode, flushBeforeClose: boolean): Promise<void> {
    const inFlight = this.openingHandles.get(node.inodeId);
    if (inFlight) {
      try {
        await inFlight;
      } catch {
        // ignore failed open
      }
    }

    const entry = this.openHandles.get(node.inodeId);
    if (entry) {
      this.closeEntrySync(entry, flushBeforeClose);
    } else if (flushBeforeClose && !node.removed && this.nodeNeedsFlush(node)) {
      await this.withHandleAsync(node, (opened) => {
        this.closeEntrySync(opened, /*flushBeforeClose*/ true);
      });
    }
  }

  // ---- Periodic & Explicit Writeback Flushing ----

  private scheduleIdleFlush(): void {
    if (this.flushIntervalMs <= 0) return;
    if (this.flushTimer !== null) return;
    this.flushTimer = globalThis.setTimeout(() => {
      this.flushTimer = null;
      void this.flushAll(/*closeHandles*/ false);
    }, this.flushIntervalMs);
  }

  private cancelIdleFlush(): void {
    if (this.flushTimer !== null) {
      globalThis.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private hasAnyDirtyOrUnflushedWork(): boolean {
    if (this.totalDirtyPages > 0 || this.metaDirty) return true;
    for (const entry of this.openHandles.values()) {
      if (!entry.closed && (entry.needsSyncFlush || this.nodeNeedsFlush(entry.node))) return true;
    }
    for (const node of this.nodes.values()) {
      if (node.kind === 'file' && !node.removed && this.nodeNeedsFlush(node)) {
        return true;
      }
    }
    return false;
  }

  private enforceDirtyMemoryCap(): void {
    if (this.totalDirtyPages < MAX_DIRTY_PAGES) return;
    // Fast synchronous drain of dirty pages for files whose SyncAccessHandle is already open.
    for (const entry of this.openHandles.values()) {
      if (entry.closed || entry.node.removed) continue;
      if (this.nodeNeedsFlush(entry.node)) {
        try {
          this.flushNodeToSyncHandle(entry, /*doSyncFlush*/ false);
        } catch (err) {
          this.log('warn', `[OPFS VFS] Dirty cache drain error on ${entry.node.path}: ${String(err)}`);
        }
        if (this.totalDirtyPages < (MAX_DIRTY_PAGES >> 1)) {
          return;
        }
      }
    }
    if (this.totalDirtyPages >= MAX_DIRTY_PAGES) {
      void this.flushAll(/*closeHandles*/ false);
    }
  }

  private async persistMetaIfDirty(): Promise<void> {
    if (!this.metaDirty) return;
    const meta: PersistedMetaV1 = { version: 1, symlinks: {}, specials: {} };
    for (const node of this.nodes.values()) {
      if (node.kind === 'symlink') {
        meta.symlinks[node.path] = node.target;
      } else if (node.kind === 'special') {
        meta.specials[node.path] = node.permType;
      }
    }
    this.ensureFreeHandleSlotsSync(1);
    await writeSmallOpfsFile(
      this.containerDir,
      META_FILE_NAME,
      new TextEncoder().encode(JSON.stringify(meta)),
    );
    this.metaDirty = false;
  }

  async flushAll(closeHandles: boolean): Promise<void> {
    this.cancelIdleFlush();
    if (this.flushInFlight) {
      await this.flushInFlight;
      if (!closeHandles && !this.hasAnyDirtyOrUnflushedWork()) {
        return;
      }
      if (closeHandles && this.openHandles.size === 0 && !this.hasAnyDirtyOrUnflushedWork()) {
        return;
      }
    }

    const doFlush = this.runStructural(async () => {
      // Wait for any in-flight handle opens first.
      if (this.openingHandles.size > 0) {
        await Promise.allSettled(Array.from(this.openingHandles.values()));
      }

      // 1. Flush all currently open handles.
      for (const entry of Array.from(this.openHandles.values())) {
        if (entry.closed || entry.node.removed) continue;
        if (this.nodeNeedsFlush(entry.node) || entry.needsSyncFlush) {
          try {
            this.flushNodeToSyncHandle(entry, /*doSyncFlush*/ true);
          } catch (err) {
            this.log('warn', `[OPFS VFS] Flush error on ${entry.node.path}: ${String(err)}`);
          }
        }
      }

      // 2. Flush any dirty / truncated / size-extended files whose handles were previously evicted.
      for (const node of Array.from(this.nodes.values())) {
        if (node.kind !== 'file' || node.removed) continue;
        if (!this.nodeNeedsFlush(node)) continue;
        try {
          await this.withHandleAsync(node, (entry) => {
            this.flushNodeToSyncHandle(entry, /*doSyncFlush*/ true);
          });
        } catch (err) {
          this.log('warn', `[OPFS VFS] Deferred flush error on ${node.path}: ${String(err)}`);
        }
      }

      // 3. Persist symlink/special sidecar metadata if dirty.
      try {
        await this.persistMetaIfDirty();
      } catch (err) {
        this.log('warn', `[OPFS VFS] Metadata flush error: ${String(err)}`);
      }

      // 4. On explicit shutdown flush, release all open SyncAccessHandles cleanly.
      if (closeHandles) {
        for (const entry of Array.from(this.openHandles.values())) {
          this.closeEntrySync(entry, /*flushBeforeClose*/ true);
        }
      }
    });

    this.flushInFlight = doFlush;
    try {
      await doFlush;
    } finally {
      if (this.flushInFlight === doFlush) {
        this.flushInFlight = null;
      }
      if (!closeHandles && this.hasAnyDirtyOrUnflushedWork()) {
        this.scheduleIdleFlush();
      }
    }
  }

  // ---- Symlink Resolution ----

  private resolveSymlinks(rawPath: string): { path: string; node: VfsNode | undefined } {
    let curPath = normalizeRelPath(rawPath);
    for (let hop = 0; hop < MAX_SYMLINK_DEPTH; hop++) {
      const node = this.nodes.get(curPath);
      if (!node || node.kind !== 'symlink') {
        return { path: curPath, node };
      }
      const { parentPath } = splitParent(curPath);
      curPath = normalizeRelativeTarget(parentPath, node.target);
    }
    // Symlink cycle / ELOOP: return empty path so write-open fails with null instead of clobbering.
    return { path: '', node: undefined };
  }

  // ---- CheerpJFileData Construction & Cached Truncate Hook ----

  private createCheerpFileData(node: VfsNode, pathForFd: string): CheerpOSFileData {
    const len = node.kind === 'file' ? node.size | 0 : 0;
    const fd = new this.FileDataCtor(
      this.mount,
      pathForFd,
      len,
      node.inodeId | 0,
      node.permType | 0,
      node.lastModified | 0,
      node.uid | 0,
      node.gid | 0,
    );
    fd.mount = this.mount.inodeOps;

    if (node.kind === 'file') {
      // Intercept cheerpOSOpenMain's cached-file truncation:
      //   else if (mode == "w") { fileData.dirty = 1; fileData.chunks = []; fileData.length = 0; }
      let storedChunks: unknown = null;
      Object.defineProperty(fd, 'chunks', {
        configurable: true,
        enumerable: true,
        get: () => storedChunks,
        set: (val: unknown) => {
          if (Array.isArray(val) && val.length === 0) {
            storedChunks = null;
            this.truncateNode(node, 0);
            return;
          }
          storedChunks = val;
        },
      });
      // Keep fileData.length live with node.size and catch direct truncation/extension assignments.
      Object.defineProperty(fd, 'length', {
        configurable: true,
        enumerable: true,
        get: () => node.size | 0,
        set: (val: number) => {
          const nextLen = Math.max(0, val | 0);
          if (nextLen < node.size) {
            this.truncateNode(node, nextLen);
          } else if (nextLen > node.size) {
            node.size = nextLen;
            node.lastModified = nowSec();
            fd.dirty = 1;
            this.scheduleIdleFlush();
          }
        },
      });
    }

    return fd;
  }

  // ---- Read & Write Core ----

  private performRead(
    node: VfsFileNode,
    entry: OpenHandleEntry | null,
    fileOffset: number,
    buf: ByteBufferLike,
    off: number,
    toRead: number,
  ): number {
    const startPage = fileOffset >>> PAGE_SHIFT;
    const endPage = (fileOffset + toRead - 1) >>> PAGE_SHIFT;
    const spanPages = endPage - startPage + 1;
    const bypassCleanCache = spanPages > BULK_READ_UNCACHED_THRESHOLD_PAGES;

    let copied = 0;
    let curPage = startPage;
    while (curPage <= endPage) {
      const pageStart = curPage * PAGE_SIZE;
      const inPageOff = curPage === startPage ? fileOffset - pageStart : 0;
      const pageCopyLen = Math.min(PAGE_SIZE - inPageOff, toRead - copied);

      const dirtyBuf = node.dirtyPages.get(curPage);
      if (dirtyBuf) {
        copyToBuf(dirtyBuf, inPageOff, buf, off + copied, pageCopyLen);
        copied += pageCopyLen;
        curPage++;
        continue;
      }

      const cleanBuf = this.touchCleanPage(node, curPage);
      if (cleanBuf) {
        copyToBuf(cleanBuf, inPageOff, buf, off + copied, pageCopyLen);
        copied += pageCopyLen;
        curPage++;
        continue;
      }

      if (pageStart >= node.diskValidSize) {
        fillZeroBuf(buf, off + copied, pageCopyLen);
        copied += pageCopyLen;
        curPage++;
        continue;
      }

      if (!entry) {
        // Should never happen because caller ensures entry is open when disk read is needed.
        fillZeroBuf(buf, off + copied, pageCopyLen);
        copied += pageCopyLen;
        curPage++;
        continue;
      }

      if (bypassCleanCache) {
        // Coalesce contiguous uncached on-disk pages into larger direct sync.read() calls.
        let runEndPage = curPage;
        while (
          runEndPage + 1 <= endPage &&
          !node.dirtyPages.has(runEndPage + 1) &&
          !node.cleanPages.has(runEndPage + 1) &&
          (runEndPage + 1) * PAGE_SIZE < node.diskValidSize
        ) {
          runEndPage++;
        }
        const runStartByte = pageStart + inPageOff;
        const runLastByteExclusive = Math.min(
          fileOffset + toRead,
          (runEndPage + 1) * PAGE_SIZE,
        );
        let remaining = runLastByteExclusive - runStartByte;
        let diskPos = runStartByte;
        while (remaining > 0) {
          const validAvail = Math.max(0, node.diskValidSize - diskPos);
          if (validAvail === 0) {
            fillZeroBuf(buf, off + copied, remaining);
            copied += remaining;
            diskPos += remaining;
            remaining = 0;
            break;
          }
          const chunk = Math.min(remaining, validAvail, this.bulkScratch.byteLength);
          const scratchSlice = this.bulkScratch.subarray(0, chunk);
          const actuallyRead = syncReadExact(entry.sync, scratchSlice, diskPos);
          if (actuallyRead > 0) {
            copyToBuf(scratchSlice, 0, buf, off + copied, actuallyRead);
          }
          if (actuallyRead < chunk) {
            fillZeroBuf(buf, off + copied + actuallyRead, chunk - actuallyRead);
          }
          copied += chunk;
          diskPos += chunk;
          remaining -= chunk;
        }
        curPage = runEndPage + 1;
        continue;
      }

      // Load full 4KB page into clean page cache for fast repeated random reads (.mca sectors/headers).
      const pageBuf = new Uint8Array(PAGE_SIZE);
      const validInPage = Math.min(PAGE_SIZE, node.diskValidSize - pageStart);
      if (validInPage > 0) {
        syncReadExact(entry.sync, pageBuf.subarray(0, validInPage), pageStart);
      }
      this.putCleanPage(node, curPage, pageBuf);
      copyToBuf(pageBuf, inPageOff, buf, off + copied, pageCopyLen);
      copied += pageCopyLen;
      curPage++;
    }

    this.readsCount++;
    return copied;
  }

  private writeNeedsDiskRead(node: VfsFileNode, fileOffset: number, len: number): boolean {
    const startPage = fileOffset >>> PAGE_SHIFT;
    const endPage = (fileOffset + len - 1) >>> PAGE_SHIFT;
    const checkPage = (pageIdx: number, inPageOff: number, writeLen: number): boolean => {
      if (node.dirtyPages.has(pageIdx) || node.cleanPages.has(pageIdx)) return false;
      const pageStart = pageIdx * PAGE_SIZE;
      if (pageStart >= node.diskValidSize) return false;
      const validDiskBytes = Math.min(PAGE_SIZE, node.diskValidSize - pageStart);
      return !(inPageOff === 0 && writeLen >= validDiskBytes);
    };

    const firstInPageOff = fileOffset - startPage * PAGE_SIZE;
    const firstWriteLen = Math.min(PAGE_SIZE - firstInPageOff, len);
    if (checkPage(startPage, firstInPageOff, firstWriteLen)) {
      return true;
    }

    if (endPage > startPage) {
      const lastPageStart = endPage * PAGE_SIZE;
      const lastWriteLen = fileOffset + len - lastPageStart;
      if (checkPage(endPage, 0, lastWriteLen)) {
        return true;
      }
    }
    return false;
  }

  private performWrite(
    fileData: CheerpOSFileData,
    node: VfsFileNode,
    entry: OpenHandleEntry | null,
    fileOffset: number,
    buf: ByteBufferLike,
    off: number,
    len: number,
  ): number {
    let written = 0;
    let curOffset = fileOffset;

    while (written < len) {
      const pageIdx = curOffset >>> PAGE_SHIFT;
      const pageStart = pageIdx * PAGE_SIZE;
      const inPageOff = curOffset - pageStart;
      const chunkLen = Math.min(PAGE_SIZE - inPageOff, len - written);

      let pageBuf = node.dirtyPages.get(pageIdx);
      if (!pageBuf) {
        const cleanBuf = node.cleanPages.get(pageIdx);
        if (cleanBuf) {
          pageBuf = cleanBuf;
          this.setDirtyPage(node, pageIdx, pageBuf);
        } else {
          pageBuf = new Uint8Array(PAGE_SIZE);
          if (pageStart < node.diskValidSize) {
            const validDiskBytes = Math.min(PAGE_SIZE, node.diskValidSize - pageStart);
            const fullOverwrite = inPageOff === 0 && chunkLen >= validDiskBytes;
            if (!fullOverwrite && entry) {
              syncReadExact(entry.sync, pageBuf.subarray(0, validDiskBytes), pageStart);
            }
          }
          this.setDirtyPage(node, pageIdx, pageBuf);
        }
      }

      copyFromBuf(buf, off + written, pageBuf, inPageOff, chunkLen);
      written += chunkLen;
      curOffset += chunkLen;
    }

    const endPos = (fileOffset + len) | 0;
    if (endPos > node.size) {
      node.size = endPos;
    }
    if (endPos > fileData.length) {
      fileData.length = endPos;
    }
    const ts = nowSec();
    node.lastModified = ts;
    fileData.lastModified = ts;
    fileData.dirty = 1;

    this.writesCount++;
    this.enforceDirtyMemoryCap();
    this.scheduleIdleFlush();
    return len;
  }

  // ---- OPFS Copy/Move Helpers for Rename & Link ----

  private async copyFileHandleContents(
    srcHandle: FileHandleWithSync,
    dstDir: DirectoryHandleWithEntries,
    dstEncodedName: string,
  ): Promise<FileHandleWithSync> {
    this.ensureFreeHandleSlotsSync(2);
    const dstHandle = (await dstDir.getFileHandle(dstEncodedName, { create: true })) as FileHandleWithSync;
    const srcSync = await openSyncHandleWithRetry(srcHandle);
    try {
      const dstSync = await openSyncHandleWithRetry(dstHandle);
      try {
        const size = srcSync.getSize();
        dstSync.truncate(0);
        const buf = new Uint8Array(Math.min(COPY_BUFFER_SIZE, Math.max(PAGE_SIZE, size)));
        let offset = 0;
        while (offset < size) {
          const toCopy = Math.min(buf.byteLength, size - offset);
          const slice = buf.subarray(0, toCopy);
          const got = syncReadExact(srcSync, slice, offset);
          if (got <= 0) break;
          syncWriteExact(dstSync, slice.subarray(0, got), offset);
          offset += got;
        }
        if (dstSync.getSize() !== size) {
          dstSync.truncate(size);
        }
        dstSync.flush();
      } finally {
        dstSync.close();
      }
    } finally {
      srcSync.close();
    }
    return dstHandle;
  }

  private async moveSingleFileOpfs(
    srcNode: VfsFileNode,
    srcParent: VfsDirNode,
    srcEncodedName: string,
    dstParent: VfsDirNode,
    dstEncodedName: string,
  ): Promise<FileHandleWithSync> {
    if (typeof srcNode.fileHandle.move === 'function') {
      try {
        if (srcParent === dstParent) {
          await srcNode.fileHandle.move(dstEncodedName);
        } else {
          await srcNode.fileHandle.move(dstParent.dirHandle, dstEncodedName);
        }
        return (await dstParent.dirHandle.getFileHandle(dstEncodedName, {
          create: false,
        })) as FileHandleWithSync;
      } catch {
        // Fallback to copy+remove if browser/mock doesn't support cross-dir move or overwrite move.
      }
    }

    const newHandle = await this.copyFileHandleContents(
      srcNode.fileHandle,
      dstParent.dirHandle,
      dstEncodedName,
    );
    await srcParent.dirHandle.removeEntry(srcEncodedName);
    return newHandle;
  }

  // ---- CheerpOS 5.0 MountOps & InodeOps ----

  createMountOps(): CheerpOSMountOps {
    return {
      statAsync: (_mp, rawPath, fileRef, cb) => {
        const path = normalizeRelPath(rawPath);
        const node = this.nodes.get(path);
        if (!node) {
          fileRef.permType = 0;
          cb();
          return;
        }
        fileRef.inodeId = node.inodeId | 0;
        fileRef.uid = node.uid | 0;
        fileRef.gid = node.gid | 0;
        fileRef.permType = node.permType | 0;
        fileRef.lastModified = node.lastModified | 0;
        if (node.kind === 'file') {
          fileRef.fileLength = node.size | 0;
        } else if (node.kind === 'symlink') {
          fileRef.targetPath = node.target;
        }
        cb();
      },

      listAsync: (_mp, rawPath, fileRef, cb) => {
        const path = normalizeRelPath(rawPath);
        const resolved = this.resolveSymlinks(path);
        const node = resolved.node;
        if (node && node.kind === 'dir') {
          for (const child of node.children) {
            fileRef.push(child);
          }
        }
        cb();
      },

      createDirAsync: (_mp, rawPath, fileRef, mode, uid, gid, cb) => {
        const path = normalizeRelPath(rawPath);
        if (path === '') {
          fileRef.exists = 5;
          cb();
          return;
        }

        const existing = this.nodes.get(path);
        if (existing) {
          fileRef.exists = existing.kind === 'dir' ? 5 : 0;
          cb();
          return;
        }

        const { parentPath, name } = splitParent(path);
        const parentResolved = this.resolveSymlinks(parentPath);
        if (!parentResolved.node || parentResolved.node.kind !== 'dir' || !name) {
          fileRef.exists = 0;
          cb();
          return;
        }

        void this.runStructural(async () => {
          // Re-check inside structural lock
          const again = this.nodes.get(path);
          if (again) {
            fileRef.exists = again.kind === 'dir' ? 5 : 0;
            return;
          }
          const parentNow = this.resolveSymlinks(parentPath).node;
          if (!parentNow || parentNow.kind !== 'dir') {
            fileRef.exists = 0;
            return;
          }
          try {
            const dirHandle = (await parentNow.dirHandle.getDirectoryHandle(encodeSegment(name), {
              create: true,
            })) as DirectoryHandleWithEntries;
            const dirNode: VfsDirNode = {
              kind: 'dir',
              path,
              inodeId: this.allocInodeId(),
              permType: this.S_IFDIR | ((mode || 0o777) & 0o1777),
              uid: uid | 0,
              gid: gid | 0,
              lastModified: nowSec(),
              children: new Set<string>(),
              dirHandle,
            };
            parentNow.children.add(name);
            parentNow.lastModified = dirNode.lastModified;
            this.nodes.set(path, dirNode);
            this.nodesByInode.set(dirNode.inodeId, dirNode);
            fileRef.exists = 5;
          } catch (err) {
            this.log('warn', `[OPFS VFS] createDir failed for ${path}: ${String(err)}`);
            fileRef.exists = 0;
          }
        }).then(() => cb());
      },

      makeFileData: (mp, rawPath, mode, uid, gid, cb) => {
        const path = normalizeRelPath(rawPath);

        // Special socket creation
        if (mode === 's') {
          if (this.nodes.has(path)) {
            cb(null);
            return;
          }
          const { parentPath, name } = splitParent(path);
          const parent = this.resolveSymlinks(parentPath).node;
          if (!parent || parent.kind !== 'dir' || !name) {
            cb(null);
            return;
          }
          const spNode: VfsSpecialNode = {
            kind: 'special',
            path,
            inodeId: this.allocInodeId(),
            permType: this.S_IFSOCK | 0o666,
            uid: uid | 0,
            gid: gid | 0,
            lastModified: nowSec(),
          };
          parent.children.add(name);
          this.nodes.set(path, spNode);
          this.nodesByInode.set(spNode.inodeId, spNode);
          this.metaDirty = true;
          this.scheduleIdleFlush();
          const fd = this.createCheerpFileData(spNode, path);
          fd.dirty = 1;
          cb(fd);
          return;
        }

        // Symlink creation
        if (typeof mode === 'string' && mode.startsWith('symlink:')) {
          if (this.nodes.has(path)) {
            cb(null);
            return;
          }
          const { parentPath, name } = splitParent(path);
          const parent = this.resolveSymlinks(parentPath).node;
          if (!parent || parent.kind !== 'dir' || !name) {
            cb(null);
            return;
          }
          const target = mode.slice('symlink:'.length);
          const symNode: VfsSymlinkNode = {
            kind: 'symlink',
            path,
            inodeId: this.allocInodeId(),
            permType: this.S_IFLNK | 0o666,
            uid: uid | 0,
            gid: gid | 0,
            lastModified: nowSec(),
            target,
          };
          parent.children.add(name);
          this.nodes.set(path, symNode);
          this.nodesByInode.set(symNode.inodeId, symNode);
          this.metaDirty = true;
          this.scheduleIdleFlush();
          cb(this.createCheerpFileData(symNode, path));
          return;
        }

        const resolved = this.resolveSymlinks(path);
        const existing = resolved.node;

        if (mode === 'r') {
          if (!existing || (existing.kind !== 'file' && existing.kind !== 'dir')) {
            cb(null);
            return;
          }
          const cached = mp.inodeCache[existing.inodeId];
          if (cached) {
            cb(cached);
            return;
          }
          cb(this.createCheerpFileData(existing, resolved.path));
          return;
        }

        if (mode === 'r+' || mode === 'w') {
          if (existing) {
            if (existing.kind === 'dir') {
              const cached = mp.inodeCache[existing.inodeId];
              cb(cached ?? this.createCheerpFileData(existing, resolved.path));
              return;
            }
            if (existing.kind !== 'file') {
              cb(null);
              return;
            }
            if (mode === 'w') {
              this.truncateNode(existing, 0);
            }
            const cached = mp.inodeCache[existing.inodeId];
            if (cached) {
              if (mode === 'w') {
                cached.length = 0;
                cached.dirty = 1;
              }
              cb(cached);
              return;
            }
            const fd = this.createCheerpFileData(existing, resolved.path);
            if (mode === 'w') {
              fd.dirty = 1;
            }
            cb(fd);
            return;
          }

          // File does not exist -> create new file under parent dir
          const createPath = resolved.path;
          if (!createPath) {
            cb(null);
            return;
          }
          const { parentPath, name } = splitParent(createPath);
          const parentCheck = this.resolveSymlinks(parentPath).node;
          if (!parentCheck || parentCheck.kind !== 'dir' || !name) {
            cb(null);
            return;
          }

          void this.runStructural(async (): Promise<CheerpOSFileData | null> => {
            const again = this.resolveSymlinks(createPath).node;
            if (again && again.kind === 'file') {
              if (mode === 'w') this.truncateNode(again, 0);
              const fd = mp.inodeCache[again.inodeId] ?? this.createCheerpFileData(again, again.path);
              if (mode === 'w') {
                fd.length = 0;
                fd.dirty = 1;
              }
              return fd;
            }
            const parentNow = this.resolveSymlinks(parentPath).node;
            if (!parentNow || parentNow.kind !== 'dir') {
              return null;
            }
            try {
              const fh = (await parentNow.dirHandle.getFileHandle(encodeSegment(name), {
                create: true,
              })) as FileHandleWithSync;
              const ts = nowSec();
              const fileNode: VfsFileNode = {
                kind: 'file',
                path: createPath,
                inodeId: this.allocInodeId(),
                permType: this.S_IFREG | 0o666,
                uid: uid | 0,
                gid: gid | 0,
                lastModified: ts,
                size: 0,
                diskValidSize: 0,
                pendingTruncate: false,
                truncatedSize: 0,
                fileHandle: fh,
                dirtyPages: new Map<number, Uint8Array>(),
                cleanPages: new Map<number, Uint8Array>(),
                removed: false,
              };
              parentNow.children.add(name);
              parentNow.lastModified = ts;
              this.nodes.set(createPath, fileNode);
              this.nodesByInode.set(fileNode.inodeId, fileNode);
              const fd = this.createCheerpFileData(fileNode, createPath);
              fd.dirty = 1;
              return fd;
            } catch (err) {
              this.log('warn', `[OPFS VFS] Failed creating file ${createPath}: ${String(err)}`);
              return null;
            }
          }).then((fd) => cb(fd));
          return;
        }

        cb(null);
      },

      renameAsync: (mp, rawSrc, rawDst, cb) => {
        const srcPath = normalizeRelPath(rawSrc);
        const dstPath = normalizeRelPath(rawDst);
        if (!srcPath || !dstPath) {
          cb(0);
          return;
        }

        void this.runStructural(async (): Promise<number> => {
          const srcNode = this.nodes.get(srcPath);
          if (!srcNode) return 0;
          if (srcPath === dstPath) return 1;
          if (srcNode.kind === 'dir' && dstPath.startsWith(`${srcPath}/`)) {
            return 0;
          }

          const { parentPath: srcParentPath, name: srcName } = splitParent(srcPath);
          const { parentPath: dstParentPath, name: dstName } = splitParent(dstPath);
          const srcParent = this.nodes.get(srcParentPath);
          const dstParent = this.nodes.get(dstParentPath);
          if (!srcParent || srcParent.kind !== 'dir' || !dstParent || dstParent.kind !== 'dir') {
            return 0;
          }

          const dstNode = this.nodes.get(dstPath);
          if (dstNode) {
            if (srcNode.kind === 'dir' && dstNode.kind !== 'dir') return 0;
            if (srcNode.kind !== 'dir' && dstNode.kind === 'dir') return 0;
            if (dstNode.kind === 'dir' && dstNode.children.size > 0) return 0;
          }

          try {
            if (srcNode.kind === 'file') {
              // Flush & release open handles before OPFS move/overwrite without mutating dst metadata yet.
              await this.closeHandleForNode(srcNode, /*flushBeforeClose*/ true);
              if (dstNode && dstNode.kind === 'file') {
                await this.closeHandleForNode(dstNode, /*flushBeforeClose*/ false);
              }

              const newHandle = await this.moveSingleFileOpfs(
                srcNode,
                srcParent,
                encodeSegment(srcName),
                dstParent,
                encodeSegment(dstName),
              );

              if (dstNode && dstNode.kind === 'file') {
                dstNode.removed = true;
                this.clearAllDirtyPages(dstNode);
                this.clearAllCleanPages(dstNode);
                this.nodesByInode.delete(dstNode.inodeId);
              } else if (dstNode && (dstNode.kind === 'symlink' || dstNode.kind === 'special')) {
                this.nodesByInode.delete(dstNode.inodeId);
                this.metaDirty = true;
                this.scheduleIdleFlush();
              }

              srcParent.children.delete(srcName);
              this.nodes.delete(srcPath);
              srcNode.path = dstPath;
              srcNode.fileHandle = newHandle;
              srcNode.lastModified = nowSec();
              dstParent.children.add(dstName);
              this.nodes.set(dstPath, srcNode);

              const openFd = mp.inodeCache[srcNode.inodeId];
              if (openFd) {
                openFd.path = dstPath;
              }
              return 1;
            }

            if (srcNode.kind === 'dir') {
              // Remove empty dst dir if present
              if (dstNode && dstNode.kind === 'dir') {
                this.nodes.delete(dstPath);
                this.nodesByInode.delete(dstNode.inodeId);
                dstParent.children.delete(dstName);
                await dstParent.dirHandle.removeEntry(encodeSegment(dstName));
              }

              // Collect all nodes in subtree (parents before children)
              const prefix = `${srcPath}/`;
              const subtree: VfsNode[] = [srcNode];
              for (const [p, n] of this.nodes.entries()) {
                if (p.startsWith(prefix)) {
                  subtree.push(n);
                }
              }
              subtree.sort((a, b) => a.path.split('/').length - b.path.split('/').length);

              // Flush & close all open file handles inside subtree before moving
              for (const n of subtree) {
                if (n.kind === 'file') {
                  await this.closeHandleForNode(n, /*flushBeforeClose*/ true);
                }
              }

              // Create destination root dir and mirror subtree
              const newDirHandles = new Map<string, DirectoryHandleWithEntries>();
              const dstRootHandle = (await dstParent.dirHandle.getDirectoryHandle(
                encodeSegment(dstName),
                { create: true },
              )) as DirectoryHandleWithEntries;
              newDirHandles.set(dstPath, dstRootHandle);

              const movedFiles: Array<{ node: VfsFileNode; newHandle: FileHandleWithSync; oldPath: string; newPath: string }> = [];
              const movedNonFiles: Array<{ node: VfsNode; oldPath: string; newPath: string; newDirHandle?: DirectoryHandleWithEntries }> = [];

              for (const n of subtree) {
                const newPath = n === srcNode ? dstPath : `${dstPath}${n.path.slice(srcPath.length)}`;
                if (n === srcNode) {
                  movedNonFiles.push({ node: n, oldPath: n.path, newPath, newDirHandle: dstRootHandle });
                  continue;
                }
                const { parentPath: newParentPath, name: childName } = splitParent(newPath);
                const targetParentHandle = newDirHandles.get(newParentPath);
                if (!targetParentHandle) {
                  throw new Error(`Missing target dir handle for ${newParentPath}`);
                }
                if (n.kind === 'dir') {
                  const childDirHandle = (await targetParentHandle.getDirectoryHandle(
                    encodeSegment(childName),
                    { create: true },
                  )) as DirectoryHandleWithEntries;
                  newDirHandles.set(newPath, childDirHandle);
                  movedNonFiles.push({ node: n, oldPath: n.path, newPath, newDirHandle: childDirHandle });
                } else if (n.kind === 'file') {
                  const newFh = await this.copyFileHandleContents(
                    n.fileHandle,
                    targetParentHandle,
                    encodeSegment(childName),
                  );
                  movedFiles.push({ node: n, newHandle: newFh, oldPath: n.path, newPath });
                } else {
                  movedNonFiles.push({ node: n, oldPath: n.path, newPath });
                  this.metaDirty = true;
                }
              }

              // Remove old source directory tree in OPFS
              await srcParent.dirHandle.removeEntry(encodeSegment(srcName), { recursive: true });

              // Update in-memory maps and CheerpOS cache entries
              for (const item of movedNonFiles) {
                this.nodes.delete(item.oldPath);
                mp.clearCached(item.oldPath);
              }
              for (const item of movedFiles) {
                this.nodes.delete(item.oldPath);
                mp.clearCached(item.oldPath);
              }

              srcParent.children.delete(srcName);
              dstParent.children.add(dstName);

              for (const item of movedNonFiles) {
                item.node.path = item.newPath;
                if (item.node.kind === 'dir' && item.newDirHandle) {
                  item.node.dirHandle = item.newDirHandle;
                }
                this.nodes.set(item.newPath, item.node);
                const openFd = mp.inodeCache[item.node.inodeId];
                if (openFd) openFd.path = item.newPath;
              }
              for (const item of movedFiles) {
                item.node.path = item.newPath;
                item.node.fileHandle = item.newHandle;
                this.nodes.set(item.newPath, item.node);
                const openFd = mp.inodeCache[item.node.inodeId];
                if (openFd) openFd.path = item.newPath;
              }

              if (this.metaDirty) {
                this.scheduleIdleFlush();
              }
              return 1;
            }

            // Symlink or special node rename
            if (dstNode) {
              if (dstNode.kind === 'file') {
                dstNode.removed = true;
                this.clearAllDirtyPages(dstNode);
                this.clearAllCleanPages(dstNode);
                await this.closeHandleForNode(dstNode, false);
                await dstParent.dirHandle.removeEntry(encodeSegment(dstName));
              }
              this.nodesByInode.delete(dstNode.inodeId);
            }
            srcParent.children.delete(srcName);
            this.nodes.delete(srcPath);
            srcNode.path = dstPath;
            dstParent.children.add(dstName);
            this.nodes.set(dstPath, srcNode);
            this.metaDirty = true;
            this.scheduleIdleFlush();
            return 1;
          } catch (err) {
            this.log('warn', `[OPFS VFS] rename failed ${srcPath} -> ${dstPath}: ${String(err)}`);
            return 0;
          }
        }).then((ret) => cb(ret));
      },

      linkAsync: (_mp, rawSrc, rawDst, cb) => {
        const srcPath = normalizeRelPath(rawSrc);
        const dstPath = normalizeRelPath(rawDst);
        if (!srcPath || !dstPath) {
          cb(0);
          return;
        }

        void this.runStructural(async (): Promise<number> => {
          const srcResolved = this.resolveSymlinks(srcPath);
          const srcNode = srcResolved.node;
          if (!srcNode || srcNode.kind !== 'file') return 0;
          if (this.nodes.has(dstPath)) return 0;
          const { parentPath: dstParentPath, name: dstName } = splitParent(dstPath);
          const dstParent = this.resolveSymlinks(dstParentPath).node;
          if (!dstParent || dstParent.kind !== 'dir' || !dstName) return 0;

          try {
            // Flush src to OPFS so copied link has exact latest contents
            await this.closeHandleForNode(srcNode, /*flushBeforeClose*/ true);
            const newHandle = await this.copyFileHandleContents(
              srcNode.fileHandle,
              dstParent.dirHandle,
              encodeSegment(dstName),
            );
            const ts = nowSec();
            const linkedNode: VfsFileNode = {
              kind: 'file',
              path: dstPath,
              inodeId: this.allocInodeId(),
              permType: srcNode.permType,
              uid: srcNode.uid,
              gid: srcNode.gid,
              lastModified: ts,
              size: srcNode.size,
              diskValidSize: srcNode.size,
              pendingTruncate: false,
              truncatedSize: srcNode.size,
              fileHandle: newHandle,
              dirtyPages: new Map<number, Uint8Array>(),
              cleanPages: new Map<number, Uint8Array>(),
              removed: false,
            };
            dstParent.children.add(dstName);
            dstParent.lastModified = ts;
            this.nodes.set(dstPath, linkedNode);
            this.nodesByInode.set(linkedNode.inodeId, linkedNode);
            return 1;
          } catch (err) {
            this.log('warn', `[OPFS VFS] link failed ${srcPath} -> ${dstPath}: ${String(err)}`);
            return 0;
          }
        }).then((ret) => cb(ret));
      },

      unlinkAsync: (_mp, rawPath, cb) => {
        const path = normalizeRelPath(rawPath);
        if (!path) {
          cb(false);
          return;
        }

        void this.runStructural(async (): Promise<boolean> => {
          const node = this.nodes.get(path);
          if (!node) return false;
          if (node.kind === 'dir' && node.children.size > 0) {
            // POSIX / CheerpOS rule: only empty directories may be unlinked
            return false;
          }

          const { parentPath, name } = splitParent(path);
          const parent = this.nodes.get(parentPath);
          if (!parent || parent.kind !== 'dir') return false;

          try {
            if (node.kind === 'file') {
              node.removed = true;
              this.clearAllDirtyPages(node);
              this.clearAllCleanPages(node);
              await this.closeHandleForNode(node, /*flushBeforeClose*/ false);
              await parent.dirHandle.removeEntry(encodeSegment(name));
            } else if (node.kind === 'dir') {
              await parent.dirHandle.removeEntry(encodeSegment(name));
            } else {
              this.metaDirty = true;
              this.scheduleIdleFlush();
            }

            parent.children.delete(name);
            parent.lastModified = nowSec();
            this.nodes.delete(path);
            this.nodesByInode.delete(node.inodeId);
            return true;
          } catch (err) {
            this.log('warn', `[OPFS VFS] unlink failed for ${path}: ${String(err)}`);
            return false;
          }
        }).then((ok) => cb(ok));
      },
    };
  }

  createInodeOps(): CheerpOSInodeOps {
    return {
      readAsync: (fileData, fileOffset, buf, off, len, _flags, cb) => {
        if (len <= 0 || fileOffset < 0 || fileOffset >= fileData.length) {
          cb(0);
          return;
        }
        const bufLen = getBufLength(buf);
        if (bufLen === 0) {
          cb(-14); // EFAULT (matches cheerpOS.js)
          return;
        }
        const toRead = Math.min(len, fileData.length - fileOffset);
        if (toRead <= 0) {
          cb(0);
          return;
        }

        const node = this.nodesByInode.get(fileData.inodeId);
        if (!node || node.kind !== 'file' || node.removed) {
          cb(0);
          return;
        }

        // Determine if any page in range requires a disk read
        const startPage = fileOffset >>> PAGE_SHIFT;
        const endPage = (fileOffset + toRead - 1) >>> PAGE_SHIFT;
        let needsDisk = false;
        for (let p = startPage; p <= endPage; p++) {
          if (!node.dirtyPages.has(p) && !node.cleanPages.has(p) && p * PAGE_SIZE < node.diskValidSize) {
            needsDisk = true;
            break;
          }
        }

        const openEntry = needsDisk ? this.getOpenHandleSync(node) : null;
        if (!needsDisk || openEntry) {
          if (openEntry) openEntry.pinned++;
          try {
            const bytesRead = this.performRead(node, openEntry, fileOffset, buf, off, toRead);
            cb(bytesRead);
          } catch (err) {
            this.log('warn', `[OPFS VFS] sync read failed on ${node.path}: ${String(err)}`);
            cb(-5);
          } finally {
            if (openEntry) openEntry.pinned--;
          }
          return;
        }

        void this.withHandleAsync(node, (entry) => {
          const clamped = Math.min(toRead, Math.max(0, fileData.length - fileOffset));
          if (clamped <= 0) {
            return 0;
          }
          return this.performRead(node, entry, fileOffset, buf, off, clamped);
        }).then(
          (bytesRead) => cb(bytesRead),
          (err) => {
            if (node.removed) {
              cb(0);
              return;
            }
            this.log('warn', `[OPFS VFS] async read failed on ${node.path}: ${String(err)}`);
            cb(-5);
          },
        );
      },

      writeAsync: (fileData, fileOffset, buf, off, len, cb) => {
        if (len <= 0) {
          cb(0);
          return;
        }
        const node = this.nodesByInode.get(fileData.inodeId);
        if (!node || node.kind !== 'file' || node.removed) {
          cb(-1);
          return;
        }

        const needsDisk = this.writeNeedsDiskRead(node, fileOffset, len);
        const openEntry = needsDisk ? this.getOpenHandleSync(node) : null;

        if (!needsDisk || openEntry) {
          if (openEntry) openEntry.pinned++;
          try {
            const written = this.performWrite(fileData, node, openEntry, fileOffset, buf, off, len);
            cb(written);
          } catch (err) {
            this.log('warn', `[OPFS VFS] sync write failed on ${node.path}: ${String(err)}`);
            cb(-5);
          } finally {
            if (openEntry) openEntry.pinned--;
          }
          return;
        }

        void this.withHandleAsync(node, (entry) => {
          return this.performWrite(fileData, node, entry, fileOffset, buf, off, len);
        }).then(
          (written) => cb(written),
          (err) => {
            if (node.removed) {
              cb(-1);
              return;
            }
            this.log('warn', `[OPFS VFS] async write failed on ${node.path}: ${String(err)}`);
            cb(-5);
          },
        );
      },

      close: (fileData, cb) => {
        const node = this.nodesByInode.get(fileData.inodeId);
        if (!node) {
          fileData.dirty = 0;
          cb();
          return;
        }

        const notifyWatch = (): void => {
          const watchFn = (globalThis as unknown as CheerpOSGlobals).cheerpOSWatchNotify;
          if (typeof watchFn === 'function' && fileData.path && fileData.path.startsWith('/')) {
            try {
              watchFn(this.mount.mountPoint + fileData.path.slice(1));
            } catch {
              // ignore watcher callback errors
            }
          }
        };

        if ((fileData.permType & this.S_IFMT) !== this.S_IFREG || node.kind !== 'file') {
          if (fileData.dirty) {
            node.permType = fileData.permType | 0;
            fileData.dirty = 0;
            if (node.kind === 'special' || node.kind === 'symlink') {
              this.metaDirty = true;
              this.scheduleIdleFlush();
            }
            notifyWatch();
          }
          cb();
          return;
        }

        if (node.removed || (!fileData.dirty && !this.nodeNeedsFlush(node))) {
          fileData.dirty = 0;
          cb();
          return;
        }

        // Write dirty pages into the OS handle immediately so subsequent opens/renames see them,
        // while deferring expensive fsync (`sync.flush()`) to idle flush / LRU eviction / shutdown!
        const openEntry = this.getOpenHandleSync(node);
        if (openEntry) {
          openEntry.pinned++;
          try {
            this.flushNodeToSyncHandle(openEntry, /*doSyncFlush*/ false);
            fileData.dirty = 0;
            this.scheduleIdleFlush();
            notifyWatch();
          } catch (err) {
            this.log('warn', `[OPFS VFS] close writeback failed on ${node.path}: ${String(err)}`);
          } finally {
            openEntry.pinned--;
          }
          cb();
          return;
        }

        void this.withHandleAsync(node, (entry) => {
          this.flushNodeToSyncHandle(entry, /*doSyncFlush*/ false);
          fileData.dirty = 0;
          this.scheduleIdleFlush();
          notifyWatch();
        }).then(
          () => cb(),
          (err) => {
            if (node.removed) {
              fileData.dirty = 0;
              cb();
              return;
            }
            this.log('warn', `[OPFS VFS] async close writeback failed on ${node.path}: ${String(err)}`);
            cb();
          },
        );
      },
    };
  }
}

/**
 * Upgrade CheerpOS 5.0's `/files/` mount in place from IndexedDB (`CheerpJIndexedDBFolder`)
 * to an OPFS `FileSystemSyncAccessHandle` random-access VFS with a 4KB-page writeback cache.
 *
 * Safe to call unconditionally after `cheerpjInit()`: cleanly falls back to the default
 * IndexedDB `/files/` mount on Main Thread, browsers without SyncAccessHandle, or if
 * migration encounters any error.
 */
export async function upgradeFilesMountToOpfs(
  options?: UpgradeFilesMountOptions,
): Promise<UpgradeFilesMountResult> {
  const log = options?.onLog ?? (() => {});
  const overrides = options?._testOverrides;

  const globals = globalThis as unknown as CheerpOSGlobals;
  const mounts = globals.cheerpjFSMounts;
  const FileDataCtor = globals.CheerpJFileData;
  const filesMount = mounts?.find((m) => m && m.mountPoint === '/files/');

  // Clear stale activeVfs reference if cheerpjFSMounts was reinitialized (e.g. tests).
  if (activeVfs && (!filesMount || filesMount.__minewebOpfsVfs !== activeVfs)) {
    activeVfs = null;
  }

  // 1. Require Worker context (FileSystemSyncAccessHandle is Worker-only).
  if (!overrides?.forceWorkerContext && !isDedicatedWorkerContext()) {
    return { enabled: false, migratedFiles: 0, reason: 'main-thread' };
  }

  // 2. Locate CheerpOS `/files/` mount & CheerpJFileData constructor.
  if (!filesMount || !FileDataCtor) {
    return { enabled: false, migratedFiles: 0, reason: 'cheerpos-files-mount-not-found' };
  }

  if (filesMount.__minewebOpfsVfs) {
    activeVfs = filesMount.__minewebOpfsVfs;
    return { enabled: true, migratedFiles: 0, reason: 'already-enabled' };
  }

  // 3. Acquire OPFS root directory & verify live `createSyncAccessHandle()` support.
  const opfsRootDirName = options?.opfsRootDirName ?? DEFAULT_OPFS_VFS_ROOT_DIR;
  let containerDir: DirectoryHandleWithEntries;
  let dataRootDir: DirectoryHandleWithEntries;
  try {
    let topDir: FileSystemDirectoryHandle;
    if (overrides?.getRootDirectory) {
      topDir = await overrides.getRootDirectory();
    } else {
      if (!isOpfsSupported()) {
        return { enabled: false, migratedFiles: 0, reason: 'opfs-unavailable' };
      }
      topDir = await navigator.storage.getDirectory();
    }
    containerDir = (await topDir.getDirectoryHandle(opfsRootDirName, {
      create: true,
    })) as DirectoryHandleWithEntries;

    const probe = await probeOpfsSyncAccessSupport(containerDir);
    if (!probe.supported) {
      return {
        enabled: false,
        migratedFiles: 0,
        reason: probe.reason ?? 'sync-access-handle-unsupported',
      };
    }

    dataRootDir = (await containerDir.getDirectoryHandle(DATA_SUBDIR_NAME, {
      create: true,
    })) as DirectoryHandleWithEntries;
  } catch (err) {
    const reason = `opfs-init-failed: ${err instanceof Error ? err.message : String(err)}`;
    log('warn', `[OPFS VFS] Falling back to IndexedDB /files/: ${reason}`);
    return { enabled: false, migratedFiles: 0, reason };
  }

  // 4. One-time safe migration from existing CheerpOS IndexedDB (`cjFS_/files/`).
  const isCustomRoot = opfsRootDirName !== DEFAULT_OPFS_VFS_ROOT_DIR;
  const skipIdbMigration = options?.skipIdbMigration ?? isCustomRoot;
  const idbFactory = skipIdbMigration
    ? null
    : overrides && 'indexedDB' in overrides
      ? overrides.indexedDB
      : typeof indexedDB !== 'undefined'
        ? indexedDB
        : null;

  let migratedFiles = 0;
  try {
    const mig = await migrateIndexedDbToOpfsIfNeeded(containerDir, dataRootDir, idbFactory, log);
    migratedFiles = mig.migratedFiles;
  } catch (err) {
    const reason = `migration-failed: ${err instanceof Error ? err.message : String(err)}`;
    log('warn', `[OPFS VFS] IndexedDB migration aborted safely; keeping IndexedDB /files/: ${reason}`);
    return { enabled: false, migratedFiles: 0, reason };
  }

  // 5. Build VFS metadata index & install upgraded ops onto CheerpOS `/files/` mount in place.
  const maxOpenHandles = Math.max(4, Math.min(64, options?.maxOpenHandles ?? DEFAULT_MAX_OPEN_HANDLES));
  const flushIntervalMs =
    typeof options?.flushIntervalMs === 'number'
      ? Math.max(0, options.flushIntervalMs)
      : DEFAULT_FLUSH_INTERVAL_MS;

  const vfs = new OpfsVfsInstance({
    containerDir,
    dataRootDir,
    FileDataCtor,
    mount: filesMount,
    maxOpenHandles,
    flushIntervalMs,
    log,
  });

  try {
    await vfs.scanInitialTree();
  } catch (err) {
    const reason = `scan-failed: ${err instanceof Error ? err.message : String(err)}`;
    log('warn', `[OPFS VFS] Tree scan failed; keeping IndexedDB /files/: ${reason}`);
    return { enabled: false, migratedFiles, reason };
  }

  // Close any stale IDB connection on the original CheerpJIndexedDBFolder and clear stale caches.
  if (filesMount.dbConnection) {
    try {
      filesMount.dbConnection.close();
    } catch {
      // ignore
    }
    filesMount.dbConnection = null;
  }
  if (filesMount.dEntries) {
    filesMount.dEntries = {};
  }
  if (filesMount.fileCache) {
    for (const cachedKey of Object.keys(filesMount.fileCache)) {
      filesMount.clearCached(cachedKey);
    }
  }

  filesMount.isSplit = true;
  filesMount.mountOps = vfs.createMountOps();
  filesMount.inodeOps = vfs.createInodeOps();
  filesMount.__minewebOpfsVfs = vfs;
  activeVfs = vfs;

  log(
    'info',
    `[OPFS VFS] Upgraded /files/ mount to OPFS SyncAccessHandle VFS (maxHandles=${maxOpenHandles}, flushMs=${flushIntervalMs}, migrated=${migratedFiles})`,
  );

  return { enabled: true, migratedFiles };
}

/**
 * Flush all dirty writeback pages, call `sync.flush()` on all modified OPFS handles,
 * persist symlink/special metadata, and release open OPFS SyncAccessHandles cleanly.
 * Safe no-op when OPFS `/files/` VFS is not enabled.
 */
export async function flushOpfsFilesMount(): Promise<void> {
  if (!activeVfs) return;
  await activeVfs.flushAll(/*closeHandles*/ true);
}

/**
 * Return live telemetry for the OPFS `/files/` VFS.
 */
export function getOpfsFilesStats(): OpfsFilesStats {
  if (!activeVfs) {
    return {
      enabled: false,
      openHandles: 0,
      dirtyPages: 0,
      reads: 0,
      writes: 0,
    };
  }
  return activeVfs.getStats();
}
