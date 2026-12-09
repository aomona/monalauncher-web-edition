package org.lwjgl.stb;

public final class StbBridge {
    private StbBridge() {}

    public static native byte[] loadFromMemory(byte[] slab, int offset, int len, int[] outXYComp, int desiredComp);
    public static native String getFailureReason();
    public static native byte[] resizeLinear(byte[] srcSlab, int srcOff, int srcW, int srcH, int srcStride, int dstW, int dstH, int dstStride, int numChannels);
    public static native byte[] encodePng(byte[] slab, int offset, int w, int h, int comp, int strideBytes);
}
