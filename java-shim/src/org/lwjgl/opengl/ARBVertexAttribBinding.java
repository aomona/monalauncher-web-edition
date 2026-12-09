package org.lwjgl.opengl;

public final class ARBVertexAttribBinding {
    private ARBVertexAttribBinding() {}

    public static final int GL_VERTEX_ATTRIB_BINDING = 33492;
    public static final int GL_VERTEX_ATTRIB_RELATIVE_OFFSET = 33493;
    public static final int GL_VERTEX_BINDING_DIVISOR = 33494;
    public static final int GL_VERTEX_BINDING_OFFSET = 33495;
    public static final int GL_VERTEX_BINDING_STRIDE = 33496;
    public static final int GL_VERTEX_BINDING_BUFFER = 36687;
    public static final int GL_MAX_VERTEX_ATTRIB_RELATIVE_OFFSET = 33497;
    public static final int GL_MAX_VERTEX_ATTRIB_BINDINGS = 33498;

    public static void glBindVertexBuffer(int arg0, int arg1, long arg2, int arg3) {
        throw new UnsupportedOperationException("ARBVertexAttribBinding is unavailable in WebGL2");
    }

    public static void glVertexAttribBinding(int arg0, int arg1) {
        throw new UnsupportedOperationException("ARBVertexAttribBinding is unavailable in WebGL2");
    }

    public static void glVertexAttribFormat(int arg0, int arg1, int arg2, boolean arg3, int arg4) {
        throw new UnsupportedOperationException("ARBVertexAttribBinding is unavailable in WebGL2");
    }

    public static void glVertexAttribIFormat(int arg0, int arg1, int arg2, int arg3) {
        throw new UnsupportedOperationException("ARBVertexAttribBinding is unavailable in WebGL2");
    }

    public static void glVertexBindingDivisor(int arg0, int arg1) {
        throw new UnsupportedOperationException("ARBVertexAttribBinding is unavailable in WebGL2");
    }
}
