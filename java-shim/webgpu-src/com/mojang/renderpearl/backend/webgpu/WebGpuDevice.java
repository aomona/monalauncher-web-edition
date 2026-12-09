package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.GpuFormat;
import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.device.DeviceFeatures;
import com.mojang.renderpearl.api.device.DeviceInfo;
import com.mojang.renderpearl.api.device.DeviceLimits;
import com.mojang.renderpearl.api.device.DeviceType;
import com.mojang.renderpearl.api.device.GpuDebugOptions;
import com.mojang.renderpearl.api.device.HintsAndWorkarounds;
import com.mojang.renderpearl.api.pipeline.BlendFunction;
import com.mojang.renderpearl.api.pipeline.ColorTargetState;
import com.mojang.renderpearl.api.pipeline.CompareOp;
import com.mojang.renderpearl.api.pipeline.CompiledRenderPipeline;
import com.mojang.renderpearl.api.pipeline.DepthStencilState;
import com.mojang.renderpearl.api.pipeline.ShaderType;
import com.mojang.renderpearl.api.pipeline.SpvModule;
import com.mojang.renderpearl.api.pipeline.StencilTest;
import com.mojang.renderpearl.api.textures.AddressMode;
import com.mojang.renderpearl.api.textures.FilterMode;
import com.mojang.renderpearl.api.textures.GpuSampler;
import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import com.mojang.renderpearl.backend.api.BackendRenderPipeline;
import com.mojang.renderpearl.backend.api.CommandEncoderBackend;
import com.mojang.renderpearl.backend.api.GpuDeviceBackend;
import com.mojang.renderpearl.backend.api.GpuSurfaceBackend;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.OptionalDouble;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

public final class WebGpuDevice implements GpuDeviceBackend {
    private final boolean debuggingEnabled;
    private final DeviceInfo deviceInfo;
    private boolean closed;

    public WebGpuDevice(GpuDebugOptions debugOptions) {
        this.debuggingEnabled = debugOptions != null && (debugOptions.useValidationLayers() || debugOptions.logLevel() > 0);
        int maxTex = Math.max(2048, WebGpuBridge.getMaxTextureSize());
        int minUboAlign = Math.max(256, WebGpuBridge.getMinUniformOffsetAlignment());
        long maxAlloc = Math.max(64L * 1024 * 1024, WebGpuBridge.getMaxMemoryAllocationSize());
        int devTypeIdx = Math.max(0, Math.min(DeviceType.values().length - 1, WebGpuBridge.getDeviceType()));
        int maxTexelBufElements = (int) Math.min(16L * 1024 * 1024, (long) maxTex * 1024L);

        DeviceLimits limits = new DeviceLimits(
            16,
            minUboAlign,
            maxTex,
            maxAlloc,
            4096,
            1024,
            maxTexelBufElements
        );
        DeviceFeatures features = new DeviceFeatures(
            false, // dxgiSurface
            false, // wireframeFillMode
            false, // shaderDrawParameters
            true,  // multiDrawDirectInterleaved
            true,  // multiDrawDirectSeparate
            false, // multiDrawIndirect
            false, // drawIndirect
            true,  // nonZeroFirstInstance
            false  // persistentMapping
        );
        HintsAndWorkarounds hints = new HintsAndWorkarounds(false, false, false, true);
        this.deviceInfo = new DeviceInfo(
            nonEmpty(WebGpuBridge.getAdapterName(), "WebGPU Adapter"),
            nonEmpty(WebGpuBridge.getVendorName(), "WebGPU"),
            nonEmpty(WebGpuBridge.getDriverInfo(), "Browser WebGPU"),
            true,
            "WebGPU",
            1_000_000.0f,
            limits,
            features,
            Set.of("webgpu"),
            hints,
            DeviceType.values()[devTypeIdx]
        );
    }

    private static String nonEmpty(String s, String fallback) {
        return (s == null || s.isEmpty()) ? fallback : s;
    }

    static long tryMemAddress(ByteBuffer buf) {
        if (buf == null) return 0L;
        try {
            return MemoryUtil.memAddress(buf);
        } catch (IllegalArgumentException ignored) {
            return 0L;
        }
    }

    static byte[] toByteArray(ByteBuffer buf) {
        if (buf == null) return null;
        int len = buf.remaining();
        byte[] out = new byte[len];
        buf.duplicate().get(out);
        return out;
    }

    @Override
    public GpuSurfaceBackend createSurface(long window, BooleanSupplier isClosed, boolean preferDXGI) {
        return new WebGpuSurface();
    }

    @Override
    public CommandEncoderBackend createCommandEncoder() {
        return new WebGpuCommandEncoder(this);
    }

    @Override
    public GpuSampler createSampler(
        AddressMode addressModeU,
        AddressMode addressModeV,
        FilterMode minFilter,
        FilterMode magFilter,
        int maxAnisotropy,
        OptionalDouble maxLod
    ) {
        double maxLodVal = maxLod != null && maxLod.isPresent() ? maxLod.getAsDouble() : 32.0;
        int id = WebGpuBridge.createSampler(
            addressModeU.ordinal(),
            addressModeV.ordinal(),
            minFilter.ordinal(),
            magFilter.ordinal(),
            maxAnisotropy,
            maxLodVal
        );
        return new WebGpuSampler(id, addressModeU, addressModeV, minFilter, magFilter, maxAnisotropy, maxLod);
    }

    @Override
    public GpuTexture createTexture(
        String label,
        int usage,
        GpuFormat format,
        int width,
        int height,
        int depthOrLayers,
        int mipLevels
    ) {
        String safeLabel = label != null ? label : "Tex";
        int id = WebGpuBridge.createTexture(
            safeLabel,
            usage,
            format.ordinal(),
            width,
            height,
            depthOrLayers,
            mipLevels
        );
        return new WebGpuTexture(id, safeLabel, usage, format, width, height, depthOrLayers, mipLevels);
    }

    @Override
    public GpuTextureView createTextureView(GpuTexture texture, int baseMipLevel, int mipLevels) {
        WebGpuTexture tex = (WebGpuTexture) texture;
        int id = WebGpuBridge.createTextureView(tex.id(), baseMipLevel, mipLevels);
        return new WebGpuTextureView(id, tex, baseMipLevel, mipLevels);
    }

    @Override
    public GpuBuffer createBuffer(Supplier<String> label, int usage, long size) {
        long safeSize = Math.max(4L, size);
        int id = WebGpuBridge.createBuffer(usage, safeSize);
        return new WebGpuBuffer(id, usage, safeSize);
    }

    @Override
    public GpuBuffer createBuffer(Supplier<String> label, int usage, ByteBuffer data) {
        int len = data.remaining();
        int id;
        long addr = tryMemAddress(data);
        if (addr != 0L) {
            id = WebGpuBridge.createBufferFromAddr(usage, addr, len);
        } else if (data.hasArray()) {
            id = WebGpuBridge.createBufferFromBytes(usage, data.array(), data.arrayOffset() + data.position(), len);
        } else {
            byte[] copy = toByteArray(data);
            id = WebGpuBridge.createBufferFromBytes(usage, copy, 0, len);
        }
        return new WebGpuBuffer(id, usage, len);
    }

    @Override
    public List<String> getLastDebugMessages() {
        String msgs = WebGpuBridge.pollLastDebugMessages();
        if (msgs == null || msgs.isEmpty()) {
            return Collections.emptyList();
        }
        return Arrays.asList(msgs.split("\n"));
    }

    @Override
    public boolean isDebuggingEnabled() {
        return debuggingEnabled;
    }

    @Override
    public BackendRenderPipeline.Pending compilePipeline(CompiledRenderPipeline.CreateInfo info) {
        byte[] vertBytes = null;
        byte[] fragBytes = null;
        for (SpvModule mod : info.shaders()) {
            if (mod == null) continue;
            if (mod.type() == ShaderType.VERTEX) {
                vertBytes = toByteArray(mod.spv());
            } else if (mod.type() == ShaderType.FRAGMENT) {
                fragBytes = toByteArray(mod.spv());
            }
        }
        if (vertBytes == null) {
            throw new IllegalStateException("Missing vertex shader IR for pipeline: " + info.name());
        }

        List<CompiledRenderPipeline.CreateInfo.Uniform> uniforms = info.uniforms();
        int uCount = uniforms != null ? uniforms.size() : 0;
        String[] uNames = new String[uCount];
        int[] uBindings = new int[uCount];
        int[] uTypes = new int[uCount];
        int[] uFormats = new int[uCount];
        for (int i = 0; i < uCount; i++) {
            CompiledRenderPipeline.CreateInfo.Uniform u = uniforms.get(i);
            uNames[i] = u.name();
            uBindings[i] = u.binding();
            uTypes[i] = u.type().ordinal();
            uFormats[i] = u.gpuFormat() != null ? u.gpuFormat().ordinal() : -1;
        }
        String uniformNamesJoined = String.join("\n", uNames);

        List<CompiledRenderPipeline.CreateInfo.VertexBuffer> vbs = info.vertexBuffers();
        int vbCount = vbs != null ? vbs.size() : 0;
        int[] vbSlots = new int[vbCount];
        int[] vbStrides = new int[vbCount];
        int[] vbStepRates = new int[vbCount];
        for (int i = 0; i < vbCount; i++) {
            CompiledRenderPipeline.CreateInfo.VertexBuffer vb = vbs.get(i);
            vbSlots[i] = vb.bufferSlot();
            vbStrides[i] = vb.stride();
            vbStepRates[i] = vb.stepRate();
        }

        List<CompiledRenderPipeline.CreateInfo.AttribBinding> attrs = info.attribBindings();
        int attrCount = attrs != null ? attrs.size() : 0;
        int[] attrSlots = new int[attrCount];
        int[] attrLocs = new int[attrCount];
        int[] attrOffsets = new int[attrCount];
        int[] attrFormats = new int[attrCount];
        for (int i = 0; i < attrCount; i++) {
            CompiledRenderPipeline.CreateInfo.AttribBinding a = attrs.get(i);
            attrSlots[i] = a.bufferSlot();
            attrLocs[i] = a.location();
            attrOffsets[i] = a.offset();
            attrFormats[i] = a.format().ordinal();
        }

        DepthStencilState ds = info.depthStencilState();
        int depthCompareOp = ds != null && ds.depthTest() != null ? ds.depthTest().ordinal() : CompareOp.ALWAYS_PASS.ordinal();
        int depthWrite = ds != null && ds.writeDepth() ? 1 : 0;
        float depthBiasScale = ds != null ? ds.depthBiasScaleFactor() : 0f;
        float depthBiasConst = ds != null ? ds.depthBiasConstant() : 0f;

        int[] stencilParams;
        StencilTest st = ds != null ? ds.stencilTest() : null;
        if (st != null && (st.front() != null || st.back() != null)) {
            StencilTest.PerFace front = st.front() != null ? st.front() : st.back();
            StencilTest.PerFace back = st.back() != null ? st.back() : front;
            stencilParams = new int[] {
                1,
                front.fail().ordinal(),
                front.pass().ordinal(),
                front.depthFail().ordinal(),
                front.compare().ordinal(),
                front.compareMask() & 0xFF,
                front.writeMask() & 0xFF,
                front.reference() & 0xFF,
                back.fail().ordinal(),
                back.pass().ordinal(),
                back.depthFail().ordinal(),
                back.compare().ordinal(),
                back.compareMask() & 0xFF,
                back.writeMask() & 0xFF,
                back.reference() & 0xFF
            };
        } else {
            stencilParams = new int[] { 0 };
        }

        List<ColorTargetState> ctsList = info.colorTargetStates();
        int colorCount = ctsList != null ? ctsList.size() : 0;
        int len = Math.max(1, colorCount);
        int[] blendParams = new int[len * 7];
        int[] colorWriteMasks = new int[len];
        if (colorCount == 0) {
            colorWriteMasks[0] = ColorTargetState.WRITE_ALL;
        } else {
            for (int c = 0; c < colorCount; c++) {
                ColorTargetState cts = ctsList.get(c);
                if (cts == null) {
                    colorWriteMasks[c] = ColorTargetState.WRITE_ALL;
                    continue;
                }
                colorWriteMasks[c] = cts.writeMask();
                if (cts.blendFunction() != null && cts.blendFunction().isPresent()) {
                    BlendFunction bf = cts.blendFunction().get();
                    int base = c * 7;
                    blendParams[base] = 1;
                    blendParams[base + 1] = bf.color().sourceFactor().ordinal();
                    blendParams[base + 2] = bf.color().destFactor().ordinal();
                    blendParams[base + 3] = bf.color().op().ordinal();
                    blendParams[base + 4] = bf.alpha().sourceFactor().ordinal();
                    blendParams[base + 5] = bf.alpha().destFactor().ordinal();
                    blendParams[base + 6] = bf.alpha().op().ordinal();
                }
            }
        }

        int pipeId = WebGpuBridge.compilePipeline(
            info.name(),
            vertBytes,
            fragBytes,
            uniformNamesJoined,
            uBindings,
            uTypes,
            uFormats,
            vbSlots,
            vbStrides,
            vbStepRates,
            attrSlots,
            attrLocs,
            attrOffsets,
            attrFormats,
            depthCompareOp,
            depthWrite,
            depthBiasScale,
            depthBiasConst,
            stencilParams,
            info.cull() ? 1 : 0,
            info.primitiveTopology().ordinal(),
            colorCount,
            blendParams,
            colorWriteMasks
        );
        return () -> new WebGpuRenderPipeline(pipeId);
    }

    @Override
    public void close() {
        closed = true;
    }

    public boolean isClosed() {
        return closed;
    }

    @Override
    public GpuQueryPool createTimestampQueryPool(int size) {
        return new WebGpuQueryPool(size);
    }

    @Override
    public long getTimestampCalibrationOffset() {
        return 0L;
    }

    @Override
    public DeviceInfo getDeviceInfo() {
        return deviceInfo;
    }
}
