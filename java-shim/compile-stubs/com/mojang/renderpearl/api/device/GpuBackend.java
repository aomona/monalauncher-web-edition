package com.mojang.renderpearl.api.device;

public interface GpuBackend {
    String getName();
    void loadLibrary() throws BackendCreationException;
    void unloadLibrary();
    long createWindow(String title, int width, int height, long flags);
    GpuDevice createDevice(GpuDebugOptions debugOptions) throws BackendCreationException;
}
