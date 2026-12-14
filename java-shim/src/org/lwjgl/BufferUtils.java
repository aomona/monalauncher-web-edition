package org.lwjgl;

import org.lwjgl.system.CustomBuffer;
import org.lwjgl.system.MemoryUtil;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.CharBuffer;
import java.nio.DoubleBuffer;
import java.nio.FloatBuffer;
import java.nio.IntBuffer;
import java.nio.LongBuffer;
import java.nio.ShortBuffer;
import java.util.Arrays;

public final class BufferUtils {
    private BufferUtils() {}

    public static ByteBuffer createByteBuffer(int capacity) {
        return ByteBuffer.allocateDirect(capacity).order(ByteOrder.nativeOrder());
    }

    public static ShortBuffer createShortBuffer(int capacity) {
        return createByteBuffer(capacity << 1).asShortBuffer();
    }

    public static CharBuffer createCharBuffer(int capacity) {
        return createByteBuffer(capacity << 1).asCharBuffer();
    }

    public static IntBuffer createIntBuffer(int capacity) {
        return createByteBuffer(capacity << 2).asIntBuffer();
    }

    public static LongBuffer createLongBuffer(int capacity) {
        return createByteBuffer(capacity << 3).asLongBuffer();
    }

    public static FloatBuffer createFloatBuffer(int capacity) {
        return createByteBuffer(capacity << 2).asFloatBuffer();
    }

    public static DoubleBuffer createDoubleBuffer(int capacity) {
        return createByteBuffer(capacity << 3).asDoubleBuffer();
    }

    public static PointerBuffer createPointerBuffer(int capacity) {
        return PointerBuffer.allocateDirect(capacity);
    }

    public static void zeroBuffer(ByteBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), (byte) 0);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, (byte) 0);
            }
        }
    }

    public static void zeroBuffer(ShortBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), (short) 0);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, (short) 0);
            }
        }
    }

    public static void zeroBuffer(CharBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), '\0');
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, '\0');
            }
        }
    }

    public static void zeroBuffer(IntBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), 0);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, 0);
            }
        }
    }

    public static void zeroBuffer(FloatBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), 0f);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, 0f);
            }
        }
    }

    public static void zeroBuffer(LongBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), 0L);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, 0L);
            }
        }
    }

    public static void zeroBuffer(DoubleBuffer b) {
        if (b == null) return;
        if (b.hasArray()) {
            Arrays.fill(b.array(), b.arrayOffset() + b.position(), b.arrayOffset() + b.limit(), 0d);
        } else {
            for (int i = b.position(), lim = b.limit(); i < lim; i++) {
                b.put(i, 0d);
            }
        }
    }

    public static <T extends CustomBuffer<T>> void zeroBuffer(T b) {
        if (b == null) return;
        MemoryUtil.memSet(b, 0);
    }
}
