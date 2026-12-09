package com.mojang.renderpearl.backend.api;

import com.mojang.renderpearl.api.GpuFormat;
import com.mojang.renderpearl.api.pipeline.BindGroupLayout;
import com.mojang.renderpearl.api.pipeline.ColorTargetState;
import com.mojang.renderpearl.api.pipeline.DepthStencilState;
import com.mojang.renderpearl.api.pipeline.PolygonMode;
import com.mojang.renderpearl.api.pipeline.PrimitiveTopology;
import com.mojang.renderpearl.util.UncheckedAutoCloseable;
import java.util.List;

public interface BackendRenderPipeline extends UncheckedAutoCloseable {
    boolean isClosed();

    interface Pending {
        Pending NULL = () -> null;
        BackendRenderPipeline finishCompile();
    }

    record CreateInfo(
        String name,
        List<Shader> shaders,
        List<VertexBuffer> vertexBuffers,
        List<AttribBinding> attribBindings,
        List<BindGroupLayout.UniformDescription> uniforms,
        int pushConstantsSize,
        DepthStencilState depthStencilState,
        PolygonMode polygonMode,
        boolean cull,
        List<ColorTargetState> colorTargetStates,
        PrimitiveTopology primitiveTopology
    ) {
        public record Shader(String name, String entryPoint, SpvModule module) {}
        public record VertexBuffer(int bufferSlot, int stride, int stepRate) {}
        public record AttribBinding(int bufferSlot, int location, int offset, GpuFormat format) {}
    }
}
