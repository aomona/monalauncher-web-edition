package org.lwjgl.sdl;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface SDL_LogOutputFunctionI extends CallbackI {
    void invoke(long userdata, int category, int priority, long message);
}
