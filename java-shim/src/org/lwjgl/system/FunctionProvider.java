package org.lwjgl.system;

import java.nio.ByteBuffer;

@FunctionalInterface
public interface FunctionProvider {
    long getFunctionAddress(ByteBuffer functionName);
    default long getFunctionAddress(CharSequence functionName) {
        try (MemoryStack stack = MemoryStack.stackPush()) {
            return getFunctionAddress(stack.ASCII(functionName));
        }
    }
}
