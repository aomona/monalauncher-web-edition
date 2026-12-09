package org.lwjgl.sdl;

import java.nio.ByteBuffer;

public final class SDLKeyboard {
    private SDLKeyboard() {}

    public static final int SDL_TEXTINPUT_TYPE_TEXT = 0;
    public static final int SDL_TEXTINPUT_TYPE_TEXT_NAME = 1;
    public static final int SDL_TEXTINPUT_TYPE_TEXT_EMAIL = 2;
    public static final int SDL_TEXTINPUT_TYPE_TEXT_USERNAME = 3;
    public static final int SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_HIDDEN = 4;
    public static final int SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_VISIBLE = 5;
    public static final int SDL_TEXTINPUT_TYPE_NUMBER = 6;
    public static final int SDL_TEXTINPUT_TYPE_NUMBER_PASSWORD_HIDDEN = 7;
    public static final int SDL_TEXTINPUT_TYPE_NUMBER_PASSWORD_VISIBLE = 8;
    public static final int SDL_CAPITALIZE_NONE = 0;
    public static final int SDL_CAPITALIZE_SENTENCES = 1;
    public static final int SDL_CAPITALIZE_WORDS = 2;
    public static final int SDL_CAPITALIZE_LETTERS = 3;
    public static final String SDL_PROP_TEXTINPUT_TYPE_NUMBER = "SDL.textinput.type";
    public static final String SDL_PROP_TEXTINPUT_CAPITALIZATION_NUMBER = "SDL.textinput.capitalization";
    public static final String SDL_PROP_TEXTINPUT_AUTOCORRECT_BOOLEAN = "SDL.textinput.autocorrect";
    public static final String SDL_PROP_TEXTINPUT_MULTILINE_BOOLEAN = "SDL.textinput.multiline";
    public static final String SDL_PROP_TEXTINPUT_ANDROID_INPUTTYPE_NUMBER = "SDL.textinput.android.inputtype";

    public static boolean SDL_ClearComposition(long window) { SdlBridge.clearComposition(window); return true; }
    public static int SDL_GetKeyFromScancode(int scancode, short modstate, boolean keyEvent) {
        return SdlBridge.getKeyFromScancode(scancode, Short.toUnsignedInt(modstate), keyEvent);
    }
    public static String SDL_GetKeyName(int key) { return SdlBridge.getKeyName(key); }
    public static ByteBuffer SDL_GetKeyboardState() {
        byte[] keys = SdlBridge.getKeyboardState();
        return keys == null ? ByteBuffer.allocate(0) : ByteBuffer.wrap(keys);
    }
    public static short SDL_GetModState() { return SdlBridge.getModState(); }
    public static boolean SDL_SetTextInputArea(long window, SDL_Rect.Buffer rect, int cursor) { return true; }
    public static boolean SDL_StartTextInput(long window) { SdlBridge.startTextInput(window); return true; }
    public static boolean SDL_StopTextInput(long window) { SdlBridge.stopTextInput(window); return true; }
}
