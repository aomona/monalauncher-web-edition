package com.mojang.renderpearl.api.buffers;

import com.mojang.renderpearl.util.UncheckedAutoCloseable;

public interface GpuBuffer extends UncheckedAutoCloseable {
    int USAGE_MAP_READ = 1;
    int USAGE_MAP_WRITE = 2;
    int USAGE_HINT_CLIENT_STORAGE = 4;
    int USAGE_COPY_DST = 8;
    int USAGE_COPY_SRC = 16;
    int USAGE_VERTEX = 32;
    int USAGE_INDEX = 64;
    int USAGE_UNIFORM = 128;
    int USAGE_UNIFORM_TEXEL_BUFFER = 256;
    int USAGE_INDIRECT_PARAMETERS = 512;

    long size();
    int usage();
    boolean isClosed();
    GpuBufferSlice slice(long offset, long length);
    GpuBufferSlice slice();
    GpuBufferSlice.MappedView map(boolean read, boolean write);
    GpuBufferSlice.MappedView map(long offset, long length, boolean read, boolean write);
}
