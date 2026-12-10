/**
 * Origin Private File System (OPFS) binary cache for Mojang JARs & asset objects.
 * Uses synchronous `createSyncAccessHandle()` inside Dedicated Workers when available,
 * and falls back to `getFile()` / `createWritable()` on Main Thread.
 */

const OPFS_ROOT_DIR = 'mineweb-cache-v1';

interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

interface FileHandleWithSync extends FileSystemFileHandle {
  createSyncAccessHandle?: () => Promise<SyncAccessHandleLike>;
}

let opfsProbePromise: Promise<boolean> | null = null;
let rootDirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
const shardDirCache = new Map<string, Promise<FileSystemDirectoryHandle | null>>();
let lastOpfsKnownReady = false;

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

export function isOpfsKnownReady(): boolean {
  return lastOpfsKnownReady;
}

async function getCacheRootDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
  if (!isOpfsSupported()) return null;
  if (rootDirPromise) return rootDirPromise;
  if (!create) {
    const p = (async () => {
      try {
        const top = await navigator.storage.getDirectory();
        const dir = await top.getDirectoryHandle(OPFS_ROOT_DIR, { create: false });
        lastOpfsKnownReady = true;
        return dir;
      } catch {
        rootDirPromise = null;
        return null;
      }
    })();
    rootDirPromise = p;
    return p;
  }
  rootDirPromise = (async () => {
    try {
      const top = await navigator.storage.getDirectory();
      const dir = await top.getDirectoryHandle(OPFS_ROOT_DIR, { create: true });
      lastOpfsKnownReady = true;
      return dir;
    } catch {
      rootDirPromise = null;
      return null;
    }
  })();
  return rootDirPromise;
}

async function getShardDir(shard: string, create: boolean): Promise<FileSystemDirectoryHandle | null> {
  const cached = shardDirCache.get(shard);
  if (cached) {
    const dir = await cached;
    if (dir || !create) return dir;
  }

  let p!: Promise<FileSystemDirectoryHandle | null>;
  p = (async () => {
    const root = await getCacheRootDir(create);
    if (!root) {
      if (shardDirCache.get(shard) === p) shardDirCache.delete(shard);
      return null;
    }
    try {
      const dir = await root.getDirectoryHandle(shard, { create });
      return dir;
    } catch {
      if (shardDirCache.get(shard) === p) {
        shardDirCache.delete(shard);
      }
      return null;
    }
  })();

  shardDirCache.set(shard, p);
  return p;
}

export async function probeOpfsReady(): Promise<boolean> {
  if (!isOpfsSupported()) {
    lastOpfsKnownReady = false;
    return false;
  }
  if (!opfsProbePromise) {
    opfsProbePromise = (async () => {
      const dir = await getCacheRootDir(true);
      lastOpfsKnownReady = Boolean(dir);
      return lastOpfsKnownReady;
    })();
  }
  return opfsProbePromise;
}

function toUint8View(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  if (bytes instanceof Uint8Array) return bytes;
  return new Uint8Array(bytes);
}

export async function opfsGetBytes(sha1: string): Promise<ArrayBuffer | null> {
  const normalized = sha1.trim().toLowerCase();
  if (!normalized || normalized.length < 3 || !isOpfsSupported()) return null;
  try {
    const shard = normalized.slice(0, 2);
    const dir = await getShardDir(shard, false);
    if (!dir) return null;
    const handle = (await dir.getFileHandle(normalized, { create: false })) as FileHandleWithSync;

    if (typeof handle.createSyncAccessHandle === 'function') {
      try {
        const sync = await handle.createSyncAccessHandle();
        try {
          const size = sync.getSize();
          const out = new Uint8Array(size);
          let offset = 0;
          while (offset < size) {
            const read = sync.read(out.subarray(offset), { at: offset });
            if (read <= 0) break;
            offset += read;
          }
          if (offset === size) {
            return out.buffer;
          }
        } finally {
          sync.close();
        }
      } catch {
        // Concurrent sync handle or unsupported context -> fall back to async File read.
      }
    }

    const file = await handle.getFile();
    return await file.arrayBuffer();
  } catch {
    return null;
  }
}

export async function opfsPutBytes(sha1: string, bytes: ArrayBuffer | Uint8Array): Promise<boolean> {
  const normalized = sha1.trim().toLowerCase();
  if (!normalized || normalized.length < 3) return false;
  if (!(await probeOpfsReady())) return false;

  try {
    const shard = normalized.slice(0, 2);
    const dir = await getShardDir(shard, true);
    if (!dir) return false;
    const handle = (await dir.getFileHandle(normalized, { create: true })) as FileHandleWithSync;
    const view = toUint8View(bytes);

    if (typeof handle.createSyncAccessHandle === 'function') {
      try {
        const sync = await handle.createSyncAccessHandle();
        try {
          sync.truncate(0);
          let offset = 0;
          while (offset < view.byteLength) {
            const written = sync.write(view.subarray(offset), { at: offset });
            if (written <= 0) break;
            offset += written;
          }
          sync.flush();
          if (offset === view.byteLength) {
            lastOpfsKnownReady = true;
            return true;
          }
        } finally {
          sync.close();
        }
      } catch {
        // Concurrent handle or unsupported context -> fall back to createWritable.
      }
    }

    if (typeof handle.createWritable === 'function') {
      const writable = await handle.createWritable();
      try {
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        await writable.write(copy);
      } finally {
        await writable.close();
      }
      lastOpfsKnownReady = true;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function opfsClearCache(): Promise<void> {
  rootDirPromise = null;
  opfsProbePromise = null;
  shardDirCache.clear();
  if (!isOpfsSupported()) return;
  try {
    const top = await navigator.storage.getDirectory();
    await (top as unknown as { removeEntry: (name: string, opts?: { recursive?: boolean }) => Promise<void> }).removeEntry(
      OPFS_ROOT_DIR,
      { recursive: true },
    );
  } catch {
    // Ignore NotFoundError or unavailable OPFS during cache clear.
  }
}
