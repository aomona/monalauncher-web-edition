package org.lwjgl.sdl;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;
import org.lwjgl.system.StructBuffer;

public final class SDL_MessageBoxButtonData extends Struct<SDL_MessageBoxButtonData> {
    public static final int SIZEOF = 16;
    private SDL_MessageBoxButtonData(long address) { super(address); }
    public static Buffer calloc(int capacity, MemoryStack stack) {
        return new Buffer(stack.ncalloc(8, capacity, SIZEOF), capacity);
    }
    @Override public int sizeof() { return SIZEOF; }
    public SDL_MessageBoxButtonData buttonID(int buttonID) {
        MemoryUtil.memPutInt(address() + 4, buttonID);
        return this;
    }
    public SDL_MessageBoxButtonData text(ByteBuffer text) {
        MemoryUtil.memPutAddress(address() + 8, MemoryUtil.memAddress(text));
        return this;
    }
    public int buttonID() { return MemoryUtil.memGetInt(address() + 4); }
    public String textString() { return MemoryUtil.memUTF8(MemoryUtil.memGetAddress(address() + 8)); }

    public static final class Buffer extends StructBuffer<SDL_MessageBoxButtonData, Buffer> {
        private Buffer(long address, int capacity) { super(address, capacity); }
        @Override protected Buffer view(long address, int capacity) { return new Buffer(address, capacity); }
        @Override protected SDL_MessageBoxButtonData element(long address) { return new SDL_MessageBoxButtonData(address); }
        @Override public int sizeof() { return SIZEOF; }
    }
}
