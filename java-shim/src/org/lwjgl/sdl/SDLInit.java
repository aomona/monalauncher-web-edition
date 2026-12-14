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

    private static volatile int initializedFlags;

    public static boolean SDL_Init(int flags) {
        boolean ok = SdlBridge.init(flags);
        if (ok) initializedFlags |= flags;
        return ok;
    }

    public static boolean SDL_InitSubSystem(int flags) {
        int unsupported = SDL_INIT_GAMEPAD | SDL_INIT_JOYSTICK | SDL_INIT_HAPTIC | SDL_INIT_SENSOR | SDL_INIT_CAMERA;
        int supported = flags & ~unsupported;
        if (supported == 0) {
            // Gamepad/joystick/haptic/sensor/camera are not exposed through the SDL native bridge;
            // browser gamepad support is handled directly by the MineWeb UI layer.
            return false;
        }
        boolean ok = SdlBridge.init(supported);
        if (ok) initializedFlags |= supported;
        return ok && (flags & unsupported) == 0;
    }

    public static void SDL_QuitSubSystem(int flags) {
        initializedFlags &= ~flags;
    }

    public static int SDL_WasInit(int flags) {
        return flags == 0 ? initializedFlags : (initializedFlags & flags);
    }

    public static boolean SDL_IsMainThread() {
        return true;
    }

    public static void SDL_Quit() {
        initializedFlags = 0;
        try {
            SdlBridge.quit();
        } finally {
            SDLVideo.clear();
        }
    }
    public static boolean SDL_SetAppMetadataProperty(CharSequence name, CharSequence value) { return true; }
    public static boolean SDL_SetAppMetadata(CharSequence appname, CharSequence appversion, CharSequence appidentifier) { return true; }
    public static String SDL_GetAppMetadataProperty(CharSequence name) { return null; }
}
