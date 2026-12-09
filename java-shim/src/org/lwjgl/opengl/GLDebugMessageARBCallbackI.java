package org.lwjgl.opengl;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface GLDebugMessageARBCallbackI extends CallbackI {
    void invoke(int source, int type, int id, int severity, int length, long message, long userParam);
}
