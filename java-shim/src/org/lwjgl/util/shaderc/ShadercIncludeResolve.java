package org.lwjgl.util.shaderc;

import org.lwjgl.system.Callback;

public abstract class ShadercIncludeResolve extends Callback implements ShadercIncludeResolveI {
    public static ShadercIncludeResolve create(ShadercIncludeResolveI callback) {
        if (callback instanceof ShadercIncludeResolve existing) return existing;
        return new ShadercIncludeResolve() {
            @Override public long invoke(long userData, long requestedSource, int type, long requestingSource, long depth) {
                return callback.invoke(userData, requestedSource, type, requestingSource, depth);
            }
        };
    }
}
