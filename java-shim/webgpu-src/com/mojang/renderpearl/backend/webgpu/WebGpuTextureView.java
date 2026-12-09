package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import org.lwjgl.webgpu.WebGpuBridge;

public final class WebGpuTextureView implements GpuTextureView {
    private final int id;
    private final WebGpuTexture texture;
    private final int baseMipLevel;
    private final int mipLevels;
    private boolean closed;

    public WebGpuTextureView(int id, WebGpuTexture texture, int baseMipLevel, int mipLevels) {
        this.id = id;
        this.texture = texture;
        this.baseMipLevel = baseMipLevel;
        this.mipLevels = mipLevels;
    }

    public int id() {
        return id;
    }

    @Override
    public boolean isClosed() {
        return closed || texture.isClosed();
    }

    @Override
    public GpuTexture texture() {
        return texture;
    }

    @Override
    public int baseMipLevel() {
        return baseMipLevel;
    }

    @Override
    public int mipLevels() {
        return mipLevels;
    }

    @Override
    public int getWidth(int mipLevel) {
        return texture.getWidth(baseMipLevel + mipLevel);
    }

    @Override
    public int getHeight(int mipLevel) {
        return texture.getHeight(baseMipLevel + mipLevel);
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            WebGpuBridge.destroyTextureView(id);
        }
    }
}
