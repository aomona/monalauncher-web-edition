package com.mojang.renderpearl.backend.api;

import com.mojang.renderpearl.util.UncheckedAutoCloseable;

public interface BackendRenderPipeline extends UncheckedAutoCloseable {
    boolean isClosed();

    interface Pending {
        Pending NULL = () -> null;
        BackendRenderPipeline finishCompile();
    }
}
