package org.lwjgl.stb;

import org.lwjgl.system.MemoryArena;

public final class STBImageResize {
    private STBImageResize() {}

    public static final int STBIR_1CHANNEL = 1;
    public static final int STBIR_2CHANNEL = 2;
    public static final int STBIR_RGB = 3;
    public static final int STBIR_BGR = 0;
    public static final int STBIR_4CHANNEL = 5;
    public static final int STBIR_RGBA = 4;
    public static final int STBIR_BGRA = 6;
    public static final int STBIR_ARGB = 7;
    public static final int STBIR_ABGR = 8;
    public static final int STBIR_RA = 9;
    public static final int STBIR_AR = 10;
    public static final int STBIR_RGBA_PM = 11;
    public static final int STBIR_BGRA_PM = 12;
    public static final int STBIR_ARGB_PM = 13;
    public static final int STBIR_ABGR_PM = 14;
    public static final int STBIR_RA_PM = 15;
    public static final int STBIR_AR_PM = 16;
    public static final int STBIR_RGBA_NO_AW = 11;
    public static final int STBIR_BGRA_NO_AW = 12;
    public static final int STBIR_ARGB_NO_AW = 13;
    public static final int STBIR_ABGR_NO_AW = 14;
    public static final int STBIR_RA_NO_AW = 15;
    public static final int STBIR_AR_NO_AW = 16;
    public static final int STBIR_EDGE_CLAMP = 0;
    public static final int STBIR_EDGE_REFLECT = 1;
    public static final int STBIR_EDGE_WRAP = 2;
    public static final int STBIR_EDGE_ZERO = 3;
    public static final int STBIR_FILTER_DEFAULT = 0;
    public static final int STBIR_FILTER_BOX = 1;
    public static final int STBIR_FILTER_TRIANGLE = 2;
    public static final int STBIR_FILTER_CUBICBSPLINE = 3;
    public static final int STBIR_FILTER_CATMULLROM = 4;
    public static final int STBIR_FILTER_MITCHELL = 5;
    public static final int STBIR_FILTER_POINT_SAMPLE = 6;
    public static final int STBIR_FILTER_OTHER = 7;
    public static final int STBIR_TYPE_UINT8 = 0;
    public static final int STBIR_TYPE_UINT8_SRGB = 1;
    public static final int STBIR_TYPE_UINT8_SRGB_ALPHA = 2;
    public static final int STBIR_TYPE_UINT16 = 3;
    public static final int STBIR_TYPE_FLOAT = 4;
    public static final int STBIR_TYPE_HALF_FLOAT = 5;

    public static long nstbir_resize_uint8_linear(long input, int inputW, int inputH, int inputStride,
                                                  long output, int outputW, int outputH, int outputStride, int layout) {
        int channels = switch (layout) {
            case STBIR_1CHANNEL -> 1;
            case STBIR_2CHANNEL, STBIR_RA, STBIR_AR, STBIR_RA_PM, STBIR_AR_PM -> 2;
            case STBIR_RGB, STBIR_BGR -> 3;
            case STBIR_RGBA, STBIR_BGRA, STBIR_ARGB, STBIR_ABGR, STBIR_RGBA_PM,
                 STBIR_BGRA_PM, STBIR_ARGB_PM, STBIR_ABGR_PM, STBIR_4CHANNEL -> 4;
            default -> 0;
        };
        if (channels == 0 || inputW <= 0 || inputH <= 0 || outputW <= 0 || outputH <= 0) return 0;
        int rowBytes = Math.multiplyExact(outputW, channels);
        int srcStride = inputStride == 0 ? Math.multiplyExact(inputW, channels) : inputStride;
        int dstStride = outputStride == 0 ? rowBytes : outputStride;
        byte[] result = StbBridge.resizeLinear(MemoryArena.slab(input), MemoryArena.offset(input), inputW, inputH,
            srcStride, outputW, outputH, dstStride, channels);
        int neededDstBytes = Math.multiplyExact(outputH - 1, dstStride) + rowBytes;
        if (result == null || result.length < neededDstBytes) return 0;
        if (output == 0) return MemoryArena.allocAndCopy(result);

        byte[] target = MemoryArena.slab(output);
        int targetOffset = MemoryArena.offset(output);
        for (int row = 0; row < outputH; row++) {
            int offset = Math.multiplyExact(row, dstStride);
            System.arraycopy(result, offset, target, targetOffset + offset, rowBytes);
        }
        return output;
    }
}
