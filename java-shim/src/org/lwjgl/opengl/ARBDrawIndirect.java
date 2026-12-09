package org.lwjgl.opengl;

public final class ARBDrawIndirect {
    private ARBDrawIndirect() {}

    public static final int GL_DRAW_INDIRECT_BUFFER = 36671;
    public static final int GL_DRAW_INDIRECT_BUFFER_BINDING = 36675;

    public static void glDrawArraysIndirect(int arg0, long arg1) {
        throw new UnsupportedOperationException("ARBDrawIndirect is unavailable in WebGL2");
    }

    public static void glDrawElementsIndirect(int arg0, int arg1, long arg2) {
        throw new UnsupportedOperationException("ARBDrawIndirect is unavailable in WebGL2");
    }
}
