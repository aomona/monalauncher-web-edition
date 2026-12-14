package org.lwjgl.sdl;

import org.lwjgl.system.MemoryUtil;

import java.nio.ByteBuffer;
import java.nio.ShortBuffer;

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
    public static int nSDL_GetScancodeFromKey(int key, long modstate) {
        if (modstate != 0L) {
            MemoryUtil.memPutShort(modstate, (short) 0);
        }
        return keycodeToScancode(key);
    }
    public static int SDL_GetScancodeFromKey(int key, ShortBuffer modstate) {
        if (modstate != null && modstate.hasRemaining()) {
            modstate.put(modstate.position(), (short) 0);
        }
        return keycodeToScancode(key);
    }
    public static void SDL_ResetKeyboard() {
        // Keyboard state is driven directly by browser DOM events on the main thread.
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

    private static int keycodeToScancode(int key) {
        if ((key & SDLKeycode.SDLK_SCANCODE_MASK) != 0) {
            return key & ~SDLKeycode.SDLK_SCANCODE_MASK;
        }
        if (key >= 'a' && key <= 'z') {
            return SDLScancode.SDL_SCANCODE_A + (key - 'a');
        }
        if (key >= 'A' && key <= 'Z') {
            return SDLScancode.SDL_SCANCODE_A + (key - 'A');
        }
        if (key >= '1' && key <= '9') {
            return SDLScancode.SDL_SCANCODE_1 + (key - '1');
        }
        return switch (key) {
            case '0' -> SDLScancode.SDL_SCANCODE_0;
            case '\r' -> SDLScancode.SDL_SCANCODE_RETURN;
            case 27 -> SDLScancode.SDL_SCANCODE_ESCAPE;
            case '\b' -> SDLScancode.SDL_SCANCODE_BACKSPACE;
            case '\t' -> SDLScancode.SDL_SCANCODE_TAB;
            case ' ' -> SDLScancode.SDL_SCANCODE_SPACE;
            case '-' -> SDLScancode.SDL_SCANCODE_MINUS;
            case '=' -> SDLScancode.SDL_SCANCODE_EQUALS;
            case '[' -> SDLScancode.SDL_SCANCODE_LEFTBRACKET;
            case ']' -> SDLScancode.SDL_SCANCODE_RIGHTBRACKET;
            case '\\' -> SDLScancode.SDL_SCANCODE_BACKSLASH;
            case ';' -> SDLScancode.SDL_SCANCODE_SEMICOLON;
            case '\'' -> SDLScancode.SDL_SCANCODE_APOSTROPHE;
            case '`' -> SDLScancode.SDL_SCANCODE_GRAVE;
            case ',' -> SDLScancode.SDL_SCANCODE_COMMA;
            case '.' -> SDLScancode.SDL_SCANCODE_PERIOD;
            case '/' -> SDLScancode.SDL_SCANCODE_SLASH;
            case 127 -> SDLScancode.SDL_SCANCODE_DELETE;
            default -> SDLScancode.SDL_SCANCODE_UNKNOWN;
        };
    }
}
