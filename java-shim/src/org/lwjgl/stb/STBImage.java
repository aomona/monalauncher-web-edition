package org.lwjgl.stb;

import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryUtil;

public final class STBImage {
    private STBImage() {}

    public static final int STBI_default = 0;
    public static final int STBI_grey = 1;
    public static final int STBI_grey_alpha = 2;
    public static final int STBI_rgb = 3;
    public static final int STBI_rgb_alpha = 4;

    private static final ThreadLocal<String> FAILURE = new ThreadLocal<>();

    public static String stbi_failure_reason() { return FAILURE.get(); }
    public static void nstbi_image_free(long pixels) { MemoryArena.free(pixels); }
    public static ByteBuffer stbi_load_from_memory(ByteBuffer input, IntBuffer width, IntBuffer height,
                                                    IntBuffer channels, int desiredChannels) {
        byte[] slab;
        int offset;
        int length = input.remaining();
        if (input.hasArray()) {
            slab = input.array();
            offset = input.arrayOffset() + input.position();
        } else {
            slab = new byte[length];
            input.duplicate().get(slab);
            offset = 0;
        }
        int[] info = new int[3];
        byte[] decoded = StbBridge.loadFromMemory(slab, offset, length, info, desiredChannels);
        if (decoded == null) {
            FAILURE.set(StbBridge.getFailureReason());
            return null;
        }
        FAILURE.remove();
        if (width != null) width.put(width.position(), info[0]);
        if (height != null) height.put(height.position(), info[1]);
        if (channels != null) channels.put(channels.position(), info[2]);
        return MemoryUtil.memByteBuffer(MemoryArena.allocAndCopy(decoded), decoded.length);
    }
}
