package org.lwjgl.stb;

import org.lwjgl.system.Callback;
import org.lwjgl.system.MemoryArena;

public final class STBImageWrite {
    private STBImageWrite() {}

    public static int nstbi_write_png_to_func(long callbackId, long context, int width, int height, int components,
                                             long pixels, int strideBytes) {
        STBIWriteCallbackI callback = Callback.get(callbackId);
        if (callback == null) return 0;
        int stride = strideBytes == 0 ? Math.multiplyExact(width, components) : strideBytes;
        byte[] png = StbBridge.encodePng(MemoryArena.slab(pixels), MemoryArena.offset(pixels), width, height,
            components, stride);
        if (png == null) return 0;
        long address = MemoryArena.allocAndCopy(png);
        try {
            callback.invoke(context, address, png.length);
            return 1;
        } finally {
            MemoryArena.free(address);
        }
    }
}
