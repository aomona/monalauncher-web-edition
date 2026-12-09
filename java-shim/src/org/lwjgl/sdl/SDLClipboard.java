package org.lwjgl.sdl;

public final class SDLClipboard {
    private SDLClipboard() {}

    public static String SDL_GetClipboardText() { return SdlBridge.getClipboardText(); }
    public static boolean SDL_SetClipboardText(CharSequence text) { return SdlBridge.setClipboardText(text.toString()); }
}
