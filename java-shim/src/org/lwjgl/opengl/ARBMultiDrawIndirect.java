package org.lwjgl.opengl;

public final class ARBMultiDrawIndirect {
    private ARBMultiDrawIndirect() {}

    public static void glMultiDrawArraysIndirect(int arg0, long arg1, int arg2, int arg3) {
        throw new UnsupportedOperationException("ARBMultiDrawIndirect is unavailable in WebGL2");
    }

    public static void glMultiDrawElementsIndirect(int arg0, int arg1, long arg2, int arg3, int arg4) {
        throw new UnsupportedOperationException("ARBMultiDrawIndirect is unavailable in WebGL2");
    }
}
