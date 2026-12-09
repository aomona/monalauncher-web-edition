package com.mojang.renderpearl.api.pipeline;

public record DepthStencilState(
    CompareOp depthTest,
    boolean writeDepth,
    float depthBiasScaleFactor,
    float depthBiasConstant,
    StencilTest stencilTest
) {}
