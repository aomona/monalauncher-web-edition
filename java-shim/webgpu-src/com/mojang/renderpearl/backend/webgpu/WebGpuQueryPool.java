package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.commands.GpuQueryPool;
import java.util.Arrays;
import java.util.OptionalLong;

public final class WebGpuQueryPool implements GpuQueryPool {
    private final int size;
    private boolean closed;

    public WebGpuQueryPool(int size) {
        this.size = Math.max(0, size);
    }

    @Override
    public int size() {
        return size;
    }

    @Override
    public OptionalLong getValue(int index) {
        return OptionalLong.empty();
    }

    @Override
    public OptionalLong[] getValues(int start, int count) {
        OptionalLong[] out = new OptionalLong[Math.max(0, count)];
        Arrays.fill(out, OptionalLong.empty());
        return out;
    }

    @Override
    public void close() {
        closed = true;
    }
}
