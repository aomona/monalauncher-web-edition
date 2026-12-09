package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.commands.GpuQueryPool;
import org.lwjgl.webgpu.WebGpuBridge;
import java.util.Arrays;
import java.util.OptionalLong;

public final class WebGpuQueryPool implements GpuQueryPool {
    private final int id;
    private final int size;
    private boolean closed;

    public WebGpuQueryPool(int size) {
        this.size = Math.max(0, size);
        this.id = this.size > 0 ? WebGpuBridge.createQueryPool(this.size) : 0;
    }

    public int id() {
        return id;
    }

    @Override
    public int size() {
        return size;
    }

    @Override
    public OptionalLong getValue(int index) {
        if (closed || id == 0 || index < 0 || index >= size) {
            return OptionalLong.empty();
        }
        int[] lo = new int[1];
        int[] hi = new int[1];
        int[] valid = new int[1];
        WebGpuBridge.readQueryPool(id, index, 1, lo, hi, valid);
        if (valid[0] == 0) {
            return OptionalLong.empty();
        }
        long v = (lo[0] & 0xffffffffL) | (((long) hi[0]) << 32);
        return OptionalLong.of(v);
    }

    @Override
    public OptionalLong[] getValues(int start, int count) {
        int n = Math.max(0, count);
        OptionalLong[] out = new OptionalLong[n];
        Arrays.fill(out, OptionalLong.empty());
        if (closed || id == 0 || n == 0 || start < 0 || start >= size) {
            return out;
        }
        int clamped = Math.min(n, size - start);
        int[] lo = new int[clamped];
        int[] hi = new int[clamped];
        int[] valid = new int[clamped];
        WebGpuBridge.readQueryPool(id, start, clamped, lo, hi, valid);
        for (int i = 0; i < clamped; i++) {
            if (valid[i] != 0) {
                long v = (lo[i] & 0xffffffffL) | (((long) hi[i]) << 32);
                out[i] = OptionalLong.of(v);
            }
        }
        return out;
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            if (id != 0) {
                WebGpuBridge.destroyQueryPool(id);
            }
        }
    }
}
