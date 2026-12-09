package org.lwjgl.openal;

public final class ALCCapabilities {
    public final boolean OpenALC11 = true;
    public final boolean ALC_SOFT_HRTF;

    ALCCapabilities(boolean hrtf) { ALC_SOFT_HRTF = hrtf; }
}
