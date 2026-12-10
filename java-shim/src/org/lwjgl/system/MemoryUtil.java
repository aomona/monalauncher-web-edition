package org.lwjgl.system;

import org.lwjgl.PointerBuffer;

import java.lang.ref.ReferenceQueue;
import java.lang.ref.WeakReference;
import java.nio.*;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

public final class MemoryUtil {
    public static final long NULL = 0;
    private static final boolean LITTLE_ENDIAN = ByteOrder.nativeOrder() == ByteOrder.LITTLE_ENDIAN;
    public static final int ARRAY_TLC_SIZE = Configuration.ARRAY_TLC_SIZE.get(8192);
    static final ThreadLocal<byte[]> ARRAY_TLC_BYTE = ThreadLocal.withInitial(() -> new byte[ARRAY_TLC_SIZE]);
    static final ThreadLocal<char[]> ARRAY_TLC_CHAR = ThreadLocal.withInitial(() -> new char[ARRAY_TLC_SIZE]);
    private static final ReferenceQueue<Buffer> COLLECTED = new ReferenceQueue<>();
    private static final Map<BufferKey, Long> VIEWS = new HashMap<>();
    private static final MemoryAllocator ALLOCATOR = new MemoryAllocator() {
        public long malloc(long size) { return nmemAlloc(size); }
        public long calloc(long count, long size) { return nmemCalloc(count, size); }
        public long realloc(long address, long size) { return nmemRealloc(address, size); }
        public void free(long address) { nmemFree(address); }
    };

    private MemoryUtil() {}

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

    // Buffer.equals/hashCode depend on mutable contents and position, so use weak identity keys.
    private static final class BufferKey extends WeakReference<Buffer> {
        private final int hash;

        BufferKey(Buffer buffer, ReferenceQueue<Buffer> queue) {
            super(buffer, queue);
            hash = System.identityHashCode(buffer);
        }

        @Override public int hashCode() { return hash; }
        @Override public boolean equals(Object other) {
            if (other == this) return true;
            Buffer self = get();
            if (self == null) return false;
            if (other instanceof BufferKey key) return self == key.get();
            if (other instanceof LookupKey lookup) return self == lookup.target;
            return false;
        }
    }

    private static final class LookupKey {
        Buffer target;
        int hash;

        @Override public int hashCode() { return hash; }
        @Override public boolean equals(Object other) {
            if (other instanceof BufferKey key) return key.get() == target;
            if (other instanceof LookupKey lookup) return lookup.target == target;
            return other == this;
        }
    }

    private static final LookupKey LOOKUP_KEY = new LookupKey();

    private static synchronized <T extends Buffer> T register(T view, long addr) {
        expungeViews();
        VIEWS.put(new BufferKey(view, COLLECTED), addr);
        return view;
    }

    private static void expungeViews() {
        for (var key = COLLECTED.poll(); key != null; key = COLLECTED.poll()) {
            VIEWS.remove(key);
        }
    }

    private static long baseAddress(Buffer view) {
        if (view instanceof ByteBuffer bytes && bytes.hasArray()) {
            long addr = MemoryArena.addressOf(bytes.array(), bytes.arrayOffset());
            if (addr != 0) {
                return addr;
            }
        }
        return baseAddressFromViews(view);
    }

    private static synchronized long baseAddressFromViewsOrZero(Buffer view) {
        expungeViews();
        LOOKUP_KEY.target = view;
        LOOKUP_KEY.hash = System.identityHashCode(view);
        try {
            Long addr = VIEWS.get(LOOKUP_KEY);
            return addr != null ? addr : 0L;
        } finally {
            LOOKUP_KEY.target = null;
        }
    }

    private static synchronized long baseAddressFromViews(Buffer view) {
        long addr = baseAddressFromViewsOrZero(view);
        if (addr == 0L) {
            throw new IllegalArgumentException("Buffer is not backed by the native arena");
        }
        return addr;
    }

    public static long memAddressOrNull(ByteBuffer view) {
        if (view == null) return 0L;
        long base;
        if (view.hasArray()) {
            base = MemoryArena.addressOf(view.array(), view.arrayOffset());
            if (base == 0L) {
                base = baseAddressFromViewsOrZero(view);
            }
        } else {
            base = baseAddressFromViewsOrZero(view);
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
        return ByteBuffer.wrap(MemoryArena.slab(addr), MemoryArena.offset(addr), capacity)
            .slice().order(ByteOrder.nativeOrder());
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
        System.arraycopy(MemoryArena.slab(src), MemoryArena.offset(src),
            MemoryArena.slab(dst), MemoryArena.offset(dst), Math.toIntExact(size));
    }
    public static void memCopy(ByteBuffer src, ByteBuffer dst) {
        dst.duplicate().put(src.duplicate());
    }
    public static void memSet(long addr, int value, long bytes) {
        if (bytes == 0) return;
        int offset = MemoryArena.offset(addr);
        Arrays.fill(MemoryArena.slab(addr), offset, Math.addExact(offset, Math.toIntExact(bytes)), (byte) value);
    }
    public static void memSet(CustomBuffer<?> buffer, int value) {
        memSet(buffer.address(), value, (long) buffer.remaining() * buffer.sizeof());
    }
    public static byte memGetByte(long addr) { return MemoryArena.slab(addr)[MemoryArena.offset(addr)]; }
    public static short memGetShort(long addr) {
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        return LITTLE_ENDIAN
            ? (short) ((s[o] & 0xFF) | (s[o + 1] << 8))
            : (short) ((s[o] << 8) | (s[o + 1] & 0xFF));
    }
    public static int memGetInt(long addr) {
        byte[] s = MemoryArena.slab(addr);
        int o = MemoryArena.offset(addr);
        return LITTLE_ENDIAN
            ? (s[o] & 0xFF) | ((s[o + 1] & 0xFF) << 8) | ((s[o + 2] & 0xFF) << 16) | (s[o + 3] << 24)
            : (s[o] << 24) | ((s[o + 1] & 0xFF) << 16) | ((s[o + 2] & 0xFF) << 8) | (s[o + 3] & 0xFF);
    }
    public static float memGetFloat(long addr) { return Float.intBitsToFloat(memGetInt(addr)); }
    public static long memGetLong(long addr) {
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
    public static void memPutByte(long addr, byte value) { MemoryArena.slab(addr)[MemoryArena.offset(addr)] = value; }
    public static void memPutInt(long addr, int value) {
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
        byte[] slab = MemoryArena.slab(addr);
        int offset = MemoryArena.offset(addr);
        int end = offset;
        while (end < slab.length && slab[end] != 0) end++;
        return new String(slab, offset, end - offset, charset);
    }
    private static String decode(long addr, int size, Charset charset) {
        return addr == 0 ? null : new String(MemoryArena.slab(addr), MemoryArena.offset(addr), size, charset);
    }
    private static String decode(ByteBuffer buffer, Charset charset) {
        return buffer == null ? null : charset.decode(buffer.duplicate()).toString();
    }
    private static String decode(ByteBuffer buffer, int length, Charset charset) {
        if (buffer == null) return null;
        ByteBuffer slice = buffer.duplicate();
        slice.limit(Math.addExact(slice.position(), length));
        return charset.decode(slice).toString();
    }
    private static ByteBuffer encode(CharSequence text, boolean terminated, Charset charset) {
        byte[] bytes = text.toString().getBytes(charset);
        ByteBuffer result = memAlloc(bytes.length + (terminated ? 1 : 0));
        result.put(bytes);
        if (terminated) result.put((byte) 0);
        return result.flip();
    }
}
