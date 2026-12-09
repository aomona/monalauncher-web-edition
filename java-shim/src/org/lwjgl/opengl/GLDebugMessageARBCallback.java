package org.lwjgl.opengl;

import org.lwjgl.system.Callback;
import org.lwjgl.system.MemoryUtil;

public abstract class GLDebugMessageARBCallback extends Callback implements GLDebugMessageARBCallbackI {
    public static GLDebugMessageARBCallback create(GLDebugMessageARBCallbackI callback) {
        if (callback instanceof GLDebugMessageARBCallback existing) return existing;
        return new GLDebugMessageARBCallback() {
            @Override public void invoke(int source, int type, int id, int severity, int length,
                                         long message, long userParam) {
                callback.invoke(source, type, id, severity, length, message, userParam);
            }
        };
    }

    public static String getMessage(int length, long message) { return MemoryUtil.memUTF8(message, length); }
}
