package org.lwjgl.sdl;

import org.lwjgl.system.MemoryUtil;
import java.nio.ByteBuffer;

public final class SDLClipboard {
    private SDLClipboard() {}

    public static String SDL_GetClipboardText() { return SdlBridge.getClipboardText(); }
    public static boolean SDL_SetClipboardText(CharSequence text) { return SdlBridge.setClipboardText(text == null ? "" : text.toString()); }
    public static boolean SDL_SetClipboardText(ByteBuffer text) {
        if (text == null) return SdlBridge.setClipboardText("");
        String decoded = MemoryUtil.memUTF8(text);
        int nul = decoded.indexOf('\0');
        return SdlBridge.setClipboardText(nul >= 0 ? decoded.substring(0, nul) : decoded);
    }
}
