package com.mojang.renderpearl.api;

public enum GpuFormat {
    R8_UNORM, R8_SNORM, RG8_UNORM, RG8_SNORM, RGB8_UNORM, RGB8_SNORM, RGBA8_UNORM, RGBA8_SNORM,
    R16_UNORM, R16_SNORM, RG16_UNORM, RG16_SNORM, RGB16_UNORM, RGB16_SNORM, RGBA16_UNORM, RGBA16_SNORM,
    R8_UINT, R8_SINT, RG8_UINT, RG8_SINT, RGB8_UINT, RGB8_SINT, RGBA8_UINT, RGBA8_SINT,
    R16_UINT, R16_SINT, RG16_UINT, RG16_SINT, RGB16_UINT, RGB16_SINT, RGBA16_UINT, RGBA16_SINT,
    R32_UINT, R32_SINT, RG32_UINT, RG32_SINT, RGB32_UINT, RGB32_SINT, RGBA32_UINT, RGBA32_SINT,
    R16_FLOAT, RG16_FLOAT, RGB16_FLOAT, RGBA16_FLOAT,
    R32_FLOAT, RG32_FLOAT, RGB32_FLOAT, RGBA32_FLOAT,
    RGB10A2_UNORM, RGB10A2_UINT, RG11B10_FLOAT,
    D32_FLOAT, D32_FLOAT_S8_UINT, D24_UNORM_S8_UINT, D16_UNORM, S8_UINT;

    public int blockSize() { return 4; }
    public int byteAlignment() { return 4; }
    public ComponentType componentType() { return ComponentType.UNORM_8; }
    public int componentCount() { return 4; }
    public boolean hasColorAspect() { return true; }
    public boolean hasDepthAspect() { return false; }
    public boolean hasStencilAspect() { return false; }

    public enum ComponentType {
        UNORM_8, SNORM_8, UINT_8, SINT_8,
        UNORM_16, SNORM_16, UINT_16, SINT_16, FLOAT_16,
        UINT_32, SINT_32, FLOAT_32,
        OPAQUE_8, OPAQUE_16, OPAQUE_32, OPAQUE_64;

        public int byteSize() { return 1; }
    }
}
