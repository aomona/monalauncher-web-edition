package org.lwjgl.util.shaderc;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface ShadercIncludeResultReleaseI extends CallbackI {
    void invoke(long userData, long result);
}
