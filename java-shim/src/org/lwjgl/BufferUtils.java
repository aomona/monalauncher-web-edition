package org.lwjgl;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

public final class BufferUtils {
    private BufferUtils() {}
    public static ByteBuffer createByteBuffer(int capacity) {
        return ByteBuffer.allocate(capacity).order(ByteOrder.nativeOrder());
    }
}
