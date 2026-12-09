package org.lwjgl.opengl;

public final class ARBClipControl {
    private ARBClipControl() {}

    public static final int GL_LOWER_LEFT = 36001;
    public static final int GL_UPPER_LEFT = 36002;
    public static final int GL_NEGATIVE_ONE_TO_ONE = 37726;
    public static final int GL_ZERO_TO_ONE = 37727;
    public static final int GL_CLIP_ORIGIN = 37724;
    public static final int GL_CLIP_DEPTH_MODE = 37725;

    public static void glClipControl(int source, int type) {
        throw new UnsupportedOperationException("ARBClipControl is unavailable in WebGL2");
    }
}
