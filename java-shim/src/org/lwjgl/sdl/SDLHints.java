package org.lwjgl.sdl;

public final class SDLHints {
    private SDLHints() {}

    public static final String SDL_HINT_APP_NAME = "SDL_APP_NAME";
    public static final String SDL_HINT_MOUSE_RELATIVE_MODE_CENTER = "SDL_MOUSE_RELATIVE_MODE_CENTER";
    public static final String SDL_HINT_VIDEO_ALLOW_SCREENSAVER = "SDL_VIDEO_ALLOW_SCREENSAVER";
    public static final String SDL_HINT_VIDEO_DRIVER = "SDL_VIDEO_DRIVER";
    public static final String SDL_HINT_VIDEO_X11_NET_WM_BYPASS_COMPOSITOR = "SDL_VIDEO_X11_NET_WM_BYPASS_COMPOSITOR";
    public static final String SDL_HINT_WINDOWS_CLOSE_ON_ALT_F4 = "SDL_WINDOWS_CLOSE_ON_ALT_F4";

    public static boolean SDL_SetHint(CharSequence name, CharSequence value) { return true; }
}
