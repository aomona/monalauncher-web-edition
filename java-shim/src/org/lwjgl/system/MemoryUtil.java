package org.lwjgl.system;

import org.lwjgl.PointerBuffer;

import java.lang.reflect.Field;
import java.lang.ref.ReferenceQueue;
import java.lang.ref.WeakReference;
import java.nio.*;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public final class MemoryUtil {
    public static final long NULL = 0;
    private static final long DIRECT_ADDR_TAG = 1L << 52;
    private static final long DIRECT_ADDR_MASK = DIRECT_ADDR_TAG - 1L;
    private static final ByteOrder NATIVE_ORDER = ByteOrder.nativeOrder();
    private static final boolean LITTLE_ENDIAN = NATIVE_ORDER == ByteOrder.LITTLE_ENDIAN;
    @SuppressWarnings("removal")
    private static final sun.misc.Unsafe UNSAFE = initUnsafe();
    private static final long BUFFER_ADDRESS_OFFSET = initBufferAddressOffset(UNSAFE);
    private static final long BYTE_ARRAY_BASE_OFFSET = UNSAFE != null ? UNSAFE.arrayBaseOffset(byte[].class) : 0L;
    public static final int ARRAY_TLC_SIZE = Configuration.ARRAY_TLC_SIZE.get(8192);
    static final ThreadLocal<byte[]> ARRAY_TLC_BYTE = ThreadLocal.withInitial(() -> new byte[ARRAY_TLC_SIZE]);
    static final ThreadLocal<char[]> ARRAY_TLC_CHAR = ThreadLocal.withInitial(() -> new char[ARRAY_TLC_SIZE]);
    private static final ReferenceQueue<Buffer> COLLECTED = new ReferenceQueue<>();
    private static final BufferKey TOMBSTONE = new BufferKey(null, null, 0, 0L);
    private static BufferKey[] viewTable = new BufferKey[64];
    private static int viewMask = 63;
    private static int viewSize = 0;
    private static int viewOccupied = 0;
    private static volatile int VIEWS_COUNT = 0;
    private static final MemoryAllocator ALLOCATOR = new MemoryAllocator() {
        public long malloc(long size) { return nmemAlloc(size); }
        public long calloc(long count, long size) { return nmemCalloc(count, size); }
        public long realloc(long address, long size) { return nmemRealloc(address, size); }
        public void free(long address) { nmemFree(address); }
    };

    private MemoryUtil() {}

    @SuppressWarnings("removal")
    private static sun.misc.Unsafe initUnsafe() {
        try {
            Field f = sun.misc.Unsafe.class.getDeclaredField("theUnsafe");
            f.setAccessible(true);
            return (sun.misc.Unsafe) f.get(null);
        } catch (Throwable ignored) {
            return null;
        }
    }

    @SuppressWarnings({"removal", "deprecation"})
    private static long initBufferAddressOffset(sun.misc.Unsafe unsafe) {
        if (unsafe == null) {
            return -1L;
        }
        try {
            Field f = Buffer.class.getDeclaredField("address");
            return unsafe.objectFieldOffset(f);
        } catch (Throwable ignored) {
            return -1L;
        }
    }

    public static boolean isDirectAddress(long addr) {
        return (addr & DIRECT_ADDR_TAG) != 0L;
    }

    public static void copyDirectToArray(long directAddr, byte[] dst, int dstOffset, int length) {
        if (length <= 0) return;
        if (UNSAFE == null) {
            throw new IllegalStateException("Unsafe unavailable for direct buffer access");
        }
        UNSAFE.copyMemory(null, directAddr & DIRECT_ADDR_MASK, dst, BYTE_ARRAY_BASE_OFFSET + dstOffset, length);
    }

    private static long directBaseAddressOrZero(Buffer view) {
        if (view != null && view.isDirect() && UNSAFE != null && BUFFER_ADDRESS_OFFSET >= 0L) {
            long raw = UNSAFE.getLong(view, BUFFER_ADDRESS_OFFSET);
            if (raw != 0L) {
                return DIRECT_ADDR_TAG | (raw & DIRECT_ADDR_MASK);
            }
        }
        return 0L;
    }

    static final class LazyInit {
        static final MemoryAllocator ALLOCATOR_IMPL = MemoryUtil.ALLOCATOR;
        static final MemoryAllocator ALLOCATOR = MemoryUtil.ALLOCATOR;
        private LazyInit() {}
    }

    public interface MemoryAllocator {
        long malloc(long size);
        long calloc(long count, long size);
        long realloc(long address, long size);
        void free(long address);
        default long aligned_alloc(long alignment, long size) { return malloc(size); }
        default void aligned_free(long ptr) { free(ptr); }
    }

    // Buffer.equals/hashCode depend on mutable contents and position, so use weak identity keys
    // storing the primitive native address directly to avoid Long boxing and HashMap$Node churn.
    private static final class BufferKey extends WeakReference<Buffer> {
        final int hash;
        final long addr;

        BufferKey(Buffer buffer, ReferenceQueue<Buffer> queue, int hash, long addr) {
            super(buffer, queue);
            this.hash = hash;
            this.addr = addr;
        }
    }

    private static int mixIdentityHash(int h) {
        h ^= h >>> 16;
        h *= 0x7feb352d;
        h ^= h >>> 15;
        return h;
    }

    private static synchronized <T extends Buffer> T register(T view, long addr) {
        expungeViews();
        if ((viewOccupied + 1) * 10 >= viewTable.length * 7) {
            rehashViews();
        }
        int h = mixIdentityHash(System.identityHashCode(view));
        BufferKey[] table = viewTable;
        int mask = viewMask;
        int idx = h & mask;
        int firstSlot = -1;
        while (true) {
            BufferKey k = table[idx];
            if (k == null) {
                int target = firstSlot >= 0 ? firstSlot : idx;
                if (firstSlot < 0) viewOccupied++;
                table[target] = new BufferKey(view, COLLECTED, h, addr);
                viewSize++;
                VIEWS_COUNT = viewSize;
                return view;
            }
            if (k == TOMBSTONE) {
                if (firstSlot < 0) firstSlot = idx;
            } else {
                Buffer ref = k.get();
                if (ref == view) {
                    table[idx] = new BufferKey(view, COLLECTED, h, addr);
                    return view;
                }
                if (ref == null) {
                    table[idx] = TOMBSTONE;
                    viewSize--;
                    VIEWS_COUNT = viewSize;
                    if (firstSlot < 0) firstSlot = idx;
                }
            }
            idx = (idx + 1) & mask;
        }
    }

    private static void expungeViews() {
        BufferKey dead;
        while ((dead = (BufferKey) COLLECTED.poll()) != null) {
            BufferKey[] table = viewTable;
            int mask = viewMask;
            int idx = dead.hash & mask;
            while (true) {
                BufferKey k = table[idx];
                if (k == null) break;
                if (k == dead) {
                    table[idx] = TOMBSTONE;
                    viewSize--;
                    VIEWS_COUNT = viewSize;
                    break;
                }
                idx = (idx + 1) & mask;
            }
        }
    }

    private static void rehashViews() {
        BufferKey[] old = viewTable;
        int live = 0;
        for (int i = 0; i < old.length; i++) {
            BufferKey k = old[i];
            if (k != null && k != TOMBSTONE && k.get() != null) {
                live++;
            }
        }
        int newCap = Math.max(64, Integer.highestOneBit(Math.max(32, live * 2) - 1) << 2);
        BufferKey[] next = new BufferKey[newCap];
        int nextMask = newCap - 1;
        int nextSize = 0;
        for (int i = 0; i < old.length; i++) {
            BufferKey k = old[i];
            if (k != null && k != TOMBSTONE && k.get() != null) {
                int idx = k.hash & nextMask;
                while (next[idx] != null) {
                    idx = (idx + 1) & nextMask;
                }
                next[idx] = k;
                nextSize++;
            }
        }
        viewTable = next;
        viewMask = nextMask;
        viewSize = nextSize;
        viewOccupied = nextSize;
        VIEWS_COUNT = nextSize;
    }

    private static long baseAddress(Buffer view) {
        if (view instanceof ByteBuffer bytes && bytes.hasArray()) {
            long addr = MemoryArena.addressOf(bytes.array(), bytes.arrayOffset());
            if (addr != 0) {
                return addr;
            }
        }
        long viewAddr = baseAddressFromViewsOrZero(view);
        if (viewAddr != 0L) {
            return viewAddr;
        }
        long directAddr = directBaseAddressOrZero(view);
        if (directAddr != 0L) {
            return directAddr;
        }
        throw new IllegalArgumentException("Buffer is not backed by the native arena");
    }

    private static long baseAddressFromViewsOrZero(Buffer view) {
        if (VIEWS_COUNT == 0) {
            return 0L;
        }
        return baseAddressFromViewsOrZeroLocked(view);
    }

    private static synchronized long baseAddressFromViewsOrZeroLocked(Buffer view) {
        expungeViews();
        if (viewSize == 0) {
            return 0L;
        }
        int h = mixIdentityHash(System.identityHashCode(view));
        BufferKey[] table = viewTable;
        int mask = viewMask;
        int idx = h & mask;
        while (true) {
            BufferKey k = table[idx];
            if (k == null) {
                return 0L;
            }
            if (k != TOMBSTONE && k.hash == h && k.get() == view) {
                return k.addr;
            }
            idx = (idx + 1) & mask;
        }
    }

    public static long memAddressOrNull(ByteBuffer view) {
        if (view == null) return 0L;
        long base;
        if (view.hasArray()) {
            base = MemoryArena.addressOf(view.array(), view.arrayOffset());
            if (base != 0L) {
                return base + view.position();
            }
            if (VIEWS_COUNT == 0) {
                return 0L;
            }
            base = baseAddressFromViewsOrZeroLocked(view);
        } else {
            if (VIEWS_COUNT == 0) {
                return 0L;
            }
            base = baseAddressFromViewsOrZeroLocked(view);
        }
        return base == 0L ? 0L : base + view.position();
    }

    public static MemoryAllocator getAllocator() { return ALLOCATOR; }
    public static MemoryAllocator getAllocator(boolean debug) { return ALLOCATOR; }
    public static long nmemAlloc(long size) { return MemoryArena.alloc(Math.toIntExact(size)); }
    public static long nmemAllocChecked(long size) {
        long addr = nmemAlloc(size);
        if (addr == 0L) throw new OutOfMemoryError("Failed to allocate " + size + " bytes");
        return addr;
    }
    public static long nmemCalloc(long count, long size) {
        return MemoryArena.calloc(Math.toIntExact(Math.multiplyExact(count, size)));
    }
    public static long nmemCallocChecked(long count, long size) {
        long addr = nmemCalloc(count, size);
        if (addr == 0L) throw new OutOfMemoryError("Failed to calloc " + count + " * " + size + " bytes");
        return addr;
    }
    public static long nmemRealloc(long addr, long size) {
        return MemoryArena.realloc(addr, Math.toIntExact(size));
    }
    public static void nmemFree(long addr) { MemoryArena.free(addr); }

    public static ByteBuffer memByteBuffer(long addr, int capacity) {
        return MemoryArena.slabBuffer(addr).slice(MemoryArena.offset(addr), capacity).order(NATIVE_ORDER);
    }
    public static ByteBuffer memByteBuffer(IntBuffer buffer) {
        return memByteBuffer(memAddress(buffer), Math.multiplyExact(buffer.remaining(), Integer.BYTES));
    }
    public static ByteBuffer memByteBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memByteBuffer(addr, capacity);
    }
    public static ByteBuffer memByteBufferNT1(long addr) {
        byte[] slab = MemoryArena.slab(addr);
        int offset = MemoryArena.offset(addr);
        int end = offset;
        while (end < slab.length && slab[end] != 0) end++;
        return memByteBuffer(addr, end - offset);
    }
    public static ByteBuffer memByteBufferNT1Safe(long addr) {
        return addr == 0L ? null : memByteBufferNT1(addr);
    }
    public static ShortBuffer memShortBuffer(long addr, int capacity) {
        return register(memByteBuffer(addr, Math.multiplyExact(capacity, Short.BYTES)).asShortBuffer(), addr);
    }
    public static ShortBuffer memShortBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memShortBuffer(addr, capacity);
    }
    public static IntBuffer memIntBuffer(long addr, int capacity) {
        return register(memByteBuffer(addr, Math.multiplyExact(capacity, Integer.BYTES)).asIntBuffer(), addr);
    }
    public static IntBuffer memIntBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memIntBuffer(addr, capacity);
    }
    public static FloatBuffer memFloatBuffer(long addr, int capacity) {
        return register(memByteBuffer(addr, Math.multiplyExact(capacity, Float.BYTES)).asFloatBuffer(), addr);
    }
    public static FloatBuffer memFloatBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memFloatBuffer(addr, capacity);
    }
    public static LongBuffer memLongBuffer(long addr, int capacity) {
        return register(memByteBuffer(addr, Math.multiplyExact(capacity, Long.BYTES)).asLongBuffer(), addr);
    }
    public static LongBuffer memLongBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memLongBuffer(addr, capacity);
    }
    public static DoubleBuffer memDoubleBuffer(long addr, int capacity) {
        return register(memByteBuffer(addr, Math.multiplyExact(capacity, Double.BYTES)).asDoubleBuffer(), addr);
    }
    public static DoubleBuffer memDoubleBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : memDoubleBuffer(addr, capacity);
    }
    public static PointerBuffer memPointerBuffer(long addr, int capacity) {
        return PointerBuffer.create(addr, capacity);
    }
    public static PointerBuffer memPointerBufferSafe(long addr, int capacity) {
        return addr == 0L ? null : PointerBuffer.create(addr, capacity);
    }

    public static long memAddress0(ByteBuffer buffer) { return baseAddress(buffer); }
    public static long memAddress(ByteBuffer buffer) { return baseAddress(buffer) + buffer.position(); }
    public static long memAddress(ShortBuffer buffer) {
        return baseAddress(buffer) + (long) buffer.position() * Short.BYTES;
    }
    public static long memAddress(IntBuffer buffer) {
        return baseAddress(buffer) + (long) buffer.position() * Integer.BYTES;
    }
    public static long memAddress(FloatBuffer buffer) {
        return baseAddress(buffer) + (long) buffer.position() * Float.BYTES;
    }
    public static long memAddress(LongBuffer buffer) {
        return baseAddress(buffer) + (long) buffer.position() * Long.BYTES;
    }
    public static long memAddress(DoubleBuffer buffer) {
        return baseAddress(buffer) + (long) buffer.position() * Double.BYTES;
    }
    public static long memAddress(CustomBuffer<?> buffer) { return buffer.address(); }
    public static long memAddress(Pointer pointer) { return pointer.address(); }

    public static long memAddressSafe(ByteBuffer buffer) { return buffer == null ? 0L : memAddress(buffer); }
    public static long memAddressSafe(IntBuffer buffer) { return buffer == null ? 0L : memAddress(buffer); }
    public static long memAddressSafe(FloatBuffer buffer) { return buffer == null ? 0L : memAddress(buffer); }
    public static long memAddressSafe(LongBuffer buffer) { return buffer == null ? 0L : memAddress(buffer); }
    public static long memAddressSafe(Pointer pointer) { return pointer == null ? 0L : pointer.address(); }

    public static ByteBuffer memAlloc(int size) { return memByteBuffer(MemoryArena.alloc(size), size); }
    public static ByteBuffer memCalloc(int size) { return memByteBuffer(MemoryArena.calloc(size), size); }
    public static IntBuffer memAllocInt(int size) {
        return memIntBuffer(nmemAlloc((long) size * Integer.BYTES), size);
    }
    public static PointerBuffer memAllocPointer(int size) {
        return PointerBuffer.create(nmemAlloc((long) size * Pointer.POINTER_SIZE), size);
    }
    public static void memFree(ByteBuffer buffer) {
        if (buffer != null) nmemFree(baseAddress(buffer));
    }
    public static void memFree(IntBuffer buffer) {
        if (buffer != null) nmemFree(baseAddress(buffer));
    }
    public static void memFree(CustomBuffer<?> buffer) {
        if (buffer != null) buffer.free();
    }
    public static ByteBuffer memRealloc(ByteBuffer buffer, int size) {
        long addr = nmemRealloc(buffer == null ? 0 : baseAddress(buffer), size);
        return memByteBuffer(addr, size).position(buffer == null ? 0 : Math.min(buffer.position(), size));
    }
    public static PointerBuffer memRealloc(PointerBuffer buffer, int size) {
        long addr = nmemRealloc(buffer == null ? 0 : buffer.address0(), (long) size * Pointer.POINTER_SIZE);
        return PointerBuffer.create(addr, size).position(buffer == null ? 0 : Math.min(buffer.position(), size));
    }
    public static ByteBuffer memSlice(ByteBuffer buffer, int offset, int capacity) {
        return buffer.slice(Math.addExact(buffer.position(), offset), capacity).order(buffer.order());
    }
    public static void memCopy(long src, long dst, long size) {
        if (size == 0) return;
        boolean srcDirect = isDirectAddress(src);
        boolean dstDirect = isDirectAddress(dst);
        if (!srcDirect && !dstDirect) {
            System.arraycopy(MemoryArena.slab(src), MemoryArena.offset(src),
                MemoryArena.slab(dst), MemoryArena.offset(dst), Math.toIntExact(size));
            return;
        }
        if (UNSAFE == null) {
            throw new IllegalStateException("Unsafe unavailable for direct buffer copy");
        }
        if (srcDirect && dstDirect) {
            UNSAFE.copyMemory(null, src & DIRECT_ADDR_MASK, null, dst & DIRECT_ADDR_MASK, size);
        } else if (srcDirect) {
            UNSAFE.copyMemory(null, src & DIRECT_ADDR_MASK,
                MemoryArena.slab(dst), BYTE_ARRAY_BASE_OFFSET + MemoryArena.offset(dst), size);
        } else {
            UNSAFE.copyMemory(MemoryArena.slab(src), BYTE_ARRAY_BASE_OFFSET + MemoryArena.offset(src),
                null, dst & DIRECT_ADDR_MASK, size);
        }
    }
    public static void memCopy(ByteBuffer src, ByteBuffer dst) {
        if (src.hasArray() && dst.hasArray()) {
            int len = src.remaining();
            if (len > dst.remaining()) {
                throw new BufferOverflowException();
            }
            if (len > 0) {
                System.arraycopy(src.array(), src.arrayOffset() + src.position(),
                    dst.array(), dst.arrayOffset() + dst.position(), len);
            }
            return;
        }
        dst.duplicate().put(src.duplicate());
    }
    public static void memSet(long addr, int value, long bytes) {
        if (bytes == 0) return;
        if (isDirectAddress(addr)) {
            UNSAFE.setMemory(null, addr & DIRECT_ADDR_MASK, bytes, (byte) value);
            return;
        }
        int offset = MemoryArena.offset(addr);
        Arrays.fill(MemoryArena.slab(addr), offset, Math.addExact(offset, Math.toIntExact(bytes)), (byte) value);
    }
    public static void memSet(CustomBuffer<?> buffer, int value) {
        memSet(buffer.address(), value, (long) buffer.remaining() * buffer.sizeof());
    }
    public static byte memGetByte(long addr) {
        if (isDirectAddress(addr)) {
            return (byte) UNSAFE.getByte(addr & DIRECT_ADDR_MASK);
        }
        return MemoryArena.slab(addr)[MemoryArena.offset(addr)];
    }
    public static short memGetShort(long addr) {
        if (isDirectAddress(addr)) {
            long raw = addr & DIRECT_ADDR_MASK;
            int b0 = UNSAFE.getByte(raw) & 0xFF;
            int b1 = UNSAFE.getByte(raw + 1L) & 0xFF;
            return LITTLE_ENDIAN ? (short) (b0 | (b1 << 8)) : (short) ((b0 << 8) | b1);
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        return LITTLE_ENDIAN
            ? (short) ((s[o] & 0xFF) | (s[o + 1] << 8))
            : (short) ((s[o] << 8) | (s[o + 1] & 0xFF));
    }
    public static int memGetInt(long addr) {
        if (isDirectAddress(addr)) {
            long raw = addr & DIRECT_ADDR_MASK;
            if ((raw & 3L) == 0L) {
                return UNSAFE.getInt(raw);
            }
            int b0 = UNSAFE.getByte(raw) & 0xFF;
            int b1 = UNSAFE.getByte(raw + 1L) & 0xFF;
            int b2 = UNSAFE.getByte(raw + 2L) & 0xFF;
            int b3 = UNSAFE.getByte(raw + 3L) & 0xFF;
            return LITTLE_ENDIAN
                ? (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
                : ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3);
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        return LITTLE_ENDIAN
            ? (s[o] & 0xFF) | ((s[o + 1] & 0xFF) << 8) | ((s[o + 2] & 0xFF) << 16) | (s[o + 3] << 24)
            : (s[o] << 24) | ((s[o + 1] & 0xFF) << 16) | ((s[o + 2] & 0xFF) << 8) | (s[o + 3] & 0xFF);
    }
    public static float memGetFloat(long addr) { return Float.intBitsToFloat(memGetInt(addr)); }
    public static double memGetDouble(long addr) { return Double.longBitsToDouble(memGetLong(addr)); }
    public static long memGetLong(long addr) {
        if (isDirectAddress(addr)) {
            int lo = memGetInt(addr);
            int hi = memGetInt(addr + 4L);
            return LITTLE_ENDIAN
                ? ((lo & 0xFFFFFFFFL) | ((long) hi << 32))
                : (((long) lo << 32) | (hi & 0xFFFFFFFFL));
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        if (LITTLE_ENDIAN) {
            return (s[o] & 0xFFL)
                | ((s[o + 1] & 0xFFL) << 8)
                | ((s[o + 2] & 0xFFL) << 16)
                | ((s[o + 3] & 0xFFL) << 24)
                | ((s[o + 4] & 0xFFL) << 32)
                | ((s[o + 5] & 0xFFL) << 40)
                | ((s[o + 6] & 0xFFL) << 48)
                | ((long) s[o + 7] << 56);
        }
        return ((long) s[o] << 56)
            | ((s[o + 1] & 0xFFL) << 48)
            | ((s[o + 2] & 0xFFL) << 40)
            | ((s[o + 3] & 0xFFL) << 32)
            | ((s[o + 4] & 0xFFL) << 24)
            | ((s[o + 5] & 0xFFL) << 16)
            | ((s[o + 6] & 0xFFL) << 8)
            | (s[o + 7] & 0xFFL);
    }
    public static long memGetCLong(long addr) { return memGetLong(addr); }
    public static long memGetAddress(long addr) { return memGetLong(addr); }
    public static void memPutByte(long addr, byte value) {
        if (isDirectAddress(addr)) {
            UNSAFE.putByte(addr & DIRECT_ADDR_MASK, value);
            return;
        }
        MemoryArena.slab(addr)[MemoryArena.offset(addr)] = value;
    }
    public static void memPutInt(long addr, int value) {
        if (isDirectAddress(addr)) {
            UNSAFE.putInt(addr & DIRECT_ADDR_MASK, value);
            return;
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        if (LITTLE_ENDIAN) {
            s[o] = (byte) value;
            s[o + 1] = (byte) (value >>> 8);
            s[o + 2] = (byte) (value >>> 16);
            s[o + 3] = (byte) (value >>> 24);
        } else {
            s[o] = (byte) (value >>> 24);
            s[o + 1] = (byte) (value >>> 16);
            s[o + 2] = (byte) (value >>> 8);
            s[o + 3] = (byte) value;
        }
    }
    public static void memPutLong(long addr, long value) {
        if (isDirectAddress(addr)) {
            UNSAFE.putLong(addr & DIRECT_ADDR_MASK, value);
            return;
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        if (LITTLE_ENDIAN) {
            s[o] = (byte) value;
            s[o + 1] = (byte) (value >>> 8);
            s[o + 2] = (byte) (value >>> 16);
            s[o + 3] = (byte) (value >>> 24);
            s[o + 4] = (byte) (value >>> 32);
            s[o + 5] = (byte) (value >>> 40);
            s[o + 6] = (byte) (value >>> 48);
            s[o + 7] = (byte) (value >>> 56);
        } else {
            s[o] = (byte) (value >>> 56);
            s[o + 1] = (byte) (value >>> 48);
            s[o + 2] = (byte) (value >>> 40);
            s[o + 3] = (byte) (value >>> 32);
            s[o + 4] = (byte) (value >>> 24);
            s[o + 5] = (byte) (value >>> 16);
            s[o + 6] = (byte) (value >>> 8);
            s[o + 7] = (byte) value;
        }
    }
    public static void memPutCLong(long addr, long value) { memPutLong(addr, value); }
    public static void memPutAddress(long addr, long value) { memPutLong(addr, value); }
    public static void memPutShort(long addr, short value) {
        if (isDirectAddress(addr)) {
            long raw = addr & DIRECT_ADDR_MASK;
            if (LITTLE_ENDIAN) {
                UNSAFE.putByte(raw, (byte) value);
                UNSAFE.putByte(raw + 1L, (byte) (value >>> 8));
            } else {
                UNSAFE.putByte(raw, (byte) (value >>> 8));
                UNSAFE.putByte(raw + 1L, (byte) value);
            }
            return;
        }
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        if (LITTLE_ENDIAN) {
            s[o] = (byte) value;
            s[o + 1] = (byte) (value >>> 8);
        } else {
            s[o] = (byte) (value >>> 8);
            s[o + 1] = (byte) value;
        }
    }
    public static void memPutFloat(long addr, float value) { memPutInt(addr, Float.floatToRawIntBits(value)); }
    public static void memPutDouble(long addr, double value) { memPutLong(addr, Double.doubleToRawLongBits(value)); }

    public static String memASCII(long addr) { return decodeTerminated(addr, StandardCharsets.US_ASCII); }
    public static String memASCIISafe(long addr) { return addr == 0L ? null : decodeTerminated(addr, StandardCharsets.US_ASCII); }
    public static String memASCII(long addr, int size) { return decode(addr, size, StandardCharsets.US_ASCII); }
    public static String memASCII(ByteBuffer buffer) { return decode(buffer, StandardCharsets.US_ASCII); }
    public static String memASCII(ByteBuffer buffer, int length) { return decode(buffer, length, StandardCharsets.US_ASCII); }
    public static String memUTF8(long addr) { return decodeTerminated(addr, StandardCharsets.UTF_8); }
    public static String memUTF8Safe(long addr) { return addr == 0L ? null : decodeTerminated(addr, StandardCharsets.UTF_8); }
    public static String memUTF8(long addr, int size) { return decode(addr, size, StandardCharsets.UTF_8); }
    public static String memUTF8(ByteBuffer buffer) { return decode(buffer, StandardCharsets.UTF_8); }
    public static String memUTF8(ByteBuffer buffer, int length) { return decode(buffer, length, StandardCharsets.UTF_8); }
    public static ByteBuffer memUTF8(CharSequence text) { return memUTF8(text, true); }
    public static ByteBuffer memUTF8(CharSequence text, boolean terminated) {
        return encode(text, terminated, StandardCharsets.UTF_8);
    }
    public static ByteBuffer memASCII(CharSequence text) {
        return memASCII(text, true);
    }
    public static ByteBuffer memASCII(CharSequence text, boolean terminated) {
        return encode(text, terminated, StandardCharsets.US_ASCII);
    }
    private static String decodeTerminated(long addr, Charset charset) {
        if (addr == 0) return null;
        if (isDirectAddress(addr)) {
            long raw = addr & DIRECT_ADDR_MASK;
            int len = 0;
            while (UNSAFE.getByte(raw + len) != 0) len++;
            byte[] copy = new byte[len];
            if (len > 0) copyDirectToArray(addr, copy, 0, len);
            return new String(copy, charset);
        }
        byte[] slab = MemoryArena.slab(addr);
        int offset = MemoryArena.offset(addr);
        int end = offset;
        while (end < slab.length && slab[end] != 0) end++;
        return new String(slab, offset, end - offset, charset);
    }
    private static String decode(long addr, int size, Charset charset) {
        if (addr == 0) return null;
        if (isDirectAddress(addr)) {
            byte[] copy = new byte[size];
            if (size > 0) copyDirectToArray(addr, copy, 0, size);
            return new String(copy, charset);
        }
        return new String(MemoryArena.slab(addr), MemoryArena.offset(addr), size, charset);
    }
    private static String decode(ByteBuffer buffer, Charset charset) {
        if (buffer == null) return null;
        if (buffer.hasArray()) {
            return new String(buffer.array(), buffer.arrayOffset() + buffer.position(), buffer.remaining(), charset);
        }
        return charset.decode(buffer.duplicate()).toString();
    }
    private static String decode(ByteBuffer buffer, int length, Charset charset) {
        if (buffer == null) return null;
        if (buffer.hasArray() && length >= 0 && length <= buffer.remaining()) {
            return new String(buffer.array(), buffer.arrayOffset() + buffer.position(), length, charset);
        }
        ByteBuffer slice = buffer.duplicate();
        slice.limit(Math.addExact(slice.position(), length));
        return charset.decode(slice).toString();
    }
    private static ByteBuffer encode(CharSequence text, boolean terminated, Charset charset) {
        int len = text.length();
        int extra = terminated ? 1 : 0;
        if (charset == StandardCharsets.US_ASCII || charset == StandardCharsets.UTF_8) {
            boolean ascii = true;
            for (int i = 0; i < len; i++) {
                if (text.charAt(i) >= 128) {
                    ascii = false;
                    break;
                }
            }
            if (ascii) {
                int total = len + extra;
                long addr = MemoryArena.alloc(total);
                byte[] slab = MemoryArena.slab(addr);
                int off = MemoryArena.offset(addr);
                for (int i = 0; i < len; i++) {
                    slab[off + i] = (byte) text.charAt(i);
                }
                if (terminated) slab[off + len] = 0;
                return memByteBuffer(addr, total);
            }
        }
        byte[] bytes = text.toString().getBytes(charset);
        int total = bytes.length + extra;
        long addr = MemoryArena.alloc(total);
        byte[] slab = MemoryArena.slab(addr);
        int off = MemoryArena.offset(addr);
        System.arraycopy(bytes, 0, slab, off, bytes.length);
        if (terminated) slab[off + bytes.length] = 0;
        return memByteBuffer(addr, total);
    }
}
