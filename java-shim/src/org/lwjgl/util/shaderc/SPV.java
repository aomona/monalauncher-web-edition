package org.lwjgl.util.shaderc;

import org.lwjgl.PointerBuffer;
import java.nio.IntBuffer;

public final class SPV {
    private SPV() {}

    public static final int SPV_SUCCESS = 0;

    public static long spvContextCreate(int targetEnv) {
        return 1L;
    }

    public static void spvContextDestroy(long context) {
    }

    public static int spvValidateBinary(long context, IntBuffer binary, PointerBuffer diagnostic) {
        if (diagnostic != null && diagnostic.remaining() > 0) {
            diagnostic.put(diagnostic.position(), 0L);
        }
        return SPV_SUCCESS;
    }
}
