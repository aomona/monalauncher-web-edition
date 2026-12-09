package org.lwjgl.stb;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface STBIWriteCallbackI extends CallbackI {
    void invoke(long context, long data, int size);
}
