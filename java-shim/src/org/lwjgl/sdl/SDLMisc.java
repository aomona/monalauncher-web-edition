package org.lwjgl.sdl;

public final class SDLMisc {
    private SDLMisc() {}

    public static boolean SDL_OpenURL(CharSequence url) { return SdlBridge.openURL(url.toString()); }
}
