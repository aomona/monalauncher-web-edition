package com.mojang.renderpearl.api.buffers;

import com.mojang.renderpearl.util.UncheckedAutoCloseable;
import java.nio.ByteBuffer;

public record GpuBufferSlice(GpuBuffer buffer, long offset, long length) {
    public GpuBufferSlice slice(long offset, long length) {
        return new GpuBufferSlice(buffer, this.offset + offset, length);
    }

    public MappedView map(boolean read, boolean write) {
        return buffer.map(offset, length, read, write);
    }

    public record MappedView(GpuBufferSlice slice, ByteBuffer data, Runnable onClose) implements UncheckedAutoCloseable {
        @Override
        public void close() {
            if (onClose != null) onClose.run();
        }
    }
}
