package org.lwjgl.util.shaderc;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface ShadercIncludeResolveI extends CallbackI {
    long invoke(long userData, long requestedSource, int type, long requestingSource, long depth);
}
