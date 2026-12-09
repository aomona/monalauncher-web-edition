package org.lwjgl.sdl;

public final class SDLTimer {
    private static final long START_NANOS = System.nanoTime();

    private SDLTimer() {}

    public static long SDL_GetTicksNS() { return System.nanoTime() - START_NANOS; }
}
