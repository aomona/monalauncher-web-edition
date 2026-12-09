package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.commands.GpuFence;

public final class WebGpuFence implements GpuFence {
    @Override
    public boolean awaitCompletion(long timeoutNanos) {
        return true;
    }

    @Override
    public void close() {
    }
}
