package org.lwjgl.util.shaderc;

import org.lwjgl.system.Callback;

public abstract class ShadercIncludeResultRelease extends Callback implements ShadercIncludeResultReleaseI {
    public static ShadercIncludeResultRelease create(ShadercIncludeResultReleaseI callback) {
        if (callback instanceof ShadercIncludeResultRelease existing) return existing;
        return new ShadercIncludeResultRelease() {
            @Override public void invoke(long userData, long result) {
                callback.invoke(userData, result);
            }
        };
    }
}
