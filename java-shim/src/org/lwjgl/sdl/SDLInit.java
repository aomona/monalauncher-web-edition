package org.lwjgl.sdl;

public final class SDLInit {
    private SDLInit() {}

    public static final int SDL_INIT_AUDIO = 16;
    public static final int SDL_INIT_VIDEO = 32;
    public static final int SDL_INIT_JOYSTICK = 512;
    public static final int SDL_INIT_HAPTIC = 4096;
    public static final int SDL_INIT_GAMEPAD = 8192;
    public static final int SDL_INIT_EVENTS = 16384;
    public static final int SDL_INIT_SENSOR = 32768;
    public static final int SDL_INIT_CAMERA = 65536;
    public static final int SDL_APP_CONTINUE = 0;
    public static final int SDL_APP_SUCCESS = 1;
    public static final int SDL_APP_FAILURE = 2;
    public static final String SDL_PROP_APP_METADATA_NAME_STRING = "SDL.app.metadata.name";
    public static final String SDL_PROP_APP_METADATA_VERSION_STRING = "SDL.app.metadata.version";
    public static final String SDL_PROP_APP_METADATA_IDENTIFIER_STRING = "SDL.app.metadata.identifier";
    public static final String SDL_PROP_APP_METADATA_CREATOR_STRING = "SDL.app.metadata.creator";
    public static final String SDL_PROP_APP_METADATA_COPYRIGHT_STRING = "SDL.app.metadata.copyright";
    public static final String SDL_PROP_APP_METADATA_URL_STRING = "SDL.app.metadata.url";
    public static final String SDL_PROP_APP_METADATA_TYPE_STRING = "SDL.app.metadata.type";

    public static boolean SDL_Init(int flags) { return SdlBridge.init(flags); }
    public static void SDL_Quit() {
        try {
            SdlBridge.quit();
        } finally {
            SDLVideo.clear();
        }
    }
    public static boolean SDL_SetAppMetadataProperty(CharSequence name, CharSequence value) { return true; }
}
