package org.lwjgl.sdl;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;
import org.lwjgl.system.StructBuffer;

public final class SDL_Rect extends Struct<SDL_Rect> {
    public static final int SIZEOF = 4 * Integer.BYTES;
    private SDL_Rect(long address) { super(address); }
    public static SDL_Rect malloc(MemoryStack stack) { return new SDL_Rect(stack.nmalloc(4, SIZEOF)); }
    public static Buffer malloc(int capacity, MemoryStack stack) {
        return new Buffer(stack.nmalloc(4, Math.multiplyExact(capacity, SIZEOF)), capacity);
    }
    @Override public int sizeof() { return SIZEOF; }
    private ByteBuffer data() { return MemoryUtil.memByteBuffer(address(), SIZEOF); }
    public int x() { return data().getInt(0); }
    public int y() { return data().getInt(4); }
    public int w() { return data().getInt(8); }
    public int h() { return data().getInt(12); }
    public SDL_Rect set(int x, int y, int w, int h) {
        data().putInt(0, x).putInt(4, y).putInt(8, w).putInt(12, h);
        return this;
    }

    public static final class Buffer extends StructBuffer<SDL_Rect, Buffer> {
        private Buffer(long address, int capacity) { super(address, capacity); }
        @Override protected Buffer view(long address, int capacity) { return new Buffer(address, capacity); }
        @Override protected SDL_Rect element(long address) { return new SDL_Rect(address); }
        @Override public int sizeof() { return SIZEOF; }
        public Buffer x(int value) { get(position()).data().putInt(0, value); return this; }
        public Buffer y(int value) { get(position()).data().putInt(4, value); return this; }
        public Buffer w(int value) { get(position()).data().putInt(8, value); return this; }
        public Buffer h(int value) { get(position()).data().putInt(12, value); return this; }
    }
}
