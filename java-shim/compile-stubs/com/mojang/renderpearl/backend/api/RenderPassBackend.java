package com.mojang.renderpearl.backend.api;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.pipeline.IndexType;
import org.lwjgl.PointerBuffer;
import java.nio.ByteBuffer;
import java.nio.IntBuffer;
import java.util.function.Supplier;

public interface RenderPassBackend {
    void nextSubpass();
    void pushDebugGroup(Supplier<String> label);
    void popDebugGroup();
    void setPipeline(BackendRenderPipeline pipeline);
    void setUniform(int index, Object value);
    void pushConstants(ByteBuffer value);
    void setViewport(int x, int y, int width, int height);
    void enableScissor(int x, int y, int width, int height);
    void disableScissor();
    void setVertexBuffer(int slot, GpuBufferSlice slice);
    void setIndexBuffer(GpuBuffer buffer, IndexType indexType);
    void drawIndexed(int indexCount, int instanceCount, int firstIndex, int vertexOffset, int firstInstance);
    void multiDrawIndexed(IntBuffer drawParameters, int instanceCount, int firstInstance, int drawCount);
    void multiDrawIndexed(PointerBuffer firstIndexOffsets, IntBuffer indexCounts, IntBuffer vertexOffsets, int drawCount);
    void drawIndexedIndirect(GpuBufferSlice commands, int drawCount);
    void draw(int vertexCount, int instanceCount, int firstVertex, int firstInstance);
    void multiDraw(IntBuffer drawParameters, int instanceCount, int firstInstance, int drawCount);
    void multiDraw(IntBuffer firstVertices, IntBuffer vertexCounts, int drawCount);
    void drawIndirect(GpuBufferSlice commands, int drawCount);
    void writeTimestamp(GpuQueryPool pool, int index);
}
