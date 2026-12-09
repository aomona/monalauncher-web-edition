package org.lwjgl.stb;

import java.nio.ByteBuffer;
import org.lwjgl.system.Callback;
import org.lwjgl.system.MemoryUtil;

public abstract class STBIWriteCallback extends Callback implements STBIWriteCallbackI {
    protected STBIWriteCallback() {}

    public static ByteBuffer getData(long data, int size) { return MemoryUtil.memByteBuffer(data, size); }
    public static STBIWriteCallback create(STBIWriteCallbackI callback) {
        if (callback instanceof STBIWriteCallback existing) return existing;
        return new STBIWriteCallback() {
            @Override public void invoke(long context, long data, int size) {
                callback.invoke(context, data, size);
            }
        };
    }
}
