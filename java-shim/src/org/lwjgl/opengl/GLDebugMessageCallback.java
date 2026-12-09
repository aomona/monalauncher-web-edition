package org.lwjgl.opengl;

import org.lwjgl.system.Callback;
import org.lwjgl.system.MemoryUtil;

public abstract class GLDebugMessageCallback extends Callback implements GLDebugMessageCallbackI {
    public static GLDebugMessageCallback create(GLDebugMessageCallbackI callback) {
        if (callback instanceof GLDebugMessageCallback existing) return existing;
        return new GLDebugMessageCallback() {
            @Override public void invoke(int source, int type, int id, int severity, int length,
                                         long message, long userParam) {
                callback.invoke(source, type, id, severity, length, message, userParam);
            }
        };
    }

    public static String getMessage(int length, long message) { return MemoryUtil.memUTF8(message, length); }
}
