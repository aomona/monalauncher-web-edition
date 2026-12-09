package org.lwjgl.util.freetype;

import java.nio.ByteBuffer;
import java.util.Objects;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryUtil;

public final class FT_Bitmap {
    private int width;
    private int height;
    private int length;
    private long address;

    void update(int width, int height, byte[] bytes) {
        this.width = width;
        this.height = height;
        this.length = bytes == null ? 0 : bytes.length;
        if (length == 0) return;
        address = MemoryArena.realloc(address, length);
        System.arraycopy(bytes, 0, MemoryArena.slab(address), MemoryArena.offset(address), length);
    }
    void free() {
        MemoryArena.free(address);
        address = 0;
        length = 0;
    }
    public int width() { return width; }
    public int rows() { return height; }
    public byte pixel_mode() { return FreeType.FT_PIXEL_MODE_GRAY; }
    public ByteBuffer buffer(int capacity) {
        if (length == 0) return null;
        Objects.checkFromIndexSize(0, capacity, length);
        return MemoryUtil.memByteBuffer(address, capacity);
    }
}
