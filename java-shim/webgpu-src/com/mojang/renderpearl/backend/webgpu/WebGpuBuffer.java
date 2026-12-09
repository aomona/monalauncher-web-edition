package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

public final class WebGpuBuffer implements GpuBuffer {
    private static final int MAX_MAP_SCRATCH_BYTES = 4 * 1024 * 1024;

    private final int id;
    private final int usage;
    private final long size;
    private boolean closed;
    private long mapScratchAddr;
    private int mapScratchCap;
    private boolean mapScratchInUse;

    public WebGpuBuffer(int id, int usage, long size) {
        this.id = id;
        this.usage = usage;
        this.size = size;
    }

    public int id() {
        return id;
    }

    @Override
    public long size() {
        return size;
    }

    @Override
    public int usage() {
        return usage;
    }

    @Override
    public boolean isClosed() {
        return closed;
    }

    @Override
    public GpuBufferSlice slice(long offset, long length) {
        return new GpuBufferSlice(this, offset, length);
    }

    @Override
    public GpuBufferSlice slice() {
        return new GpuBufferSlice(this, 0L, size);
    }

    @Override
    public GpuBufferSlice.MappedView map(boolean read, boolean write) {
        return map(0L, size, read, write);
    }

    @Override
    public GpuBufferSlice.MappedView map(long offset, long length, boolean read, boolean write) {
        if (closed) {
            throw new IllegalStateException("Cannot map a closed WebGpuBuffer");
        }
        int len = Math.max(1, (int) length);
        final boolean useScratch = !mapScratchInUse && len <= MAX_MAP_SCRATCH_BYTES;
        final ByteBuffer cpu;
        final long addr;
        if (useScratch) {
            if (mapScratchAddr == 0L || mapScratchCap < len) {
                if (mapScratchAddr != 0L) {
                    MemoryUtil.nmemFree(mapScratchAddr);
                }
                int nextCap = mapScratchCap > 0
                    ? Math.min(MAX_MAP_SCRATCH_BYTES, Math.max(len, mapScratchCap * 2))
                    : Math.min(MAX_MAP_SCRATCH_BYTES, Math.max(len, 4096));
                mapScratchAddr = MemoryUtil.nmemAlloc(nextCap);
                mapScratchCap = nextCap;
            }
            mapScratchInUse = true;
            addr = mapScratchAddr;
            cpu = MemoryUtil.memByteBuffer(addr, len);
        } else {
            cpu = MemoryUtil.memAlloc(len).order(ByteOrder.nativeOrder());
            addr = MemoryUtil.memAddress0(cpu);
        }
        if (read && length > 0) {
            WebGpuBridge.readBufferToAddr(id, offset, addr, (int) length);
        }
        boolean[] released = { false };
        GpuBufferSlice slice = new GpuBufferSlice(this, offset, length);
        Runnable onClose = () -> {
            if (released[0]) return;
            released[0] = true;
            try {
                if (write && !closed && length > 0) {
                    WebGpuBridge.writeBufferAddr(id, offset, addr, (int) length);
                }
            } finally {
                if (useScratch) {
                    mapScratchInUse = false;
                    if (closed && mapScratchAddr != 0L) {
                        MemoryUtil.nmemFree(mapScratchAddr);
                        mapScratchAddr = 0L;
                        mapScratchCap = 0;
                    }
                } else {
                    MemoryUtil.memFree(cpu);
                }
            }
        };
        return new GpuBufferSlice.MappedView(slice, cpu, onClose);
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            WebGpuBridge.destroyBuffer(id);
            if (!mapScratchInUse && mapScratchAddr != 0L) {
                MemoryUtil.nmemFree(mapScratchAddr);
                mapScratchAddr = 0L;
                mapScratchCap = 0;
            }
        }
    }
}
