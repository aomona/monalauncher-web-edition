package org.lwjgl.sdl;

import org.lwjgl.system.Callback;

public abstract class SDL_LogOutputFunction extends Callback implements SDL_LogOutputFunctionI {
    public static SDL_LogOutputFunction create(SDL_LogOutputFunctionI callback) {
        if (callback instanceof SDL_LogOutputFunction existing) return existing;
        return new SDL_LogOutputFunction() {
            @Override public void invoke(long userdata, int category, int priority, long message) {
                callback.invoke(userdata, category, priority, message);
            }
        };
    }
}
