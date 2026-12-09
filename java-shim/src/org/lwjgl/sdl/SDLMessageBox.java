package org.lwjgl.sdl;

import java.nio.IntBuffer;

public final class SDLMessageBox {
    private SDLMessageBox() {}

    public static final int SDL_MESSAGEBOX_ERROR = 16;
    public static final int SDL_MESSAGEBOX_WARNING = 32;
    public static final int SDL_MESSAGEBOX_INFORMATION = 64;
    public static final int SDL_MESSAGEBOX_BUTTONS_LEFT_TO_RIGHT = 128;
    public static final int SDL_MESSAGEBOX_BUTTONS_RIGHT_TO_LEFT = 256;
    public static final int SDL_MESSAGEBOX_BUTTON_RETURNKEY_DEFAULT = 1;
    public static final int SDL_MESSAGEBOX_BUTTON_ESCAPEKEY_DEFAULT = 2;
    public static final int SDL_MESSAGEBOX_COLOR_BACKGROUND = 0;
    public static final int SDL_MESSAGEBOX_COLOR_TEXT = 1;
    public static final int SDL_MESSAGEBOX_COLOR_BUTTON_BORDER = 2;
    public static final int SDL_MESSAGEBOX_COLOR_BUTTON_BACKGROUND = 3;
    public static final int SDL_MESSAGEBOX_COLOR_BUTTON_SELECTED = 4;
    public static final int SDL_MESSAGEBOX_COLOR_COUNT = 5;

    public static boolean SDL_ShowMessageBox(SDL_MessageBoxData box, IntBuffer buttonId) {
        SDL_ShowSimpleMessageBox(box.flags(), box.title(), box.message(), 0);
        if (buttonId != null) buttonId.put(buttonId.position(), -1);
        return true;
    }
    public static boolean SDL_ShowSimpleMessageBox(int flags, CharSequence title, CharSequence message, long window) {
        SDLLog.log(SDLLog.SDL_LOG_CATEGORY_APPLICATION,
            (flags & SDL_MESSAGEBOX_ERROR) != 0 ? SDLLog.SDL_LOG_PRIORITY_ERROR : SDLLog.SDL_LOG_PRIORITY_WARN,
            title + ": " + message);
        return true;
    }
}
