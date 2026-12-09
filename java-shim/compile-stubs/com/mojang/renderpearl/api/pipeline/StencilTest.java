package com.mojang.renderpearl.api.pipeline;

public record StencilTest(PerFace front, PerFace back) {
    public record PerFace(
        Op fail,
        Op pass,
        Op depthFail,
        CompareOp compare,
        byte compareMask,
        byte writeMask,
        byte reference
    ) {}

    public enum Op {
        KEEP,
        ZERO,
        REPLACE,
        INCREMENT_CLAMP,
        DECREEMENT_CLAMP,
        INVERT,
        INCREMENT_WRAP,
        DECREMENT_WRAP
    }
}
