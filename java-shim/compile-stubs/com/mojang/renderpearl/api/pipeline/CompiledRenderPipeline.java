package com.mojang.renderpearl.api.pipeline;

import com.mojang.renderpearl.api.GpuFormat;
import java.util.List;

public interface CompiledRenderPipeline {
    record CreateInfo(
        String name,
        List<SpvModule> shaders,
        List<VertexBuffer> vertexBuffers,
        List<AttribBinding> attribBindings,
        List<Uniform> uniforms,
        int pushConstantsSize,
        DepthStencilState depthStencilState,
        PolygonMode polygonMode,
        boolean cull,
        List<ColorTargetState> colorTargetStates,
        PrimitiveTopology primitiveTopology,
        RenderPassLayout.Subpass subpass
    ) {
        public record Uniform(
            String name,
            int inputAttachmentIndex,
            int binding,
            UniformType type,
            GpuFormat gpuFormat
        ) {}

        public record VertexBuffer(int bufferSlot, int stride, int stepRate) {}
        public record AttribBinding(int bufferSlot, int location, int offset, GpuFormat format) {}
    }
}
