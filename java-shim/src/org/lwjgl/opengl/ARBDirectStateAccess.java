package org.lwjgl.opengl;

import java.nio.ByteBuffer;

public final class ARBDirectStateAccess {
    private ARBDirectStateAccess() {}

    public static final int GL_TEXTURE_TARGET = 4102;
    public static final int GL_QUERY_TARGET = 33514;

    public static void glBlitNamedFramebuffer(int arg0, int arg1, int arg2, int arg3, int arg4, int arg5, int arg6, int arg7, int arg8, int arg9, int arg10, int arg11) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glCopyNamedBufferSubData(int arg0, int arg1, long arg2, long arg3, long arg4) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static int glCreateBuffers() {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static int glCreateFramebuffers() {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glFlushMappedNamedBufferRange(int arg0, long arg1, long arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static java.nio.ByteBuffer glMapNamedBufferRange(int arg0, long arg1, long arg2, int arg3) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedBufferData(int arg0, long arg1, int arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedBufferData(int arg0, ByteBuffer arg1, int arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedBufferStorage(int arg0, long arg1, int arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedBufferStorage(int arg0, ByteBuffer arg1, int arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedBufferSubData(int arg0, long arg1, ByteBuffer arg2) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static void glNamedFramebufferTexture(int arg0, int arg1, int arg2, int arg3) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }

    public static boolean glUnmapNamedBuffer(int arg0) {
        throw new UnsupportedOperationException("ARBDirectStateAccess is unavailable in WebGL2");
    }
}
