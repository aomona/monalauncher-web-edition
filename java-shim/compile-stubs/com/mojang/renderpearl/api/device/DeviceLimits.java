package com.mojang.renderpearl.api.device;

import com.mojang.renderpearl.api.GpuFormat;

public record DeviceLimits(
    int maxAnisotropy,
    int minUniformOffsetAlignment,
    int maxTextureSize,
    long maxMemoryAllocationSize,
    int maxMultiDrawDirectInterleavedDrawCount,
    int maxDrawIndirectDrawCount,
    int maxTexelBufferElements
) {
    public int maxTextureSizeForFormat(GpuFormat format) {
        return maxTextureSize;
    }
}
