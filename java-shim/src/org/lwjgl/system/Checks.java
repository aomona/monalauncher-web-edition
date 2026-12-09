package org.lwjgl.system;

import org.lwjgl.PointerBuffer;

import java.nio.Buffer;
import java.nio.ByteBuffer;
import java.nio.FloatBuffer;
import java.nio.IntBuffer;
import java.util.Objects;

public final class Checks {
    public static final boolean CHECKS = false;
    public static final boolean DEBUG = false;
    public static final boolean DEBUG_FUNCTIONS = false;

    private Checks() {}

    public static long check(long ptr) {
        if (ptr == 0L) {
            throw new NullPointerException("Native pointer is NULL");
        }
        return ptr;
    }

    public static long check(int index, int length) {
        Objects.checkIndex(index, length);
        return Integer.toUnsignedLong(index);
    }

    public static void check(Buffer buf, int size) {
        if (buf.remaining() < size) {
            throw new IllegalArgumentException("Number of remaining buffer elements is " + buf.remaining() + ", must be at least " + size);
        }
    }

    public static void check(CustomBuffer<?> buf, int size) {
        if (buf.remaining() < size) {
            throw new IllegalArgumentException("Number of remaining buffer elements is " + buf.remaining() + ", must be at least " + size);
        }
    }

    public static void check(int[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void check(long[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void check(float[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void checkGT(Buffer buf, int size) {
        if (buf.remaining() <= size) {
            throw new IllegalArgumentException("Number of remaining buffer elements is " + buf.remaining() + ", must be greater than " + size);
        }
    }

    public static void checkNT1(ByteBuffer buf) {
        int pos = buf.position();
        int lim = buf.limit();
        for (int i = pos; i < lim; i++) {
            if (buf.get(i) == 0) {
                return;
            }
        }
        throw new IllegalArgumentException("Missing null termination");
    }

    public static void checkNT1Safe(ByteBuffer buf) {
        if (buf != null) {
            checkNT1(buf);
        }
    }

    public static void checkSafe(Buffer buf, int size) {
        if (buf != null) {
            check(buf, size);
        }
    }

    public static void checkSafe(CustomBuffer<?> buf, int size) {
        if (buf != null) {
            check(buf, size);
        }
    }

    public static void checkSafe(int[] buf, int size) {
        if (buf != null) {
            check(buf, size);
        }
    }

    public static void checkSafe(long[] buf, int size) {
        if (buf != null) {
            check(buf, size);
        }
    }

    public static int remainingSafe(Buffer buf) {
        return buf == null ? 0 : buf.remaining();
    }

    public static int remainingSafe(CustomBuffer<?> buf) {
        return buf == null ? 0 : buf.remaining();
    }

    public static int lengthSafe(int[] buf) { return buf == null ? 0 : buf.length; }
    public static int lengthSafe(short[] buf) { return buf == null ? 0 : buf.length; }

    public static void check(Buffer buf, long size) {
        if (buf.remaining() < size) {
            throw new IllegalArgumentException("Number of remaining buffer elements is " + buf.remaining() + ", must be at least " + size);
        }
    }

    public static void check(byte[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void check(double[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void check(short[] buf, int size) {
        if (buf.length < size) {
            throw new IllegalArgumentException("Array length is " + buf.length + ", must be at least " + size);
        }
    }

    public static void checkSafe(float[] buf, int size) {
        if (buf != null) {
            check(buf, size);
        }
    }

    public static void checkNT(IntBuffer buf) {
        int pos = buf.position();
        int lim = buf.limit();
        for (int i = pos; i < lim; i++) {
            if (buf.get(i) == 0) return;
        }
        throw new IllegalArgumentException("Missing null termination");
    }

    public static void checkNT(int[] buf) {
        for (int v : buf) {
            if (v == 0) return;
        }
        throw new IllegalArgumentException("Missing null termination");
    }

    public static void checkNT(PointerBuffer buf) {
        int pos = buf.position();
        int lim = buf.limit();
        for (int i = pos; i < lim; i++) {
            if (buf.get(i) == 0L) return;
        }
        throw new IllegalArgumentException("Missing null termination");
    }

    public static void checkNTSafe(IntBuffer buf) {
        if (buf != null) checkNT(buf);
    }

    public static void checkNTSafe(int[] buf) {
        if (buf != null) checkNT(buf);
    }

    public static void checkNTSafe(FloatBuffer buf) {
        if (buf != null) {
            int pos = buf.position();
            int lim = buf.limit();
            for (int i = pos; i < lim; i++) {
                if (buf.get(i) == 0.0f) return;
            }
            throw new IllegalArgumentException("Missing null termination");
        }
    }

    public static void checkNTSafe(float[] buf) {
        if (buf != null) {
            for (float v : buf) {
                if (v == 0.0f) return;
            }
            throw new IllegalArgumentException("Missing null termination");
        }
    }

    public static boolean checkFunctions(FunctionProvider provider, long[] caps, int[] indices, String... functions) {
        return false;
    }

    public static boolean reportMissing(String api, String function) {
        return false;
    }
}
