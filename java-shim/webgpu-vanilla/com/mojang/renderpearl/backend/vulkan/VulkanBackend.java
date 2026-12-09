package com.mojang.renderpearl.backend.vulkan;

import com.mojang.renderpearl.api.device.BackendCreationException;
import com.mojang.renderpearl.api.device.GpuBackend;
import com.mojang.renderpearl.api.device.GpuDebugOptions;
import com.mojang.renderpearl.api.device.GpuDevice;
import com.mojang.renderpearl.backend.webgpu.WebGpuBackend;

public class VulkanBackend implements GpuBackend {
    @Override
    public String getName() {
        return WebGpuBackend.INSTANCE.getName();
    }

    @Override
    public void loadLibrary() throws BackendCreationException {
        WebGpuBackend.INSTANCE.loadLibrary();
    }

    @Override
    public void unloadLibrary() {
        WebGpuBackend.INSTANCE.unloadLibrary();
    }

    public static BackendCreationException checkBackendAvailable() {
        return WebGpuBackend.checkAvailable();
    }

    @Override
    public long createWindow(String title, int width, int height, long flags) {
        return WebGpuBackend.INSTANCE.createWindow(title, width, height, flags);
    }

    @Override
    public GpuDevice createDevice(String appName, int appVersion, GpuDebugOptions debugOptions) throws BackendCreationException {
        return WebGpuBackend.INSTANCE.createDevice(appName, appVersion, debugOptions);
    }
}
