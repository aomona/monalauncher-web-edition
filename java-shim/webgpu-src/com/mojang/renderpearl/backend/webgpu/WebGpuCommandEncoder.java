package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.buffers.TransientMemory;
import com.mojang.renderpearl.api.commands.GpuFence;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.commands.RenderPass;
import com.mojang.renderpearl.api.commands.RenderPassDescriptor;
import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import com.mojang.renderpearl.backend.api.CommandEncoderBackend;
import com.mojang.renderpearl.backend.api.RenderPassBackend;
import org.joml.Vector4fc;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalDouble;

public final class WebGpuCommandEncoder implements CommandEncoderBackend {
    private final WebGpuTransientMemory transientMemory;
    private final Map<Integer, Runnable> readbackCallbacks = new HashMap<>();
    private final int[] completedPollBuf = new int[32];
    private final WebGpuRenderPass reusablePass = new WebGpuRenderPass(this);
    private int[] passColorViewIds = new int[4];
    private int[] passHasColorClear = new int[4];
    private float[] passColorClears = new float[16];
    private int nextCallbackId = 1;
    private WebGpuRenderPass activePass;

    public WebGpuCommandEncoder(WebGpuDevice device) {
        this.transientMemory = new WebGpuTransientMemory(device);
    }

    void flushActivePass() {
        if (activePass != null) {
            activePass.finish();
            activePass = null;
        }
    }

    private void drainCompletedCallbacks() {
        int n;
        while ((n = WebGpuBridge.pollCompletedReadbacks(completedPollBuf, completedPollBuf.length)) > 0) {
            for (int i = 0; i < n; i++) {
                Runnable cb = readbackCallbacks.remove(completedPollBuf[i]);
                if (cb != null) {
                    cb.run();
                }
            }
        }
    }

    @Override
    public void submit() {
        flushActivePass();
        WebGpuBridge.submitEncoder();
        drainCompletedCallbacks();
        transientMemory.reset();
    }

    @Override
    public TransientMemory transientMemory() {
        return transientMemory;
    }

    @Override
    public RenderPassBackend createRenderPass(RenderPassDescriptor descriptor) {
        flushActivePass();

        String label = descriptor.label() != null ? descriptor.label().get() : "RenderPass";
        List<RenderPassDescriptor.Attachment<Optional<Vector4fc>>> colors = descriptor.colorAttachments();
        int colorCount = colors != null ? colors.size() : 0;
        int neededSlots = Math.max(1, colorCount);
        if (passColorViewIds.length < neededSlots) {
            passColorViewIds = new int[neededSlots];
            passHasColorClear = new int[neededSlots];
        }
        if (passColorClears.length < neededSlots * 4) {
            passColorClears = new float[neededSlots * 4];
        }
        Arrays.fill(passColorViewIds, 0, neededSlots, 0);
        Arrays.fill(passHasColorClear, 0, neededSlots, 0);
        for (int i = 0; i < colorCount; i++) {
            RenderPassDescriptor.Attachment<Optional<Vector4fc>> att = colors.get(i);
            if (att != null && att.textureView() instanceof WebGpuTextureView view) {
                passColorViewIds[i] = view.id();
                Optional<Vector4fc> clr = att.clearValue();
                if (clr != null && clr.isPresent()) {
                    passHasColorClear[i] = 1;
                    Vector4fc v = clr.get();
                    int base = i * 4;
                    passColorClears[base] = v.x();
                    passColorClears[base + 1] = v.y();
                    passColorClears[base + 2] = v.z();
                    passColorClears[base + 3] = v.w();
                }
            }
        }

        int depthViewId = 0;
        int hasDepthClear = 0;
        double depthClear = 1.0;
        RenderPassDescriptor.Attachment<OptionalDouble> depthAtt = descriptor.depthAttachment();
        if (depthAtt != null && depthAtt.textureView() instanceof WebGpuTextureView dView) {
            depthViewId = dView.id();
            OptionalDouble dv = depthAtt.clearValue();
            if (dv != null && dv.isPresent()) {
                hasDepthClear = 1;
                depthClear = dv.getAsDouble();
            }
        }

        RenderPass.RenderArea area = descriptor.renderArea();
        int ax = area != null ? area.x() : 0;
        int ay = area != null ? area.y() : 0;
        int aw = area != null ? area.width() : 0;
        int ah = area != null ? area.height() : 0;

        WebGpuBridge.beginRenderPass(
            label,
            colorCount,
            passColorViewIds,
            passHasColorClear,
            passColorClears,
            depthViewId,
            hasDepthClear,
            depthClear,
            ax,
            ay,
            aw,
            ah
        );
        reusablePass.reset();
        activePass = reusablePass;
        return activePass;
    }

    @Override
    public void submitRenderPass() {
        flushActivePass();
    }

    @Override
    public void clearColorTexture(GpuTexture texture, Vector4fc color) {
        flushActivePass();
        if (texture instanceof WebGpuTexture tex && color != null) {
            WebGpuBridge.clearColorTexture(tex.id(), color.x(), color.y(), color.z(), color.w());
        }
    }

    @Override
    public void clearColorAndDepthTextures(GpuTexture colorTexture, Vector4fc color, GpuTexture depthTexture, double depth) {
        flushActivePass();
        int cid = colorTexture instanceof WebGpuTexture ct ? ct.id() : 0;
        int did = depthTexture instanceof WebGpuTexture dt ? dt.id() : 0;
        float r = color != null ? color.x() : 0f;
        float g = color != null ? color.y() : 0f;
        float b = color != null ? color.z() : 0f;
        float a = color != null ? color.w() : 1f;
        int w = colorTexture != null ? colorTexture.getWidth(0) : (depthTexture != null ? depthTexture.getWidth(0) : 0);
        int h = colorTexture != null ? colorTexture.getHeight(0) : (depthTexture != null ? depthTexture.getHeight(0) : 0);
        WebGpuBridge.clearColorAndDepth(cid, r, g, b, a, did, depth, 0, 0, w, h, -1);
    }

    @Override
    public void clearColorAndDepthTextures(
        GpuTexture colorTexture,
        Vector4fc color,
        GpuTexture depthTexture,
        double depth,
        int regionX,
        int regionY,
        int regionWidth,
        int regionHeight,
        int mipLevel
    ) {
        flushActivePass();
        int cid = colorTexture instanceof WebGpuTexture ct ? ct.id() : 0;
        int did = depthTexture instanceof WebGpuTexture dt ? dt.id() : 0;
        float r = color != null ? color.x() : 0f;
        float g = color != null ? color.y() : 0f;
        float b = color != null ? color.z() : 0f;
        float a = color != null ? color.w() : 1f;
        WebGpuBridge.clearColorAndDepth(cid, r, g, b, a, did, depth, regionX, regionY, regionWidth, regionHeight, mipLevel);
    }

    @Override
    public void clearDepthTexture(GpuTexture texture, double depth) {
        flushActivePass();
        if (texture instanceof WebGpuTexture tex) {
            WebGpuBridge.clearDepthTexture(tex.id(), depth);
        }
    }

    @Override
    public void writeToBuffer(GpuBufferSlice destination, ByteBuffer data) {
        flushActivePass();
        if (destination == null || data == null) return;
        int len = data.remaining();
        if (len <= 0) return;
        WebGpuBuffer buf = (WebGpuBuffer) destination.buffer();
        long addr = WebGpuDevice.tryMemAddress(data);
        if (addr != 0L) {
            WebGpuBridge.writeBufferAddr(buf.id(), destination.offset(), addr, len);
        } else if (data.hasArray()) {
            WebGpuBridge.writeBufferBytes(buf.id(), destination.offset(), data.array(), data.arrayOffset() + data.position(), len);
        } else {
            byte[] copy = WebGpuDevice.toByteArray(data);
            WebGpuBridge.writeBufferBytes(buf.id(), destination.offset(), copy, 0, len);
        }
    }

    @Override
    public void copyToBuffer(GpuBufferSlice source, GpuBufferSlice target) {
        flushActivePass();
        if (source == null || target == null) return;
        WebGpuBuffer s = (WebGpuBuffer) source.buffer();
        WebGpuBuffer d = (WebGpuBuffer) target.buffer();
        long size = Math.min(source.length(), target.length());
        if (size > 0L) {
            WebGpuBridge.copyBufferToBuffer(s.id(), source.offset(), d.id(), target.offset(), size);
        }
    }

    @Override
    public void writeToTexture(
        GpuTexture destination,
        ByteBuffer source,
        int mipLevel,
        int depthOrLayer,
        int destX,
        int destY,
        int width,
        int height
    ) {
        flushActivePass();
        if (!(destination instanceof WebGpuTexture tex) || source == null || width <= 0 || height <= 0) return;
        int expected = width * height * tex.getFormat().blockSize();
        int byteLen = Math.min(source.remaining(), expected);
        int fmtOrd = tex.getFormat().ordinal();
        long addr = WebGpuDevice.tryMemAddress(source);
        if (addr != 0L) {
            WebGpuBridge.writeTextureAddr(tex.id(), mipLevel, destX, destY, width, height, 0, fmtOrd, addr, byteLen);
        } else if (source.hasArray()) {
            WebGpuBridge.writeTextureBytes(tex.id(), mipLevel, destX, destY, width, height, 0, fmtOrd, source.array(), source.arrayOffset() + source.position(), byteLen);
        } else {
            byte[] copy = WebGpuDevice.toByteArray(source);
            WebGpuBridge.writeTextureBytes(tex.id(), mipLevel, destX, destY, width, height, 0, fmtOrd, copy, 0, Math.min(copy.length, expected));
        }
    }

    @Override
    public void copyBufferToTexture(
        GpuBufferSlice source,
        int sourceX,
        int sourceY,
        int sourceWidth,
        int sourceHeight,
        GpuTexture destination,
        int destinationX,
        int destinationY,
        int copyWidth,
        int copyHeight,
        int mipLevel,
        int arrayLayer
    ) {
        flushActivePass();
        if (source == null || !(destination instanceof WebGpuTexture tex)) return;
        WebGpuBuffer buf = (WebGpuBuffer) source.buffer();
        int bpp = tex.getFormat().blockSize();
        long byteOffset = source.offset() + ((long) sourceY * sourceWidth + sourceX) * bpp;
        WebGpuBridge.copyBufferToTexture(
            buf.id(),
            byteOffset,
            sourceWidth,
            sourceHeight,
            tex.id(),
            mipLevel,
            destinationX,
            destinationY,
            arrayLayer,
            copyWidth,
            copyHeight,
            1
        );
    }

    @Override
    public void copyTextureToBuffer(GpuTexture source, GpuBuffer destination, long offset, Runnable onComplete, int mipLevel) {
        if (source == null) return;
        copyTextureToBuffer(
            source,
            destination,
            offset,
            onComplete,
            mipLevel,
            0,
            0,
            source.getWidth(mipLevel),
            source.getHeight(mipLevel),
            0
        );
    }

    @Override
    public void copyTextureToBuffer(
        GpuTexture source,
        GpuBuffer destination,
        long offset,
        Runnable onComplete,
        int mipLevel,
        int x,
        int y,
        int width,
        int height,
        int z
    ) {
        flushActivePass();
        if (!(source instanceof WebGpuTexture tex) || !(destination instanceof WebGpuBuffer buf)) {
            if (onComplete != null) onComplete.run();
            return;
        }
        int cbId = nextCallbackId++;
        if (onComplete != null) {
            readbackCallbacks.put(cbId, onComplete);
        }
        WebGpuBridge.copyTextureToBuffer(tex.id(), mipLevel, x, y, z, width, height, 1, buf.id(), offset, cbId);
        drainCompletedCallbacks();
    }

    @Override
    public void copyTextureToTexture(
        GpuTexture source,
        GpuTexture destination,
        int mipLevel,
        int destX,
        int destY,
        int sourceX,
        int sourceY,
        int width,
        int height
    ) {
        flushActivePass();
        if (source instanceof WebGpuTexture src && destination instanceof WebGpuTexture dst) {
            WebGpuBridge.copyTextureToTexture(src.id(), mipLevel, sourceX, sourceY, dst.id(), mipLevel, destX, destY, width, height);
        }
    }

    @Override
    public GpuFence createFence() {
        flushActivePass();
        WebGpuBridge.submitEncoder();
        drainCompletedCallbacks();
        return new WebGpuFence();
    }

    @Override
    public void writeTimestamp(GpuQueryPool queryPool, int index) {
        // Browser WebGPU timestamp-query optional; no-op when unrequested.
    }
}
