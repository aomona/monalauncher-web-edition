package org.lwjgl.opengl;

import java.nio.ByteBuffer;

public final class ARBBufferStorage {
    private ARBBufferStorage() {}

    public static final int GL_MAP_PERSISTENT_BIT = 64;
    public static final int GL_MAP_COHERENT_BIT = 128;
    public static final int GL_DYNAMIC_STORAGE_BIT = 256;
    public static final int GL_CLIENT_STORAGE_BIT = 512;
    public static final int GL_BUFFER_IMMUTABLE_STORAGE = 33311;
    public static final int GL_BUFFER_STORAGE_FLAGS = 33312;
    public static final int GL_CLIENT_MAPPED_BUFFER_BARRIER_BIT = 16384;

    public static void glBufferStorage(int arg0, long arg1, int arg2) {
        throw new UnsupportedOperationException("ARBBufferStorage is unavailable in WebGL2");
    }

    public static void glBufferStorage(int arg0, ByteBuffer arg1, int arg2) {
        throw new UnsupportedOperationException("ARBBufferStorage is unavailable in WebGL2");
    }
}
