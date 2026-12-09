package org.lwjgl.system;

import java.nio.ByteBuffer;

public interface FunctionProviderLocal extends FunctionProvider {
    long getFunctionAddress(long handle, ByteBuffer functionName);
    default long getFunctionAddress(long handle, CharSequence functionName) {
        try (MemoryStack stack = MemoryStack.stackPush()) {
            return getFunctionAddress(handle, stack.ASCII(functionName));
        }
    }
}
