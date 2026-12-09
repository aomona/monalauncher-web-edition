package org.lwjgl.sdl;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.Struct;

public final class SDL_Surface extends Struct<SDL_Surface> {
    private static final int SIZEOF = 64;
    private final int width;
    private final int height;
    private final int format;
    private final int pitch;

    SDL_Surface(int width, int height, int format, ByteBuffer pixels, int pitch) {
        super(MemoryArena.alloc(SIZEOF), pixels);
        this.width = width;
        this.height = height;
        this.format = format;
        this.pitch = pitch;
    }

    @Override public int sizeof() { return SIZEOF; }
    public int w() { return width; }
    public int h() { return height; }
    public int format() { return format; }
    public int pitch() { return pitch; }
    public ByteBuffer pixels() { return container; }
}
