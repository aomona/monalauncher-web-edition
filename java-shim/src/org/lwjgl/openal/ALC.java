package org.lwjgl.openal;

import java.nio.ByteBuffer;
import org.lwjgl.system.FunctionProviderLocal;

public final class ALC {
    private static final FunctionProviderLocal FUNCTIONS = new FunctionProviderLocal() {
        public long getFunctionAddress(ByteBuffer name) { return 0; }
        public long getFunctionAddress(long device, ByteBuffer name) { return 0; }
    };

    private ALC() {}
    public static FunctionProviderLocal getFunctionProvider() { return FUNCTIONS; }
    public static ALCCapabilities createCapabilities(long device) {
        return new ALCCapabilities(ALC10.alcIsExtensionPresent(device, "ALC_SOFT_HRTF"));
    }
}
