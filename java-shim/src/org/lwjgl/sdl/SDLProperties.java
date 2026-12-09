package org.lwjgl.sdl;

public final class SDLProperties {
    private SDLProperties() {}

    public static long SDL_GetPointerProperty(int props, CharSequence name, long defaultValue) {
        return defaultValue;
    }
}
