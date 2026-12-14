package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.pipeline.IndexType;
import com.mojang.renderpearl.backend.api.BackendRenderPipeline;
import com.mojang.renderpearl.backend.api.RenderPassBackend;
import com.mojang.renderpearl.util.TextureViewAndSampler;
import org.lwjgl.PointerBuffer;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.IntBuffer;
import java.util.function.Supplier;

public final class WebGpuRenderPass implements RenderPassBackend {
    private static final int OP_SET_PIPELINE = 1;
    private static final int OP_SET_UNIFORM_BUF = 2;
    private static final int OP_SET_UNIFORM_TEX = 3;
    private static final int OP_SET_UNIFORM_NULL = 4;
    private static final int OP_SET_VERTEX_BUF = 5;
    private static final int OP_SET_INDEX_BUF = 6;
    private static final int OP_ENABLE_SCISSOR = 7;
    private static final int OP_DISABLE_SCISSOR = 8;
    private static final int OP_DRAW = 9;
    private static final int OP_DRAW_INDEXED = 10;
    private static final int OP_SET_VIEWPORT = 11;
    private static final int OP_DRAW_INDIRECT = 12;
    private static final int OP_DRAW_INDEXED_INDIRECT = 13;
    private static final int OP_PUSH_CONSTANTS = 14;
    private static final int OP_MULTI_DRAW_INDEXED = 15;
    private static final int OP_MULTI_DRAW = 16;
    private static final boolean NATIVE_LITTLE_ENDIAN = ByteOrder.nativeOrder() == ByteOrder.LITTLE_ENDIAN;

    private static final int CAP = 8192;

    private final WebGpuCommandEncoder encoder;
    private final int[] cmdBuf = new int[CAP];
    private int count;
    private int currentSubpass;
    private IndexType currentIndexType = IndexType.INT;
    private boolean finished;
    private int lastPipelineId = -1;
    private int lastIndexBufId = -1;
    private int lastIndexTypeOrd = -1;
    private boolean scissorEnabled;
    private boolean hasViewport;
    private int lastVpX, lastVpY, lastVpW, lastVpH;

    WebGpuRenderPass(WebGpuCommandEncoder encoder) {
        this.encoder = encoder;
    }

    private void resetStateCache() {
        lastPipelineId = -1;
        lastIndexBufId = -1;
        lastIndexTypeOrd = -1;
        scissorEnabled = false;
        hasViewport = false;
    }

    void reset() {
        count = 0;
        currentSubpass = 0;
        currentIndexType = IndexType.INT;
        finished = false;
        resetStateCache();
    }

    private void ensureRoom(int intsNeeded) {
        if (count + intsNeeded > CAP) {
            flush();
        }
    }

    private void flush() {
        encoder.flushTransientUploads();
        if (count > 0) {
            WebGpuBridge.flushRenderPassCommands(cmdBuf, count);
            count = 0;
        }
    }

    private static long tryIntBufferAddr(IntBuffer buf) {
        if (buf == null || buf.hasArray() || !NATIVE_LITTLE_ENDIAN || buf.order() != ByteOrder.LITTLE_ENDIAN) {
            return 0L;
        }
        try {
            long addr = MemoryUtil.memAddress(buf);
            return MemoryUtil.isDirectAddress(addr) ? 0L : addr;
        } catch (IllegalArgumentException ignored) {
            return 0L;
        }
    }

    void finish() {
        if (!finished) {
            finished = true;
            flush();
            WebGpuBridge.endRenderPass();
        }
    }

    private void writeLong(long v) {
        cmdBuf[count++] = (int) v;
        cmdBuf[count++] = (int) (v >>> 32);
    }

    @Override
    public void nextSubpass() {
        if (finished) return;
        flush();
        WebGpuBridge.endRenderPass();
        resetStateCache();
        currentSubpass++;
        encoder.beginSubpass(currentSubpass);
    }

    @Override
    public void pushDebugGroup(Supplier<String> label) {
    }

    @Override
    public void popDebugGroup() {
    }

    @Override
    public void setPipeline(BackendRenderPipeline pipeline) {
        if (pipeline instanceof WebGpuRenderPipeline wgPipe) {
            int id = wgPipe.id();
            if (id == lastPipelineId) return;
            lastPipelineId = id;
            ensureRoom(2);
            cmdBuf[count++] = OP_SET_PIPELINE;
            cmdBuf[count++] = id;
        }
    }

    @Override
    public void setUniform(int index, Object value) {
        if (value == null) {
            ensureRoom(2);
            cmdBuf[count++] = OP_SET_UNIFORM_NULL;
            cmdBuf[count++] = index;
        } else if (value instanceof TextureViewAndSampler tvs) {
            int viewId = tvs.view() instanceof WebGpuTextureView v ? v.id() : 0;
            int samplerId = tvs.sampler() instanceof WebGpuSampler s ? s.id() : 0;
            ensureRoom(4);
            cmdBuf[count++] = OP_SET_UNIFORM_TEX;
            cmdBuf[count++] = index;
            cmdBuf[count++] = viewId;
            cmdBuf[count++] = samplerId;
        } else if (value instanceof WebGpuTextureView view) {
            // Input attachment (subpassInput) bound without a sampler
            ensureRoom(4);
            cmdBuf[count++] = OP_SET_UNIFORM_TEX;
            cmdBuf[count++] = index;
            cmdBuf[count++] = view.id();
            cmdBuf[count++] = 0;
        } else if (value instanceof GpuBufferSlice slice) {
            int bufId = slice.buffer() instanceof WebGpuBuffer b ? b.id() : 0;
            ensureRoom(7);
            cmdBuf[count++] = OP_SET_UNIFORM_BUF;
            cmdBuf[count++] = index;
            cmdBuf[count++] = bufId;
            writeLong(slice.offset());
            writeLong(slice.length());
        } else if (value instanceof WebGpuBuffer buf) {
            ensureRoom(7);
            cmdBuf[count++] = OP_SET_UNIFORM_BUF;
            cmdBuf[count++] = index;
            cmdBuf[count++] = buf.id();
            writeLong(0L);
            writeLong(buf.size());
        }
    }

    @Override
    public void pushConstants(ByteBuffer value) {
        if (value == null) return;
        int len = Math.min(256, value.remaining());
        if (len <= 0) return;
        int words = (len + 3) >>> 2;
        ensureRoom(3 + words);
        cmdBuf[count++] = OP_PUSH_CONSTANTS;
        cmdBuf[count++] = len;
        cmdBuf[count++] = words;
        int pos = value.position();
        int fullWords = len >>> 2;
        if (value.order() == ByteOrder.LITTLE_ENDIAN) {
            for (int w = 0; w < fullWords; w++) {
                cmdBuf[count++] = value.getInt(pos + (w << 2));
            }
        } else {
            for (int w = 0; w < fullWords; w++) {
                int base = pos + (w << 2);
                int b0 = value.get(base) & 0xFF;
                int b1 = value.get(base + 1) & 0xFF;
                int b2 = value.get(base + 2) & 0xFF;
                int b3 = value.get(base + 3) & 0xFF;
                cmdBuf[count++] = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
            }
        }
        if (fullWords < words) {
            int base = pos + (fullWords << 2);
            int b0 = base < pos + len ? (value.get(base) & 0xFF) : 0;
            int b1 = base + 1 < pos + len ? (value.get(base + 1) & 0xFF) : 0;
            int b2 = base + 2 < pos + len ? (value.get(base + 2) & 0xFF) : 0;
            int b3 = base + 3 < pos + len ? (value.get(base + 3) & 0xFF) : 0;
            cmdBuf[count++] = b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
        }
    }

    @Override
    public void setViewport(int x, int y, int width, int height) {
        if (hasViewport && lastVpX == x && lastVpY == y && lastVpW == width && lastVpH == height) {
            return;
        }
        hasViewport = true;
        lastVpX = x;
        lastVpY = y;
        lastVpW = width;
        lastVpH = height;
        ensureRoom(5);
        cmdBuf[count++] = OP_SET_VIEWPORT;
        cmdBuf[count++] = x;
        cmdBuf[count++] = y;
        cmdBuf[count++] = width;
        cmdBuf[count++] = height;
    }

    @Override
    public void enableScissor(int x, int y, int width, int height) {
        scissorEnabled = true;
        ensureRoom(5);
        cmdBuf[count++] = OP_ENABLE_SCISSOR;
        cmdBuf[count++] = x;
        cmdBuf[count++] = y;
        cmdBuf[count++] = width;
        cmdBuf[count++] = height;
    }

    @Override
    public void disableScissor() {
        if (!scissorEnabled) return;
        scissorEnabled = false;
        ensureRoom(1);
        cmdBuf[count++] = OP_DISABLE_SCISSOR;
    }

    @Override
    public void setVertexBuffer(int slot, GpuBufferSlice slice) {
        if (slice != null && slice.buffer() instanceof WebGpuBuffer buf) {
            ensureRoom(7);
            cmdBuf[count++] = OP_SET_VERTEX_BUF;
            cmdBuf[count++] = slot;
            cmdBuf[count++] = buf.id();
            writeLong(slice.offset());
            writeLong(slice.length());
        }
    }

    @Override
    public void setIndexBuffer(GpuBuffer buffer, IndexType indexType) {
        if (buffer instanceof WebGpuBuffer buf) {
            this.currentIndexType = indexType != null ? indexType : IndexType.INT;
            int bufId = buf.id();
            int ord = this.currentIndexType.ordinal();
            if (bufId == lastIndexBufId && ord == lastIndexTypeOrd) return;
            lastIndexBufId = bufId;
            lastIndexTypeOrd = ord;
            ensureRoom(3);
            cmdBuf[count++] = OP_SET_INDEX_BUF;
            cmdBuf[count++] = bufId;
            cmdBuf[count++] = ord;
        }
    }

    @Override
    public void drawIndexed(int indexCount, int instanceCount, int firstIndex, int vertexOffset, int firstInstance) {
        ensureRoom(6);
        cmdBuf[count++] = OP_DRAW_INDEXED;
        cmdBuf[count++] = indexCount;
        cmdBuf[count++] = instanceCount;
        cmdBuf[count++] = firstIndex;
        cmdBuf[count++] = vertexOffset;
        cmdBuf[count++] = firstInstance;
    }

    @Override
    public void multiDrawIndexed(IntBuffer drawParameters, int instanceCount, int firstInstance, int drawCount) {
        if (drawParameters == null || drawCount <= 0) return;
        int base = drawParameters.position();
        if (drawCount == 1) {
            drawIndexed(
                drawParameters.get(base + 1),
                instanceCount,
                drawParameters.get(base),
                drawParameters.get(base + 2),
                firstInstance
            );
            return;
        }
        long paramsAddr = tryIntBufferAddr(drawParameters);
        if (paramsAddr != 0L) {
            flush();
            WebGpuBridge.multiDrawIndexedInterleavedAddr(paramsAddr, instanceCount, firstInstance, drawCount);
            return;
        }
        final int maxChunk = (CAP - 4) / 3;
        final boolean hasArr = drawParameters.hasArray();
        final int[] arr = hasArr ? drawParameters.array() : null;
        final int arrOff = hasArr ? drawParameters.arrayOffset() + base : 0;
        int offset = 0;
        while (offset < drawCount) {
            int chunk = Math.min(maxChunk, drawCount - offset);
            int intsNeeded = 4 + chunk * 3;
            ensureRoom(intsNeeded);
            cmdBuf[count++] = OP_MULTI_DRAW_INDEXED;
            cmdBuf[count++] = chunk;
            cmdBuf[count++] = instanceCount;
            cmdBuf[count++] = firstInstance;
            if (hasArr) {
                System.arraycopy(arr, arrOff + offset * 3, cmdBuf, count, chunk * 3);
                count += chunk * 3;
            } else {
                for (int i = 0; i < chunk; i++) {
                    int p = base + (offset + i) * 3;
                    cmdBuf[count++] = drawParameters.get(p);
                    cmdBuf[count++] = drawParameters.get(p + 1);
                    cmdBuf[count++] = drawParameters.get(p + 2);
                }
            }
            offset += chunk;
        }
    }

    @Override
    public void multiDrawIndexed(PointerBuffer firstIndexOffsets, IntBuffer indexCounts, IntBuffer vertexOffsets, int drawCount) {
        if (firstIndexOffsets == null || indexCounts == null || drawCount <= 0) return;
        int idxBytes = (currentIndexType == IndexType.SHORT) ? 2 : 4;
        int fOff = firstIndexOffsets.position();
        int cOff = indexCounts.position();
        int vOff = vertexOffsets != null ? vertexOffsets.position() : 0;
        if (drawCount == 1) {
            int firstIndex = (int) (firstIndexOffsets.get(fOff) / idxBytes);
            int indexCount = indexCounts.get(cOff);
            int vertexOffset = vertexOffsets != null ? vertexOffsets.get(vOff) : 0;
            drawIndexed(indexCount, 1, firstIndex, vertexOffset, 0);
            return;
        }
        long fAddr = NATIVE_LITTLE_ENDIAN ? firstIndexOffsets.address() : 0L;
        long cAddr = tryIntBufferAddr(indexCounts);
        long vAddr = vertexOffsets != null ? tryIntBufferAddr(vertexOffsets) : 0L;
        if (fAddr != 0L && cAddr != 0L && (vertexOffsets == null || vAddr != 0L)) {
            flush();
            WebGpuBridge.multiDrawIndexedSeparateAddr(fAddr, cAddr, vAddr, idxBytes, drawCount);
            return;
        }
        final int maxChunk = (CAP - 4) / 3;
        int offset = 0;
        while (offset < drawCount) {
            int chunk = Math.min(maxChunk, drawCount - offset);
            ensureRoom(4 + chunk * 3);
            cmdBuf[count++] = OP_MULTI_DRAW_INDEXED;
            cmdBuf[count++] = chunk;
            cmdBuf[count++] = 1;
            cmdBuf[count++] = 0;
            for (int i = 0; i < chunk; i++) {
                int idx = offset + i;
                cmdBuf[count++] = (int) (firstIndexOffsets.get(fOff + idx) / idxBytes);
                cmdBuf[count++] = indexCounts.get(cOff + idx);
                cmdBuf[count++] = vertexOffsets != null ? vertexOffsets.get(vOff + idx) : 0;
            }
            offset += chunk;
        }
    }

    @Override
    public void drawIndexedIndirect(GpuBufferSlice commands, int drawCount) {
        if (commands == null || drawCount <= 0 || !(commands.buffer() instanceof WebGpuBuffer buf)) return;
        ensureRoom(5);
        cmdBuf[count++] = OP_DRAW_INDEXED_INDIRECT;
        cmdBuf[count++] = buf.id();
        writeLong(commands.offset());
        cmdBuf[count++] = drawCount;
    }

    @Override
    public void draw(int vertexCount, int instanceCount, int firstVertex, int firstInstance) {
        ensureRoom(5);
        cmdBuf[count++] = OP_DRAW;
        cmdBuf[count++] = vertexCount;
        cmdBuf[count++] = instanceCount;
        cmdBuf[count++] = firstVertex;
        cmdBuf[count++] = firstInstance;
    }

    @Override
    public void multiDraw(IntBuffer drawParameters, int instanceCount, int firstInstance, int drawCount) {
        if (drawParameters == null || drawCount <= 0) return;
        int base = drawParameters.position();
        if (drawCount == 1) {
            draw(drawParameters.get(base + 1), instanceCount, drawParameters.get(base), firstInstance);
            return;
        }
        long paramsAddr = tryIntBufferAddr(drawParameters);
        if (paramsAddr != 0L) {
            flush();
            WebGpuBridge.multiDrawInterleavedAddr(paramsAddr, instanceCount, firstInstance, drawCount);
            return;
        }
        final int maxChunk = (CAP - 4) / 2;
        final boolean hasArr = drawParameters.hasArray();
        final int[] arr = hasArr ? drawParameters.array() : null;
        final int arrOff = hasArr ? drawParameters.arrayOffset() + base : 0;
        int offset = 0;
        while (offset < drawCount) {
            int chunk = Math.min(maxChunk, drawCount - offset);
            ensureRoom(4 + chunk * 2);
            cmdBuf[count++] = OP_MULTI_DRAW;
            cmdBuf[count++] = chunk;
            cmdBuf[count++] = instanceCount;
            cmdBuf[count++] = firstInstance;
            if (hasArr) {
                System.arraycopy(arr, arrOff + offset * 2, cmdBuf, count, chunk * 2);
                count += chunk * 2;
            } else {
                for (int i = 0; i < chunk; i++) {
                    int p = base + (offset + i) * 2;
                    cmdBuf[count++] = drawParameters.get(p);
                    cmdBuf[count++] = drawParameters.get(p + 1);
                }
            }
            offset += chunk;
        }
    }

    @Override
    public void multiDraw(IntBuffer firstVertices, IntBuffer vertexCounts, int drawCount) {
        if (firstVertices == null || vertexCounts == null || drawCount <= 0) return;
        int vOff = firstVertices.position();
        int cOff = vertexCounts.position();
        if (drawCount == 1) {
            draw(vertexCounts.get(cOff), 1, firstVertices.get(vOff), 0);
            return;
        }
        long fvAddr = tryIntBufferAddr(firstVertices);
        long vcAddr = tryIntBufferAddr(vertexCounts);
        if (fvAddr != 0L && vcAddr != 0L) {
            flush();
            WebGpuBridge.multiDrawSeparateAddr(fvAddr, vcAddr, drawCount);
            return;
        }
        final int maxChunk = (CAP - 4) / 2;
        int offset = 0;
        while (offset < drawCount) {
            int chunk = Math.min(maxChunk, drawCount - offset);
            ensureRoom(4 + chunk * 2);
            cmdBuf[count++] = OP_MULTI_DRAW;
            cmdBuf[count++] = chunk;
            cmdBuf[count++] = 1;
            cmdBuf[count++] = 0;
            for (int i = 0; i < chunk; i++) {
                int idx = offset + i;
                cmdBuf[count++] = firstVertices.get(vOff + idx);
                cmdBuf[count++] = vertexCounts.get(cOff + idx);
            }
            offset += chunk;
        }
    }

    @Override
    public void drawIndirect(GpuBufferSlice commands, int drawCount) {
        if (commands == null || drawCount <= 0 || !(commands.buffer() instanceof WebGpuBuffer buf)) return;
        ensureRoom(5);
        cmdBuf[count++] = OP_DRAW_INDIRECT;
        cmdBuf[count++] = buf.id();
        writeLong(commands.offset());
        cmdBuf[count++] = drawCount;
    }

    @Override
    public void writeTimestamp(GpuQueryPool pool, int index) {
        if (pool instanceof WebGpuQueryPool wgPool && wgPool.id() != 0 && index >= 0 && index < wgPool.size()) {
            flush();
            WebGpuBridge.writeTimestamp(wgPool.id(), index);
        }
    }
}
