package com.mojang.renderpearl.api.pipeline;

import com.mojang.renderpearl.api.GpuFormat;

public interface BindGroupLayout {
    record UniformDescription(String name, UniformType type, GpuFormat gpuFormat) {}
}
