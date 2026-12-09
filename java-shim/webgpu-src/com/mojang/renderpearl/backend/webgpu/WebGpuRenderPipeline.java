package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.backend.api.BackendRenderPipeline;
import org.lwjgl.webgpu.WebGpuBridge;

public final class WebGpuRenderPipeline implements BackendRenderPipeline {
    private final int id;
    private boolean closed;

    public WebGpuRenderPipeline(int id) {
        this.id = id;
    }

    public int id() {
        return id;
    }

    @Override
    public boolean isClosed() {
        return closed;
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            WebGpuBridge.destroyPipeline(id);
        }
    }
}
