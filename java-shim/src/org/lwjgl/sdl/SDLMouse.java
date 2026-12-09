package org.lwjgl.sdl;

import java.nio.FloatBuffer;

public final class SDLMouse {
    private SDLMouse() {}

    public static final int SDL_SYSTEM_CURSOR_DEFAULT = 0;
    public static final int SDL_SYSTEM_CURSOR_TEXT = 1;
    public static final int SDL_SYSTEM_CURSOR_WAIT = 2;
    public static final int SDL_SYSTEM_CURSOR_CROSSHAIR = 3;
    public static final int SDL_SYSTEM_CURSOR_PROGRESS = 4;
    public static final int SDL_SYSTEM_CURSOR_NWSE_RESIZE = 5;
    public static final int SDL_SYSTEM_CURSOR_NESW_RESIZE = 6;
    public static final int SDL_SYSTEM_CURSOR_EW_RESIZE = 7;
    public static final int SDL_SYSTEM_CURSOR_NS_RESIZE = 8;
    public static final int SDL_SYSTEM_CURSOR_MOVE = 9;
    public static final int SDL_SYSTEM_CURSOR_NOT_ALLOWED = 10;
    public static final int SDL_SYSTEM_CURSOR_POINTER = 11;
    public static final int SDL_SYSTEM_CURSOR_NW_RESIZE = 12;
    public static final int SDL_SYSTEM_CURSOR_N_RESIZE = 13;
    public static final int SDL_SYSTEM_CURSOR_NE_RESIZE = 14;
    public static final int SDL_SYSTEM_CURSOR_E_RESIZE = 15;
    public static final int SDL_SYSTEM_CURSOR_SE_RESIZE = 16;
    public static final int SDL_SYSTEM_CURSOR_S_RESIZE = 17;
    public static final int SDL_SYSTEM_CURSOR_SW_RESIZE = 18;
    public static final int SDL_SYSTEM_CURSOR_W_RESIZE = 19;
    public static final int SDL_SYSTEM_CURSOR_COUNT = 20;
    public static final int SDL_MOUSEWHEEL_NORMAL = 0;
    public static final int SDL_MOUSEWHEEL_FLIPPED = 1;
    public static final int SDL_BUTTON_LEFT = 1;
    public static final int SDL_BUTTON_MIDDLE = 2;
    public static final int SDL_BUTTON_RIGHT = 3;
    public static final int SDL_BUTTON_X1 = 4;
    public static final int SDL_BUTTON_X2 = 5;

    public static long SDL_CreateSystemCursor(int cursor) { return (long) cursor + 1; }
    public static long SDL_GetDefaultCursor() { return 1L; }
    public static int SDL_GetGlobalMouseState(FloatBuffer x, FloatBuffer y) { return SDL_GetMouseState(x, y); }
    public static int SDL_GetMouseState(FloatBuffer x, FloatBuffer y) {
        float[] position = new float[2];
        int buttons = SdlBridge.getMouseState(position);
        if (x != null) x.put(x.position(), position[0]);
        if (y != null) y.put(y.position(), position[1]);
        return buttons;
    }
    public static boolean SDL_HideCursor() { SdlBridge.setCursorVisible(false); return true; }
    public static boolean SDL_ShowCursor() { SdlBridge.setCursorVisible(true); return true; }
    public static boolean SDL_SetCursor(long cursor) {
        int id = cursor > 0 ? (int) (cursor - 1L) : SDL_SYSTEM_CURSOR_DEFAULT;
        SdlBridge.setCursor(id);
        return true;
    }
    public static boolean SDL_SetWindowRelativeMouseMode(long window, boolean enabled) {
        return SdlBridge.setWindowRelativeMouseMode(window, enabled);
    }
    public static void SDL_WarpMouseInWindow(long window, float x, float y) { SdlBridge.warpMouseInWindow(window, x, y); }
}
