package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.device.GpuSurface;
import com.mojang.renderpearl.api.device.SurfaceException;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import com.mojang.renderpearl.backend.api.CommandEncoderBackend;
import com.mojang.renderpearl.backend.api.GpuSurfaceBackend;
import org.lwjgl.webgpu.WebGpuBridge;
import java.util.Collection;
import java.util.EnumSet;

public final class WebGpuSurface implements GpuSurfaceBackend {
    private static final Collection<GpuSurface.PresentMode> SUPPORTED_MODES =
        EnumSet.allOf(GpuSurface.PresentMode.class);

    @Override
    public boolean isDXGI() {
        return false;
    }

    @Override
    public void configure(GpuSurface.Configuration configuration) throws SurfaceException {
        if (configuration == null) {
            throw new SurfaceException("Surface configuration cannot be null");
        }
        WebGpuBridge.configureSurface(configuration.width(), configuration.height());
    }

    @Override
    public boolean isSuboptimal() {
        return false;
    }

    @Override
    public void acquireNextTexture() throws SurfaceException {
        if (!WebGpuBridge.isAvailable()) {
            throw new SurfaceException("WebGPU surface session lost");
        }
    }

    @Override
    public void blitFromTexture(CommandEncoderBackend encoder, GpuTextureView textureView) {
        if (encoder instanceof WebGpuCommandEncoder wgEnc) {
            wgEnc.flushActivePass();
        }
        if (textureView instanceof WebGpuTextureView wgView) {
            WebGpuBridge.blitSurfaceFromTexture(wgView.id());
        }
    }

    @Override
    public void present() {
        WebGpuBridge.presentSurface();
    }

    @Override
    public Collection<GpuSurface.PresentMode> supportedPresentModes() {
        return SUPPORTED_MODES;
    }

    @Override
    public void close() {
        // Surface lifecycle stays bound to canvas in browser host.
    }
}
