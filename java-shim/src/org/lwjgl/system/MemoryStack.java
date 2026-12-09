package org.lwjgl.system;

import org.lwjgl.PointerBuffer;

import java.nio.*;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Thread-local bump-pointer stack backed by a single MemoryArena block, with overflow fallback. */
public final class MemoryStack implements AutoCloseable {
    public static final boolean BITS64 = Pointer.BITS64;
    public static final int POINTER_SIZE = Pointer.POINTER_SIZE;
    public static final int POINTER_SHIFT = Pointer.POINTER_SHIFT;
    private static final int STACK_SIZE = 64 * 1024;
    private static final ThreadLocal<MemoryStack> CURRENT = ThreadLocal.withInitial(MemoryStack::new);
    private final long baseAddress;
    private final byte[] slab;
    private final int baseOffset;
    private int pointer = STACK_SIZE;
    private int[] frames = new int[64];
    private int frameIndex = 0;
    private long[] overflowAddrs;
    private int[] overflowDepths;
    private int overflowCount = 0;

    public MemoryStack() {
        this.baseAddress = MemoryArena.alloc(STACK_SIZE);
        this.slab = MemoryArena.slab(this.baseAddress);
        this.baseOffset = MemoryArena.offset(this.baseAddress);
    }

    public static MemoryStack stackGet() { return CURRENT.get(); }
    public static MemoryStack stackPush() { return stackGet().push(); }
    public MemoryStack push() {
        if (frameIndex == frames.length) {
            frames = Arrays.copyOf(frames, frames.length * 2);
        }
        frames[frameIndex++] = pointer;
        return this;
    }
    @Override public void close() {
        if (frameIndex <= 0) {
            throw new IllegalStateException("MemoryStack frame underflow");
        }
        int depth = frameIndex;
        pointer = frames[--frameIndex];
        while (overflowCount > 0 && overflowDepths[overflowCount - 1] >= depth) {
            MemoryArena.free(overflowAddrs[--overflowCount]);
        }
    }

    public int getPointer() { return pointer; }

    public long nmalloc(int alignment, int size) {
        if (alignment < 1 || (alignment & (alignment - 1)) != 0) {
            throw new IllegalArgumentException("Alignment must be a positive power of two");
        }
        if (size < 0) {
            throw new IllegalArgumentException("Negative allocation size: " + size);
        }
        long raw = (baseAddress + pointer) - size;
        long aligned = raw & -(long) alignment;
        long delta = aligned - baseAddress;
        if (delta >= 0L) {
            pointer = (int) delta;
            return aligned;
        }
        int padding = Math.max(0, alignment - 16);
        long base = MemoryArena.alloc(Math.addExact(size, padding));
        if (overflowAddrs == null) {
            overflowAddrs = new long[4];
            overflowDepths = new int[4];
        } else if (overflowCount == overflowAddrs.length) {
            overflowAddrs = Arrays.copyOf(overflowAddrs, overflowCount * 2);
            overflowDepths = Arrays.copyOf(overflowDepths, overflowCount * 2);
        }
        overflowAddrs[overflowCount] = base;
        overflowDepths[overflowCount] = frameIndex;
        overflowCount++;
        return (base + alignment - 1L) & -(long) alignment;
    }
    public long ncalloc(int alignment, int count, int size) {
        int bytes = Math.multiplyExact(count, size);
        long addr = nmalloc(alignment, bytes);
        if (bytes > 0) {
            long off = addr - baseAddress;
            if (off >= 0L && off + bytes <= STACK_SIZE) {
                int start = baseOffset + (int) off;
                Arrays.fill(slab, start, start + bytes, (byte) 0);
            } else {
                MemoryUtil.memSet(addr, 0, bytes);
            }
        }
        return addr;
    }
    public ByteBuffer malloc(int size) { return MemoryUtil.memByteBuffer(nmalloc(1, size), size); }
    public ByteBuffer calloc(int size) { return MemoryUtil.memByteBuffer(ncalloc(1, size, 1), size); }
    public IntBuffer mallocInt(int size) {
        return MemoryUtil.memIntBuffer(nmalloc(Integer.BYTES, Math.multiplyExact(size, Integer.BYTES)), size);
    }
    public IntBuffer callocInt(int size) {
        return MemoryUtil.memIntBuffer(ncalloc(Integer.BYTES, size, Integer.BYTES), size);
    }
    public FloatBuffer mallocFloat(int size) {
        return MemoryUtil.memFloatBuffer(nmalloc(Float.BYTES, Math.multiplyExact(size, Float.BYTES)), size);
    }
    public FloatBuffer callocFloat(int size) {
        return MemoryUtil.memFloatBuffer(ncalloc(Float.BYTES, size, Float.BYTES), size);
    }
    public LongBuffer mallocLong(int size) {
        return MemoryUtil.memLongBuffer(nmalloc(Long.BYTES, Math.multiplyExact(size, Long.BYTES)), size);
    }
    public LongBuffer callocLong(int size) {
        return MemoryUtil.memLongBuffer(ncalloc(Long.BYTES, size, Long.BYTES), size);
    }
    public DoubleBuffer callocDouble(int size) {
        return MemoryUtil.memDoubleBuffer(ncalloc(Double.BYTES, size, Double.BYTES), size);
    }
    public PointerBuffer mallocPointer(int size) {
        return PointerBuffer.create(nmalloc(Pointer.POINTER_SIZE, Math.multiplyExact(size, Pointer.POINTER_SIZE)), size);
    }
    public PointerBuffer callocPointer(int size) {
        return PointerBuffer.create(ncalloc(Pointer.POINTER_SIZE, size, Pointer.POINTER_SIZE), size);
    }
    public IntBuffer ints(int a) { return mallocInt(1).put(0, a); }
    public IntBuffer ints(int a, int b) { return mallocInt(2).put(0, a).put(1, b); }
    public LongBuffer longs(long a) { return mallocLong(1).put(0, a); }
    public long nint(int value) { long addr = nmalloc(Integer.BYTES, Integer.BYTES); MemoryUtil.memPutInt(addr, value); return addr; }
    public long npointer(long value) { long addr = nmalloc(Pointer.POINTER_SIZE, Pointer.POINTER_SIZE); MemoryUtil.memPutAddress(addr, value); return addr; }
    public PointerBuffer pointers(long value) { return mallocPointer(1).put(0, value); }
    public ByteBuffer ASCII(CharSequence text) { return encode(text, true, StandardCharsets.US_ASCII); }
    public ByteBuffer UTF8(CharSequence text) { return UTF8(text, true); }
    public ByteBuffer UTF8(CharSequence text, boolean terminated) {
        return encode(text, terminated, StandardCharsets.UTF_8);
    }
    public int nUTF8(CharSequence text, boolean terminated) {
        ByteBuffer buf = UTF8(text, terminated);
        return buf.remaining();
    }
    public int nUTF8Safe(CharSequence text, boolean terminated) {
        return text == null ? 0 : nUTF8(text, terminated);
    }
    private ByteBuffer encode(CharSequence text, boolean terminated, Charset charset) {
        byte[] bytes = text.toString().getBytes(charset);
        ByteBuffer result = malloc(bytes.length + (terminated ? 1 : 0));
        result.put(bytes);
        if (terminated) result.put((byte) 0);
        return result.flip();
    }
}
