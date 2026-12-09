package com.mojang.renderpearl.api.commands;

import com.mojang.renderpearl.api.pipeline.RenderPassLayout;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import org.joml.Vector4fc;
import java.util.List;
import java.util.function.Supplier;

public record RenderPassDescriptor(
    Supplier<String> label,
    RenderPassLayout layout,
    List<Attachment> attachments,
    RenderPass.RenderArea renderArea
) {
    public static Builder builder(RenderPassLayout layout) {
        return new Builder();
    }

    public static Builder builder(Supplier<String> label, RenderPassLayout layout) {
        return new Builder();
    }

    public record Attachment(
        GpuTextureView textureView,
        boolean load,
        boolean store,
        ClearValue clearValue
    ) {
        public record ClearValue(Vector4fc color, float depth, byte stencil) {}
    }

    public static final class Builder {}
}
