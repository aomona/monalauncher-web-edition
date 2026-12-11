package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.GpuFormat;
import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.buffers.TransientMemory;
import com.mojang.renderpearl.api.commands.GpuFence;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.commands.RenderPass;
import com.mojang.renderpearl.api.commands.RenderPassDescriptor;
import com.mojang.renderpearl.api.pipeline.RenderPassLayout;
import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import com.mojang.renderpearl.backend.api.CommandEncoderBackend;
import com.mojang.renderpearl.backend.api.RenderPassBackend;
import it.unimi.dsi.fastutil.bytes.ByteList;
import org.joml.Vector4fc;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.List;

public final class WebGpuCommandEncoder implements CommandEncoderBackend {
    private final WebGpuTransientMemory transientMemory;
    private final int[] completedPollBuf = new int[32];
    private final WebGpuRenderPass reusablePass = new WebGpuRenderPass(this);
    private int[] passColorViewIds = new int[4];
    private int[] passHasColorClear = new int[4];
    private float[] passColorClears = new float[16];
    private int nextCallbackId = 1;
    private int inFlightReadbacks;
    private WebGpuRenderPass activePass;

    // Active multi-subpass RenderPass state
    private RenderPassLayout activePassLayout;
    private List<RenderPassDescriptor.Attachment> activePassAttachments;
    private RenderPass.RenderArea activePassArea;
    private boolean[] activePassAttachmentCleared = new boolean[0];
    private boolean[] usedAsTargetScratch = new boolean[0];

    public WebGpuCommandEncoder(WebGpuDevice device) {
        this.transientMemory = new WebGpuTransientMemory(device);
    }

    void flushTransientUploads() {
        transientMemory.flushPendingUploads();
    }

    void flushActivePass() {
        if (activePass != null) {
            activePass.finish();
            activePass = null;
            activePassLayout = null;
            activePassAttachments = null;
            activePassArea = null;
        }
    }

    private void drainCompletedReadbacks() {
        if (inFlightReadbacks <= 0) return;
        int n;
        while ((n = WebGpuBridge.pollCompletedReadbacks(completedPollBuf, completedPollBuf.length)) > 0) {
            inFlightReadbacks = Math.max(0, inFlightReadbacks - n);
            if (inFlightReadbacks <= 0) break;
        }
    }

    @Override
    public void submit() {
        flushActivePass();
        transientMemory.flushPendingUploads();
        WebGpuBridge.submitEncoder();
        drainCompletedReadbacks();
        transientMemory.reset();
    }

    @Override
    public TransientMemory transientMemory() {
        return transientMemory;
    }

    @Override
    public RenderPassBackend createRenderPass(RenderPassDescriptor descriptor) {
        flushActivePass();

        activePassLayout = descriptor.layout();
        activePassAttachments = descriptor.attachments();
        activePassArea = descriptor.renderArea();

        int attCount = activePassAttachments != null ? activePassAttachments.size() : 0;
        if (activePassAttachmentCleared.length < attCount) {
            activePassAttachmentCleared = new boolean[attCount];
        } else {
            Arrays.fill(activePassAttachmentCleared, 0, attCount, false);
        }

        // If any attachment has a clearValue but is never targeted as a color/depth attachment in any subpass,
        // clear it upfront before starting subpass 0.
        if (attCount > 0 && activePassLayout != null) {
            if (usedAsTargetScratch.length < attCount) {
                usedAsTargetScratch = new boolean[attCount];
            } else {
                Arrays.fill(usedAsTargetScratch, 0, attCount, false);
            }
            boolean[] usedAsTarget = usedAsTargetScratch;
            List<RenderPassLayout.Subpass> subpasses = activePassLayout.subpasses();
            for (int s = 0; s < subpasses.size(); s++) {
                RenderPassLayout.Subpass sp = subpasses.get(s);
                ByteList colors = sp.colorAttachments();
                for (int c = 0; c < colors.size(); c++) {
                    int idx = colors.getByte(c);
                    if (idx >= 0 && idx < attCount) usedAsTarget[idx] = true;
                }
                int ds = sp.depthStencilAttachment();
                if (ds >= 0 && ds < attCount) usedAsTarget[ds] = true;
            }
            for (int i = 0; i < attCount; i++) {
                if (usedAsTarget[i]) continue;
                RenderPassDescriptor.Attachment att = activePassAttachments.get(i);
                if (att != null && att.clearValue() != null && att.textureView() instanceof WebGpuTextureView view) {
                    activePassAttachmentCleared[i] = true;
                    GpuFormat fmt = view.texture().getFormat();
                    RenderPassDescriptor.Attachment.ClearValue cv = att.clearValue();
                    if (fmt.hasColorAspect() && cv.color() != null) {
                        Vector4fc c = cv.color();
                        WebGpuBridge.clearColorTexture(((WebGpuTexture) view.texture()).id(), c.x(), c.y(), c.z(), c.w());
                    } else {
                        if (fmt.hasDepthAspect()) {
                            WebGpuBridge.clearDepthTexture(((WebGpuTexture) view.texture()).id(), cv.depth());
                        }
                        if (fmt.hasStencilAspect()) {
                            WebGpuBridge.clearStencilTexture(((WebGpuTexture) view.texture()).id(), cv.stencil() & 0xFF);
                        }
                    }
                }
            }
        }

        reusablePass.reset();
        activePass = reusablePass;
        beginSubpass(0);
        return activePass;
    }

    void beginSubpass(int subpassIndex) {
        if (activePassLayout == null || activePassAttachments == null) return;
        RenderPassLayout.Subpass sp = activePassLayout.subpass(subpassIndex);
        if (sp == null) return;

        ByteList colorIndices = sp.colorAttachments();
        int colorCount = colorIndices != null ? colorIndices.size() : 0;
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

        int attCount = activePassAttachments.size();
        for (int i = 0; i < colorCount; i++) {
            int attIdx = colorIndices.getByte(i);
            if (attIdx < 0 || attIdx >= attCount) continue;
            RenderPassDescriptor.Attachment att = activePassAttachments.get(attIdx);
            if (att != null && att.textureView() instanceof WebGpuTextureView view) {
                passColorViewIds[i] = view.id();
                if (!activePassAttachmentCleared[attIdx]) {
                    activePassAttachmentCleared[attIdx] = true;
                    RenderPassDescriptor.Attachment.ClearValue cv = att.clearValue();
                    if (cv != null && cv.color() != null) {
                        passHasColorClear[i] = 1;
                        Vector4fc v = cv.color();
                        int base = i * 4;
                        passColorClears[base] = v.x();
                        passColorClears[base + 1] = v.y();
                        passColorClears[base + 2] = v.z();
                        passColorClears[base + 3] = v.w();
                    }
                }
            }
        }

        int depthViewId = 0;
        int hasDepthClear = 0;
        double depthClear = 1.0;
        int hasStencilClear = 0;
        int stencilClear = 0;
        int depthAttIdx = sp.depthStencilAttachment();
        if (depthAttIdx >= 0 && depthAttIdx < attCount) {
            RenderPassDescriptor.Attachment depthAtt = activePassAttachments.get(depthAttIdx);
            if (depthAtt != null && depthAtt.textureView() instanceof WebGpuTextureView dView) {
                depthViewId = dView.id();
                if (!activePassAttachmentCleared[depthAttIdx]) {
                    activePassAttachmentCleared[depthAttIdx] = true;
                    RenderPassDescriptor.Attachment.ClearValue cv = depthAtt.clearValue();
                    if (cv != null) {
                        GpuFormat fmt = dView.texture().getFormat();
                        if (fmt.hasDepthAspect()) {
                            hasDepthClear = 1;
                            depthClear = cv.depth();
                        }
                        if (fmt.hasStencilAspect()) {
                            hasStencilClear = 1;
                            stencilClear = cv.stencil() & 0xFF;
                        }
                    }
                }
            }
        }

        int ax = activePassArea != null ? activePassArea.x() : 0;
        int ay = activePassArea != null ? activePassArea.y() : 0;
        int aw = activePassArea != null ? activePassArea.width() : 0;
        int ah = activePassArea != null ? activePassArea.height() : 0;

        transientMemory.flushPendingUploads();
        WebGpuBridge.beginRenderPassFast(
            colorCount,
            passColorViewIds,
            passHasColorClear,
            passColorClears,
            depthViewId,
            hasDepthClear,
            depthClear,
            hasStencilClear,
            stencilClear,
            ax,
            ay,
            aw,
            ah
        );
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
    public void clearDepthTexture(GpuTexture texture, double depth) {
        flushActivePass();
        if (texture instanceof WebGpuTexture tex) {
            WebGpuBridge.clearDepthTexture(tex.id(), depth);
        }
    }

    @Override
    public void clearStencilTexture(GpuTexture texture, byte stencil) {
        flushActivePass();
        if (texture instanceof WebGpuTexture tex) {
            WebGpuBridge.clearStencilTexture(tex.id(), stencil & 0xFF);
        }
    }

    @Override
    public void writeToBuffer(GpuBufferSlice destination, ByteBuffer data) {
        flushActivePass();
        transientMemory.flushPendingUploads();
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
        transientMemory.flushPendingUploads();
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
            WebGpuBridge.writeTextureAddr(tex.id(), mipLevel, destX, destY, depthOrLayer, width, height, 0, fmtOrd, addr, byteLen);
        } else if (source.hasArray()) {
            WebGpuBridge.writeTextureBytes(tex.id(), mipLevel, destX, destY, depthOrLayer, width, height, 0, fmtOrd, source.array(), source.arrayOffset() + source.position(), byteLen);
        } else {
            byte[] copy = WebGpuDevice.toByteArray(source);
            WebGpuBridge.writeTextureBytes(tex.id(), mipLevel, destX, destY, depthOrLayer, width, height, 0, fmtOrd, copy, 0, Math.min(copy.length, expected));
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
        transientMemory.flushPendingUploads();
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
    public void copyTextureToBuffer(
        GpuTexture source,
        GpuBuffer destination,
        long offset,
        int mipLevel,
        int x,
        int y,
        int width,
        int height
    ) {
        flushActivePass();
        transientMemory.flushPendingUploads();
        if (!(source instanceof WebGpuTexture tex) || !(destination instanceof WebGpuBuffer buf)) {
            return;
        }
        int cbId = nextCallbackId++;
        inFlightReadbacks++;
        WebGpuBridge.copyTextureToBuffer(tex.id(), mipLevel, x, y, 0, width, height, 1, buf.id(), offset, cbId);
        drainCompletedReadbacks();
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
        transientMemory.flushPendingUploads();
        WebGpuBridge.submitEncoder();
        drainCompletedReadbacks();
        return new WebGpuFence();
    }

    @Override
    public void writeTimestamp(GpuQueryPool queryPool, int index) {
        flushActivePass();
        if (queryPool instanceof WebGpuQueryPool pool && pool.id() != 0 && index >= 0 && index < pool.size()) {
            WebGpuBridge.writeTimestamp(pool.id(), index);
        }
    }
}
