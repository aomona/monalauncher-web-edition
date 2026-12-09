package org.lwjgl.sdl;

import java.nio.IntBuffer;
import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryUtil;

public final class SDLStdinc {
    private SDLStdinc() {}

    public static void SDL_free(IntBuffer buffer) { MemoryUtil.memFree(buffer); }
    public static void SDL_free(PointerBuffer buffer) { MemoryUtil.memFree(buffer); }
}
