package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.device.BackendCreationException;
import com.mojang.renderpearl.api.device.GpuBackend;
import com.mojang.renderpearl.api.device.GpuDebugOptions;
import com.mojang.renderpearl.api.device.GpuDevice;
import com.mojang.renderpearl.frontend.FrontendGpuDevice;
import org.lwjgl.sdl.SDLVideo;
import org.lwjgl.webgpu.WebGpuBridge;

public final class WebGpuBackend implements GpuBackend {
    public static final WebGpuBackend INSTANCE = new WebGpuBackend();

    @Override
    public String getName() {
        return "WebGPU";
    }

    @Override
    public void loadLibrary() throws BackendCreationException {
        BackendCreationException err = checkAvailable();
        if (err != null) {
            throw err;
        }
    }

    @Override
    public void unloadLibrary() {
        // Browser WebGPU session lifetime is managed by MineWeb host.
    }

    public static BackendCreationException checkAvailable() {
        if (!WebGpuBridge.isAvailable()) {
            return new BackendCreationException(
                "WebGPU session is not available in this browser.",
                BackendCreationException.Reason.OTHER
            );
        }
        return null;
    }

    @Override
    public long createWindow(String title, int width, int height, long flags) {
        return SDLVideo.SDL_CreateWindow(title, width, height, flags);
    }

    @Override
    public GpuDevice createDevice(String appName, int appVersion, GpuDebugOptions debugOptions) throws BackendCreationException {
        loadLibrary();
        return new FrontendGpuDevice(new WebGpuDevice(debugOptions), debugOptions);
    }
}
