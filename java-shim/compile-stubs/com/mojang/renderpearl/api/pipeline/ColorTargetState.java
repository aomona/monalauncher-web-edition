package com.mojang.renderpearl.api.pipeline;

import com.mojang.renderpearl.api.GpuFormat;
import java.util.Optional;

public record ColorTargetState(Optional<BlendFunction> blendFunction, GpuFormat format, int writeMask) {
    public static final int WRITE_RED = 1;
    public static final int WRITE_GREEN = 2;
    public static final int WRITE_BLUE = 4;
    public static final int WRITE_ALPHA = 8;
    public static final int WRITE_COLOR = 7;
    public static final int WRITE_ALL = 15;
    public static final int WRITE_NONE = 0;

    public boolean writeRed() { return (writeMask & WRITE_RED) != 0; }
    public boolean writeGreen() { return (writeMask & WRITE_GREEN) != 0; }
    public boolean writeBlue() { return (writeMask & WRITE_BLUE) != 0; }
    public boolean writeAlpha() { return (writeMask & WRITE_ALPHA) != 0; }
}
