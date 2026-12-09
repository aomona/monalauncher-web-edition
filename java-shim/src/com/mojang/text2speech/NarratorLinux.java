package com.mojang.text2speech;

import org.lwjgl.sdl.SdlBridge;

/**
 * Clean-room browser override for Mojang's Linux Narrator.
 * Bridges Minecraft's accessibility narrator directly to the browser's
 * Web Speech API (window.speechSynthesis) instead of loading native libflite via JNA.
 */
public class NarratorLinux implements Narrator {
    private final boolean available;

    public NarratorLinux() {
        this.available = SdlBridge.narratorAvailable();
    }

    @Override
    public void say(String msg, boolean interrupt, float volume) {
        if (!available || msg == null || msg.isEmpty()) {
            return;
        }
        float clamped = Math.max(0.0f, Math.min(1.0f, volume));
        SdlBridge.narratorSay(msg, interrupt, clamped);
    }

    @Override
    public void clear() {
        if (available) {
            SdlBridge.narratorClear();
        }
    }

    @Override
    public boolean active() {
        return available;
    }

    @Override
    public void destroy() {
        if (available) {
            SdlBridge.narratorClear();
        }
    }
}
