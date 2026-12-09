package com.mojang.renderpearl.api.buffers;

import java.nio.ByteBuffer;
import java.util.List;

public interface TransientMemory {
    ByteBuffer allocateCpu(long size, long alignment);
    ByteBuffer allocateCpu(long size, long alignment, long minimumAllocation, long elementSize);
    GpuBufferSlice.MappedView allocateStaging(long size, long alignment, int usage);
    GpuBufferSlice.MappedView allocateStaging(long size, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice allocateGpu(long size, long alignment, int usage);
    GpuBufferSlice allocateGpu(long size, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage);
    GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage);
    GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage);
    GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice uploadGpu(ByteBuffer data, long alignment, int usage);
    GpuBufferSlice uploadGpu(ByteBuffer data, long alignment, int usage, long minimumAllocation, long elementSize);
    GpuBufferSlice uploadGpu(List<ByteBuffer> data, long alignment, int usage);
    GpuBufferSlice uploadGpu(List<ByteBuffer> data, long alignment, int usage, long minimumAllocation, long elementSize);
    List<GpuBufferSlice> multiUploadStaging(List<ByteBuffer> data, long alignment, int usage);
    List<GpuBufferSlice> multiUploadGpu(List<ByteBuffer> data, long alignment, int usage);
}
