package org.lwjgl.system;

public interface CallbackI extends Pointer {
    @Override default long address() { return Callback.register(this); }
}
