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
    void clearColorAndDepthTextures(GpuTexture colorTexture, Vector4fc color, GpuTexture depthTexture, double depth, int x, int y, int width, int height, int mipLevel);
    void clearDepthTexture(GpuTexture texture, double depth);
    void writeToBuffer(GpuBufferSlice slice, ByteBuffer data);
    void copyToBuffer(GpuBufferSlice source, GpuBufferSlice destination);
    void writeToTexture(GpuTexture texture, ByteBuffer data, int mipLevel, int x, int y, int width, int height, int rowLength);
    void copyBufferToTexture(GpuBufferSlice source, int offset, int rowStride, int imageHeight, int mipLevel, GpuTexture destination, int x, int y, int z, int width, int height, int depth);
    void copyTextureToBuffer(GpuTexture source, GpuBuffer destination, long offset, Runnable onComplete, int mipLevel);
    void copyTextureToBuffer(GpuTexture source, GpuBuffer destination, long offset, Runnable onComplete, int mipLevel, int x, int y, int width, int height, int z);
    void copyTextureToTexture(GpuTexture source, GpuTexture destination, int mipLevel, int srcX, int srcY, int dstX, int dstY, int width, int height);
    GpuFence createFence();
    void writeTimestamp(GpuQueryPool queryPool, int index);
}
