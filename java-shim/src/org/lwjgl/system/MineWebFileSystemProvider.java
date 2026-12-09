package org.lwjgl.system;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.MappedByteBuffer;
import java.nio.channels.AsynchronousFileChannel;
import java.nio.channels.ClosedChannelException;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;
import java.nio.channels.ReadableByteChannel;
import java.nio.channels.SeekableByteChannel;
import java.nio.channels.WritableByteChannel;
import java.nio.file.AccessMode;
import java.nio.file.CopyOption;
import java.nio.file.DirectoryStream;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.FileStore;
import java.nio.file.FileSystem;
import java.nio.file.LinkOption;
import java.nio.file.OpenOption;
import java.nio.file.Path;
import java.nio.file.PathMatcher;
import java.nio.file.ProviderMismatchException;
import java.nio.file.StandardWatchEventKinds;
import java.nio.file.WatchEvent;
import java.nio.file.WatchKey;
import java.nio.file.WatchService;
import java.nio.file.Watchable;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileAttribute;
import java.nio.file.attribute.FileAttributeView;
import java.nio.file.attribute.UserPrincipalLookupService;
import java.nio.file.spi.FileSystemProvider;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * DefaultFileSystemProvider wrapper that supplies JVM-wide in-process FileLock tracking
 * so FileChannel.tryLock() / lock() succeed on CheerpJ VFS paths without hitting null FileKeys.
 */
public final class MineWebFileSystemProvider extends FileSystemProvider {
    private static final String READONLY_SKINS_PREFIX = "/str/assets/skins";
    private static final String WRITABLE_SKINS_PREFIX = "/files/.minecraft/assets/skins";

    private final FileSystemProvider delegate;
    private final MineWebFileSystem defaultFs;

    public MineWebFileSystemProvider(FileSystemProvider delegate) {
        this.delegate = Objects.requireNonNull(delegate, "delegate");
        this.defaultFs = new MineWebFileSystem(this, delegate.getFileSystem(URI.create("file:///")));
    }

    private MineWebFileSystem wrapFs(FileSystem fs) {
        return fs == defaultFs.delegate ? defaultFs : new MineWebFileSystem(this, fs);
    }

    private Path wrap(Path path) {
        if (path == null) return null;
        if (path instanceof MineWebPath mw) return mw;
        return new MineWebPath(wrapFs(path.getFileSystem()), path);
    }

    private Path remapPath(Path raw) {
        if (raw == null || raw.getFileSystem() != defaultFs.delegate) {
            return raw;
        }
        String s = raw.normalize().toString();
        if (s.equals(READONLY_SKINS_PREFIX)) {
            return defaultFs.delegate.getPath(WRITABLE_SKINS_PREFIX);
        }
        if (s.startsWith(READONLY_SKINS_PREFIX + "/")) {
            return defaultFs.delegate.getPath(WRITABLE_SKINS_PREFIX + s.substring(READONLY_SKINS_PREFIX.length()));
        }
        if (s.equals("/etc/os-release") || s.equals("/etc/lsb-release")) {
            return defaultFs.delegate.getPath("/str/os" + s);
        }
        if (s.equals("/proc") || s.startsWith("/proc/")) {
            return defaultFs.delegate.getPath("/str/os" + s);
        }
        if (s.equals("/sys") || s.startsWith("/sys/")) {
            return defaultFs.delegate.getPath("/str/os" + s);
        }
        return raw;
    }

    private Path unwrap(Path path) {
        if (path == null) return null;
        if (path instanceof MineWebPath mw) return remapPath(mw.delegate);
        throw new ProviderMismatchException("Expected MineWebPath, got " + path.getClass().getName());
    }

    private static String lockKey(Path raw) {
        try {
            return raw.toAbsolutePath().normalize().toString();
        } catch (Throwable ignored) {
            return raw.toString();
        }
    }

    @Override
    public String getScheme() {
        return delegate.getScheme();
    }

    @Override
    public FileSystem newFileSystem(URI uri, Map<String, ?> env) throws IOException {
        return wrapFs(delegate.newFileSystem(uri, env));
    }

    @Override
    public FileSystem getFileSystem(URI uri) {
        return wrapFs(delegate.getFileSystem(uri));
    }

    @Override
    public Path getPath(URI uri) {
        return wrap(delegate.getPath(uri));
    }

    @Override
    public FileSystem newFileSystem(Path path, Map<String, ?> env) throws IOException {
        throw new UnsupportedOperationException();
    }

    @Override
    public InputStream newInputStream(Path path, OpenOption... options) throws IOException {
        return delegate.newInputStream(unwrap(path), options);
    }

    @Override
    public OutputStream newOutputStream(Path path, OpenOption... options) throws IOException {
        return delegate.newOutputStream(unwrap(path), options);
    }

    @Override
    public FileChannel newFileChannel(Path path, Set<? extends OpenOption> options, FileAttribute<?>... attrs)
        throws IOException {
        Path raw = unwrap(path);
        return new MineWebFileChannel(delegate.newFileChannel(raw, options, attrs), lockKey(raw));
    }

    @Override
    public AsynchronousFileChannel newAsynchronousFileChannel(
        Path path, Set<? extends OpenOption> options, ExecutorService executor, FileAttribute<?>... attrs
    ) throws IOException {
        return delegate.newAsynchronousFileChannel(unwrap(path), options, executor, attrs);
    }

    @Override
    public SeekableByteChannel newByteChannel(Path path, Set<? extends OpenOption> options, FileAttribute<?>... attrs)
        throws IOException {
        Path raw = unwrap(path);
        SeekableByteChannel channel = delegate.newByteChannel(raw, options, attrs);
        if (channel instanceof FileChannel fc) {
            return new MineWebFileChannel(fc, lockKey(raw));
        }
        return channel;
    }

    @Override
    public DirectoryStream<Path> newDirectoryStream(Path dir, DirectoryStream.Filter<? super Path> filter)
        throws IOException {
        DirectoryStream.Filter<Path> wrappedFilter = filter == null
            ? entry -> true
            : entry -> filter.accept(wrap(entry));
        DirectoryStream<Path> rawStream = delegate.newDirectoryStream(unwrap(dir), wrappedFilter);
        return new DirectoryStream<>() {
            @Override
            public Iterator<Path> iterator() {
                Iterator<Path> it = rawStream.iterator();
                return new Iterator<>() {
                    @Override public boolean hasNext() { return it.hasNext(); }
                    @Override public Path next() { return wrap(it.next()); }
                    @Override public void remove() { it.remove(); }
                };
            }

            @Override
            public void close() throws IOException {
                rawStream.close();
            }
        };
    }

    private void ensureParentDirsExist(Path dir) throws IOException {
        if (dir == null || dir.getParent() == null) return;
        if (!delegate.exists(dir)) {
            ensureParentDirsExist(dir.getParent());
            try {
                delegate.createDirectory(dir);
            } catch (FileAlreadyExistsException ignored) {
            }
        }
    }

    @Override
    public void createDirectory(Path dir, FileAttribute<?>... attrs) throws IOException {
        Path raw = unwrap(dir);
        if (raw != null && raw.toString().startsWith(WRITABLE_SKINS_PREFIX)) {
            ensureParentDirsExist(raw.getParent());
        }
        delegate.createDirectory(raw, attrs);
    }

    @Override
    public void createSymbolicLink(Path link, Path target, FileAttribute<?>... attrs) throws IOException {
        delegate.createSymbolicLink(unwrap(link), unwrap(target), attrs);
    }

    @Override
    public void createLink(Path link, Path existing) throws IOException {
        delegate.createLink(unwrap(link), unwrap(existing));
    }

    @Override
    public void delete(Path path) throws IOException {
        delegate.delete(unwrap(path));
    }

    @Override
    public boolean deleteIfExists(Path path) throws IOException {
        return delegate.deleteIfExists(unwrap(path));
    }

    @Override
    public Path readSymbolicLink(Path link) throws IOException {
        return wrap(delegate.readSymbolicLink(unwrap(link)));
    }

    @Override
    public void copy(Path source, Path target, CopyOption... options) throws IOException {
        delegate.copy(unwrap(source), unwrap(target), options);
    }

    @Override
    public void move(Path source, Path target, CopyOption... options) throws IOException {
        delegate.move(unwrap(source), unwrap(target), options);
    }

    @Override
    public boolean isSameFile(Path path, Path path2) throws IOException {
        if (!(path instanceof MineWebPath) || !(path2 instanceof MineWebPath)) {
            return false;
        }
        return delegate.isSameFile(unwrap(path), unwrap(path2));
    }

    @Override
    public boolean isHidden(Path path) throws IOException {
        return delegate.isHidden(unwrap(path));
    }

    @Override
    public FileStore getFileStore(Path path) throws IOException {
        return delegate.getFileStore(unwrap(path));
    }

    @Override
    public void checkAccess(Path path, AccessMode... modes) throws IOException {
        delegate.checkAccess(unwrap(path), modes);
    }

    @Override
    public boolean exists(Path path, LinkOption... options) {
        return delegate.exists(unwrap(path), options);
    }

    @Override
    public <V extends FileAttributeView> V getFileAttributeView(Path path, Class<V> type, LinkOption... options) {
        return delegate.getFileAttributeView(unwrap(path), type, options);
    }

    @Override
    public <A extends BasicFileAttributes> A readAttributes(Path path, Class<A> type, LinkOption... options)
        throws IOException {
        return delegate.readAttributes(unwrap(path), type, options);
    }

    @Override
    public <A extends BasicFileAttributes> A readAttributesIfExists(Path path, Class<A> type, LinkOption... options)
        throws IOException {
        return delegate.readAttributesIfExists(unwrap(path), type, options);
    }

    @Override
    public Map<String, Object> readAttributes(Path path, String attributes, LinkOption... options) throws IOException {
        return delegate.readAttributes(unwrap(path), attributes, options);
    }

    @Override
    public void setAttribute(Path path, String attribute, Object value, LinkOption... options) throws IOException {
        delegate.setAttribute(unwrap(path), attribute, value, options);
    }

    private static final class MineWebFileSystem extends FileSystem {
        final MineWebFileSystemProvider provider;
        final FileSystem delegate;

        MineWebFileSystem(MineWebFileSystemProvider provider, FileSystem delegate) {
            this.provider = provider;
            this.delegate = delegate;
        }

        private MineWebPath wrap(Path path) {
            if (path == null) return null;
            return path instanceof MineWebPath mw ? mw : new MineWebPath(this, path);
        }

        @Override public FileSystemProvider provider() { return provider; }
        @Override public void close() throws IOException { delegate.close(); }
        @Override public boolean isOpen() { return delegate.isOpen(); }
        @Override public boolean isReadOnly() { return delegate.isReadOnly(); }
        @Override public String getSeparator() { return delegate.getSeparator(); }
        @Override public Iterable<FileStore> getFileStores() { return delegate.getFileStores(); }
        @Override public Set<String> supportedFileAttributeViews() { return delegate.supportedFileAttributeViews(); }
        @Override public WatchService newWatchService() throws IOException { return new MineWebWatchService(); }
        @Override public UserPrincipalLookupService getUserPrincipalLookupService() {
            return delegate.getUserPrincipalLookupService();
        }

        @Override
        public Iterable<Path> getRootDirectories() {
            List<Path> roots = new ArrayList<>();
            for (Path root : delegate.getRootDirectories()) {
                roots.add(wrap(root));
            }
            return roots;
        }

        @Override
        public Path getPath(String first, String... more) {
            return wrap(delegate.getPath(first, more));
        }

        @Override
        public PathMatcher getPathMatcher(String syntaxAndPattern) {
            PathMatcher raw = delegate.getPathMatcher(syntaxAndPattern);
            return path -> raw.matches(path instanceof MineWebPath mw ? mw.delegate : path);
        }
    }

    private static final class MineWebPath implements Path {
        final MineWebFileSystem fs;
        final Path delegate;

        MineWebPath(MineWebFileSystem fs, Path delegate) {
            this.fs = fs;
            this.delegate = delegate;
        }

        private Path wrap(Path path) {
            return path == null ? null : (path instanceof MineWebPath mw ? mw : new MineWebPath(fs, path));
        }

        private Path unwrapOther(Path other) {
            if (other == null) return null;
            if (other instanceof MineWebPath mw) return mw.delegate;
            throw new ProviderMismatchException("Expected MineWebPath, got " + other.getClass().getName());
        }

        @Override public FileSystem getFileSystem() { return fs; }
        @Override public boolean isAbsolute() { return delegate.isAbsolute(); }
        @Override public Path getRoot() { return wrap(delegate.getRoot()); }
        @Override public Path getFileName() { return wrap(delegate.getFileName()); }
        @Override public Path getParent() { return wrap(delegate.getParent()); }
        @Override public int getNameCount() { return delegate.getNameCount(); }
        @Override public Path getName(int index) { return wrap(delegate.getName(index)); }
        @Override public Path subpath(int beginIndex, int endIndex) { return wrap(delegate.subpath(beginIndex, endIndex)); }
        @Override public boolean startsWith(String other) { return delegate.startsWith(other); }
        @Override public boolean endsWith(String other) { return delegate.endsWith(other); }
        @Override public Path normalize() { return wrap(delegate.normalize()); }
        @Override public Path resolve(String other) { return wrap(delegate.resolve(other)); }
        @Override public Path resolveSibling(String other) { return wrap(delegate.resolveSibling(other)); }
        @Override public URI toUri() { return delegate.toUri(); }
        @Override public Path toAbsolutePath() { return wrap(delegate.toAbsolutePath()); }
        @Override public Path toRealPath(LinkOption... options) throws IOException {
            return wrap(fs.provider.remapPath(delegate).toRealPath(options));
        }
        @Override
        public File toFile() {
            if (fs == fs.provider.defaultFs) {
                return new File(fs.provider.remapPath(delegate).toString());
            }
            throw new UnsupportedOperationException("Path not associated with default file system.");
        }

        @Override
        public boolean startsWith(Path other) {
            return other instanceof MineWebPath mw && fs == mw.fs && delegate.startsWith(mw.delegate);
        }

        @Override
        public boolean endsWith(Path other) {
            return other instanceof MineWebPath mw && fs == mw.fs && delegate.endsWith(mw.delegate);
        }

        @Override
        public Path resolve(Path other) {
            return wrap(delegate.resolve(unwrapOther(other)));
        }

        @Override
        public Path resolveSibling(Path other) {
            return wrap(delegate.resolveSibling(unwrapOther(other)));
        }

        @Override
        public Path relativize(Path other) {
            return wrap(delegate.relativize(unwrapOther(other)));
        }

        @Override
        public WatchKey register(WatchService watcher, WatchEvent.Kind<?>[] events, WatchEvent.Modifier... modifiers)
            throws IOException {
            if (watcher instanceof MineWebWatchService mwWatcher) {
                return mwWatcher.registerDir(this);
            }
            return delegate.register(watcher, events, modifiers);
        }

        @Override
        public int compareTo(Path other) {
            if (!(other instanceof MineWebPath mw)) {
                throw new ClassCastException("Cannot compare MineWebPath with " + other.getClass().getName());
            }
            return delegate.compareTo(mw.delegate);
        }

        @Override
        public boolean equals(Object other) {
            return other == this || (other instanceof MineWebPath mw && fs == mw.fs && delegate.equals(mw.delegate));
        }

        @Override public int hashCode() { return delegate.hashCode(); }
        @Override public String toString() { return delegate.toString(); }
    }

    private static final class MineWebFileChannel extends FileChannel {
        private static final Map<String, List<MineWebFileLock>> ACTIVE_LOCKS = new HashMap<>();

        private final FileChannel delegate;
        private final String lockKey;
        private final List<MineWebFileLock> heldLocks = new ArrayList<>();

        MineWebFileChannel(FileChannel delegate, String lockKey) {
            this.delegate = delegate;
            this.lockKey = lockKey;
        }

        private void ensureOpen() throws ClosedChannelException {
            if (!isOpen()) throw new ClosedChannelException();
        }

        private static long endOf(long position, long size) {
            return position > Long.MAX_VALUE - size ? Long.MAX_VALUE : position + size;
        }

        private static boolean rangesOverlap(long p1, long s1, long p2, long s2) {
            return endOf(p1, s1) > p2 && endOf(p2, s2) > p1;
        }

        @Override
        public FileLock tryLock(long position, long size, boolean shared) throws IOException {
            ensureOpen();
            if (position < 0L || size < 0L) {
                throw new IllegalArgumentException("Negative position or size");
            }
            long effectiveSize = size == 0L ? (Long.MAX_VALUE - position) : Math.min(size, Long.MAX_VALUE - position);
            synchronized (ACTIVE_LOCKS) {
                List<MineWebFileLock> list = ACTIVE_LOCKS.get(lockKey);
                if (list != null) {
                    for (MineWebFileLock existing : list) {
                        if (!existing.isValid()) continue;
                        if (rangesOverlap(position, effectiveSize, existing.position(), existing.size())
                            && !(shared && existing.isShared())) {
                            if (existing.channel() == this) {
                                throw new OverlappingFileLockException();
                            }
                            return null;
                        }
                    }
                } else {
                    list = new ArrayList<>(2);
                    ACTIVE_LOCKS.put(lockKey, list);
                }
                MineWebFileLock lock = new MineWebFileLock(this, position, effectiveSize, shared, lockKey);
                list.add(lock);
                heldLocks.add(lock);
                return lock;
            }
        }

        @Override
        public FileLock lock(long position, long size, boolean shared) throws IOException {
            FileLock lock = tryLock(position, size, shared);
            if (lock == null) {
                throw new OverlappingFileLockException();
            }
            return lock;
        }

        void removeLock(MineWebFileLock lock) {
            synchronized (ACTIVE_LOCKS) {
                heldLocks.remove(lock);
                List<MineWebFileLock> list = ACTIVE_LOCKS.get(lockKey);
                if (list != null) {
                    list.remove(lock);
                    if (list.isEmpty()) {
                        ACTIVE_LOCKS.remove(lockKey);
                    }
                }
            }
        }

        @Override
        protected void implCloseChannel() throws IOException {
            synchronized (ACTIVE_LOCKS) {
                if (!heldLocks.isEmpty()) {
                    for (MineWebFileLock lock : new ArrayList<>(heldLocks)) {
                        lock.invalidate();
                    }
                    heldLocks.clear();
                }
            }
            delegate.close();
        }

        @Override public int read(ByteBuffer dst) throws IOException { return delegate.read(dst); }
        @Override public long read(ByteBuffer[] dsts, int offset, int length) throws IOException {
            return delegate.read(dsts, offset, length);
        }
        @Override public int write(ByteBuffer src) throws IOException { return delegate.write(src); }
        @Override public long write(ByteBuffer[] srcs, int offset, int length) throws IOException {
            return delegate.write(srcs, offset, length);
        }
        @Override public long position() throws IOException { return delegate.position(); }
        @Override public FileChannel position(long newPosition) throws IOException {
            delegate.position(newPosition);
            return this;
        }
        @Override public long size() throws IOException { return delegate.size(); }
        @Override public FileChannel truncate(long size) throws IOException {
            delegate.truncate(size);
            return this;
        }
        @Override public void force(boolean metaData) throws IOException { delegate.force(metaData); }
        @Override public long transferTo(long position, long count, WritableByteChannel target) throws IOException {
            return delegate.transferTo(position, count, target);
        }
        @Override public long transferFrom(ReadableByteChannel src, long position, long count) throws IOException {
            return delegate.transferFrom(src, position, count);
        }
        @Override public int read(ByteBuffer dst, long position) throws IOException {
            return delegate.read(dst, position);
        }
        @Override public int write(ByteBuffer src, long position) throws IOException {
            return delegate.write(src, position);
        }
        @Override public MappedByteBuffer map(MapMode mode, long position, long size) throws IOException {
            return delegate.map(mode, position, size);
        }
    }

    private static final class MineWebFileLock extends FileLock {
        private final MineWebFileChannel owner;
        private final String lockKey;
        private volatile boolean valid = true;

        MineWebFileLock(MineWebFileChannel channel, long position, long size, boolean shared, String lockKey) {
            super(channel, position, size, shared);
            this.owner = channel;
            this.lockKey = lockKey;
        }

        @Override
        public boolean isValid() {
            return valid && owner.isOpen();
        }

        void invalidate() {
            valid = false;
            synchronized (MineWebFileChannel.ACTIVE_LOCKS) {
                List<MineWebFileLock> list = MineWebFileChannel.ACTIVE_LOCKS.get(lockKey);
                if (list != null) {
                    list.remove(this);
                    if (list.isEmpty()) {
                        MineWebFileChannel.ACTIVE_LOCKS.remove(lockKey);
                    }
                }
            }
        }

        @Override
        public void release() throws IOException {
            if (!owner.isOpen()) {
                throw new ClosedChannelException();
            }
            if (valid) {
                valid = false;
                owner.removeLock(this);
            }
        }
    }

    /**
     * Pure-Java polling WatchService so Resource Packs / Datapacks screens never invoke
     * Linux inotify syscalls in CheerpJ, while still detecting live VFS uploads/deletions.
     */
    private static final class MineWebWatchService implements WatchService {
        private volatile boolean closed = false;
        private final List<PollingWatchKey> keys = new ArrayList<>();
        private long lastScanMs = 0L;

        synchronized WatchKey registerDir(Path dir) {
            PollingWatchKey key = new PollingWatchKey(dir);
            keys.add(key);
            return key;
        }

        @Override
        public void close() {
            closed = true;
            synchronized (this) {
                for (PollingWatchKey key : keys) {
                    key.cancel();
                }
                keys.clear();
            }
        }

        @Override
        public synchronized WatchKey poll() {
            if (closed) return null;
            long now = System.currentTimeMillis();
            if (now - lastScanMs < 500L) {
                return null;
            }
            lastScanMs = now;
            for (PollingWatchKey key : keys) {
                if (key.isValid() && key.checkForChanges()) {
                    return key;
                }
            }
            return null;
        }

        @Override
        public WatchKey poll(long timeout, TimeUnit unit) throws InterruptedException {
            WatchKey k = poll();
            if (k != null) return k;
            long ms = Math.min(250L, Math.max(0L, unit.toMillis(timeout)));
            if (ms > 0L) Thread.sleep(ms);
            return poll();
        }

        @Override
        public WatchKey take() throws InterruptedException {
            while (!closed) {
                WatchKey k = poll();
                if (k != null) return k;
                Thread.sleep(250L);
            }
            throw new java.nio.file.ClosedWatchServiceException();
        }
    }

    private static final class PollingWatchKey implements WatchKey {
        private final Path dir;
        private volatile boolean valid = true;
        private Map<String, Long> snapshot;
        private List<WatchEvent<?>> pending = new ArrayList<>();

        PollingWatchKey(Path dir) {
            this.dir = dir;
            this.snapshot = scanDir(dir);
        }

        private static Map<String, Long> scanDir(Path dir) {
            Map<String, Long> map = new HashMap<>();
            try (DirectoryStream<Path> ds = java.nio.file.Files.newDirectoryStream(dir)) {
                for (Path child : ds) {
                    Path fn = child.getFileName();
                    if (fn == null) continue;
                    long sig = 0L;
                    try {
                        sig = java.nio.file.Files.getLastModifiedTime(child).toMillis()
                            ^ (java.nio.file.Files.isDirectory(child) ? 1L : java.nio.file.Files.size(child) * 31L);
                    } catch (Throwable ignored) {}
                    map.put(fn.toString(), sig);
                }
            } catch (Throwable ignored) {}
            return map;
        }

        synchronized boolean checkForChanges() {
            Map<String, Long> next = scanDir(dir);
            if (next.equals(snapshot)) {
                return !pending.isEmpty();
            }
            List<WatchEvent<?>> events = new ArrayList<>();
            for (Map.Entry<String, Long> e : next.entrySet()) {
                Long prev = snapshot.get(e.getKey());
                if (prev == null) {
                    events.add(new SimpleWatchEvent(StandardWatchEventKinds.ENTRY_CREATE, dir.getFileSystem().getPath(e.getKey())));
                } else if (!prev.equals(e.getValue())) {
                    events.add(new SimpleWatchEvent(StandardWatchEventKinds.ENTRY_MODIFY, dir.getFileSystem().getPath(e.getKey())));
                }
            }
            for (String oldName : snapshot.keySet()) {
                if (!next.containsKey(oldName)) {
                    events.add(new SimpleWatchEvent(StandardWatchEventKinds.ENTRY_DELETE, dir.getFileSystem().getPath(oldName)));
                }
            }
            snapshot = next;
            pending.addAll(events);
            return !pending.isEmpty();
        }

        @Override public boolean isValid() { return valid; }
        @Override public synchronized List<WatchEvent<?>> pollEvents() {
            if (pending.isEmpty()) return Collections.emptyList();
            List<WatchEvent<?>> out = pending;
            pending = new ArrayList<>();
            return out;
        }
        @Override public boolean reset() { return valid; }
        @Override public void cancel() { valid = false; }
        @Override public Watchable watchable() { return dir; }
    }

    private static final class SimpleWatchEvent implements WatchEvent<Path> {
        private final Kind<Path> kind;
        private final Path context;
        SimpleWatchEvent(Kind<Path> kind, Path context) {
            this.kind = kind;
            this.context = context;
        }
        @Override public Kind<Path> kind() { return kind; }
        @Override public int count() { return 1; }
        @Override public Path context() { return context; }
    }
}
