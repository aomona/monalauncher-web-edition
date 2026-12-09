package org.lwjgl.sdl;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;

public final class SDL_DisplayMode extends Struct<SDL_DisplayMode> {
    public static final int SIZEOF = 40;
    private SDL_DisplayMode(long address) { super(address); }

    public static SDL_DisplayMode create(long address) { return new SDL_DisplayMode(address); }
    public static SDL_DisplayMode calloc() { return create(MemoryArena.calloc(SIZEOF)); }
    public static SDL_DisplayMode malloc(MemoryStack stack) { return create(stack.nmalloc(8, SIZEOF)); }
    @Override public int sizeof() { return SIZEOF; }
    private ByteBuffer data() { return MemoryUtil.memByteBuffer(address(), SIZEOF); }

    SDL_DisplayMode set(int display, int format, int width, int height, float refresh) {
        data().putInt(0, display).putInt(4, format).putInt(8, width).putInt(12, height)
            .putFloat(16, 1.0f).putFloat(20, refresh);
        return this;
    }
    public int displayID() { return data().getInt(0); }
    public int format() { return data().getInt(4); }
    public int w() { return data().getInt(8); }
    public int h() { return data().getInt(12); }
    public float refresh_rate() { return data().getFloat(20); }
}
