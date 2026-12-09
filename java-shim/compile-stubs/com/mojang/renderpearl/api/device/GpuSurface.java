package com.mojang.renderpearl.api.device;

import com.mojang.renderpearl.util.UncheckedAutoCloseable;
import java.util.Collection;
import java.util.Optional;

public interface GpuSurface extends UncheckedAutoCloseable {
    void configure(Configuration configuration) throws SurfaceException;
    Optional<Configuration> currentConfiguration();
    Collection<PresentMode> supportedPresentModes();
    boolean isSuboptimal();
    boolean isAcquired();
    void acquireNextTexture() throws SurfaceException;
    void present();

    record Configuration(int width, int height, PresentMode presentMode) {}
    enum PresentMode { IMMEDIATE, MAILBOX, FIFO, FIFO_RELAXED }
}
