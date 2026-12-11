package org.lwjgl.webgpu;

/** Native CheerpJ JNI bridge into src/natives/webgpu.ts. */
public final class WebGpuBridge {
    private WebGpuBridge() {}

    public static native boolean isAvailable();
    public static native String getAdapterName();
    public static native String getVendorName();
    public static native String getDriverInfo();
    public static native int getDeviceType();
    public static native int getMaxTextureSize();
    public static native int getMinUniformOffsetAlignment();
    public static native long getMaxMemoryAllocationSize();
    public static native int getMaxColorAttachments();
    public static native int getSurfaceFormatOrdinal();
    public static native String pollLastDebugMessages();

    public static native int createBuffer(int usage, long size);
    public static native int createBufferFromAddr(int usage, long memAddr, int length);
    public static native int createBufferFromBytes(int usage, byte[] data, int offset, int length);
    public static native void writeBufferAddr(int bufId, long dstOffset, long memAddr, int length);
    public static native void writeBufferBytes(int bufId, long dstOffset, byte[] data, int srcOffset, int length);
    public static native void copyBufferToBuffer(int srcId, long srcOff, int dstId, long dstOff, long size);
    public static native void readBufferToAddr(int bufId, long offset, long memAddr, int length);
    public static native void readBufferToBytes(int bufId, long offset, byte[] dst, int dstOffset, int length);
    public static native void destroyBuffer(int bufId);

    public static native int createTexture(String label, int usage, int formatOrd, int width, int height, int depthOrLayers, int mipLevels);
    public static native void destroyTexture(int texId);
    public static native int createTextureView(int texId, int baseMipLevel, int mipLevels);
    public static native void destroyTextureView(int viewId);
    public static native int createSampler(int addrU, int addrV, int minFilter, int magFilter, int maxAnisotropy, double maxLod);
    public static native void destroySampler(int samplerId);

    public static native void writeTextureAddr(int texId, int mipLevel, int x, int y, int z, int w, int h, int srcStride, int formatOrd, long memAddr, int byteLen);
    public static native void writeTextureBytes(int texId, int mipLevel, int x, int y, int z, int w, int h, int srcStride, int formatOrd, byte[] data, int srcOffset, int byteLen);
    public static native void copyBufferToTexture(int bufId, long offset, int bufStride, int bufHeight, int texId, int mipLevel, int x, int y, int z, int width, int height, int depth);
    public static native void copyTextureToBuffer(int texId, int mipLevel, int x, int y, int z, int w, int h, int d, int dstBufId, long dstOffset, int callbackId);
    public static native void copyTextureToTexture(int srcTexId, int srcMip, int srcX, int srcY, int dstTexId, int dstMip, int dstX, int dstY, int w, int h);

    public static native int compilePipeline(
        String name,
        byte[] vertIrBytes,
        byte[] fragIrBytes,
        String uniformNamesJoined,
        int[] uniformBindings,
        int[] uniformTypes,
        int[] uniformFormats,
        int[] vbSlots,
        int[] vbStrides,
        int[] vbStepRates,
        int[] attrSlots,
        int[] attrLocs,
        int[] attrOffsets,
        int[] attrFormats,
        int depthCompareOp,
        int depthWrite,
        float depthBiasScale,
        float depthBiasConst,
        int[] stencilParams,
        int cull,
        int topology,
        int colorCount,
        int[] blendParams,
        int[] colorWriteMasks
    );
    public static native void destroyPipeline(int pipeId);

    public static native void clearColorTexture(int texId, float r, float g, float b, float a);
    public static native void clearDepthTexture(int texId, double depth);
    public static native void clearStencilTexture(int texId, int stencil);
    public static native void clearColorAndDepth(int colorTexId, float r, float g, float b, float a, int depthTexId, double depth, int x, int y, int w, int h, int mipLevel);

    public static native int beginRenderPass(
        String label,
        int colorCount,
        int[] colorViewIds,
        int[] hasColorClear,
        float[] colorClears,
        int depthViewId,
        int hasDepthClear,
        double depthClear,
        int hasStencilClear,
        int stencilClear,
        int areaX,
        int areaY,
        int areaW,
        int areaH
    );
    public static native int beginRenderPassFast(
        int colorCount,
        int[] colorViewIds,
        int[] hasColorClear,
        float[] colorClears,
        int depthViewId,
        int hasDepthClear,
        double depthClear,
        int hasStencilClear,
        int stencilClear,
        int areaX,
        int areaY,
        int areaW,
        int areaH
    );
    public static native void flushRenderPassCommands(int[] cmdBuf, int count);
    public static native void multiDrawIndexedInterleavedAddr(long drawParamsAddr, int instanceCount, int firstInstance, int drawCount);
    public static native void multiDrawIndexedSeparateAddr(long firstIndexOffsetsAddr, long indexCountsAddr, long vertexOffsetsAddr, int indexByteSize, int drawCount);
    public static native void multiDrawInterleavedAddr(long drawParamsAddr, int instanceCount, int firstInstance, int drawCount);
    public static native void multiDrawSeparateAddr(long firstVerticesAddr, long vertexCountsAddr, int drawCount);
    public static native void endRenderPass();
    public static native int submitEncoder();
    public static native int pollCompletedReadbacks(int[] outCallbackIds, int maxOut);

    public static native void configureSurface(int width, int height);
    public static native void blitSurfaceFromTexture(int srcViewId);
    public static native boolean presentSurface();

    public static native int createQueryPool(int size);
    public static native void destroyQueryPool(int poolId);
    public static native void writeTimestamp(int poolId, int index);
    public static native void readQueryPool(int poolId, int start, int count, int[] outLo, int[] outHi, int[] outValid);
}
