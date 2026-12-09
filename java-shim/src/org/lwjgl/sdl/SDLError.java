package org.lwjgl.sdl;

public final class SDLError {
    private SDLError() {}

    public static String SDL_GetError() { return SdlBridge.getError(); }
}
