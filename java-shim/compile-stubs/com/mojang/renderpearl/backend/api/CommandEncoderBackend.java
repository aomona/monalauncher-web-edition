package com.mojang.renderpearl.backend.api;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.buffers.TransientMemory;
import com.mojang.renderpearl.api.commands.GpuFence;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.commands.RenderPassDescriptor;
import com.mojang.renderpearl.api.textures.GpuTexture;
import org.joml.Vector4fc;
import java.nio.ByteBuffer;

public interface CommandEncoderBackend {
    void submit();
    TransientMemory transientMemory();
    RenderPassBackend createRenderPass(RenderPassDescriptor descriptor);
    void submitRenderPass();
    void clearColorTexture(GpuTexture texture, Vector4fc color);
    void clearColorAndDepthTextures(GpuTexture colorTexture, Vector4fc color, GpuTexture depthTexture, double depth);
    void clearDepthTexture(GpuTexture texture, double depth);
    void clearStencilTexture(GpuTexture texture, byte stencil);
    void writeToBuffer(GpuBufferSlice slice, ByteBuffer data);
    void copyToBuffer(GpuBufferSlice source, GpuBufferSlice destination);
    void writeToTexture(GpuTexture texture, ByteBuffer data, int mipLevel, int x, int y, int width, int height, int rowLength);
    void copyBufferToTexture(GpuBufferSlice source, int sourceX, int sourceY, int sourceWidth, int sourceHeight, GpuTexture destination, int destinationX, int destinationY, int copyWidth, int copyHeight, int mipLevel, int arrayLayer);
    void copyTextureToBuffer(GpuTexture source, GpuBuffer destination, long offset, int mipLevel, int x, int y, int width, int height);
    void copyTextureToTexture(GpuTexture source, GpuTexture destination, int mipLevel, int destX, int destY, int sourceX, int sourceY, int width, int height);
    GpuFence createFence();
    void writeTimestamp(GpuQueryPool queryPool, int index);
}
