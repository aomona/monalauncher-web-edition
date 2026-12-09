package com.mojang.renderpearl.api.commands;

import com.mojang.renderpearl.api.textures.GpuTextureView;
import org.joml.Vector4fc;
import java.util.List;
import java.util.Optional;
import java.util.OptionalDouble;
import java.util.function.Supplier;

public record RenderPassDescriptor(
    Supplier<String> label,
    List<Attachment<Optional<Vector4fc>>> colorAttachments,
    Attachment<OptionalDouble> depthAttachment,
    RenderPass.RenderArea renderArea
) {
    public static Builder builder(Supplier<String> label) {
        return new Builder();
    }

    public record Attachment<T>(GpuTextureView textureView, T clearValue) {}
    public static final class Builder {}
}
