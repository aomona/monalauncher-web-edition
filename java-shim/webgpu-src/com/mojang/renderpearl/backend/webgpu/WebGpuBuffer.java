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
    private ByteBuffer mapScratchView;
    private int mapScratchViewLen;
    private GpuBufferSlice fullSlice;
    private GpuBufferSlice.MappedView cachedMappedView;
    private long cachedMapOffset = -1L;
    private long cachedMapLength = -1L;
    private final ScratchCloseCallback scratchCloser = new ScratchCloseCallback();
    WebGpuTransientMemory transientOwner;

    private final class ScratchCloseCallback implements Runnable {
        long offset;
        int length;
        boolean write;
        boolean active;

        @Override
        public void run() {
            if (!active) return;
            active = false;
            try {
                if (write && !closed && length > 0) {
                    WebGpuBridge.writeBufferAddr(id, offset, mapScratchAddr, length);
                }
            } finally {
                mapScratchInUse = false;
                if (closed && mapScratchAddr != 0L) {
                    freeScratch();
                }
            }
        }
    }

    private final class OverflowCloseCallback implements Runnable {
        private final long offset;
        private final int length;
        private final boolean write;
        private final long addr;
        private ByteBuffer cpu;
        private boolean released;

        OverflowCloseCallback(long offset, int length, boolean write, long addr, ByteBuffer cpu) {
            this.offset = offset;
            this.length = length;
            this.write = write;
            this.addr = addr;
            this.cpu = cpu;
        }

        @Override
        public void run() {
            if (released) return;
            released = true;
            ByteBuffer owned = this.cpu;
            this.cpu = null;
            try {
                if (write && !closed && length > 0) {
                    WebGpuBridge.writeBufferAddr(id, offset, addr, length);
                }
            } finally {
                if (owned != null) {
                    MemoryUtil.memFree(owned);
                }
            }
        }
    }

    public WebGpuBuffer(int id, int usage, long size) {
        this.id = id;
        this.usage = usage;
        this.size = size;
    }

    private void freeScratch() {
        if (mapScratchAddr != 0L) {
            MemoryUtil.nmemFree(mapScratchAddr);
            mapScratchAddr = 0L;
            mapScratchCap = 0;
        }
        mapScratchView = null;
        mapScratchViewLen = 0;
        cachedMappedView = null;
        cachedMapOffset = -1L;
        cachedMapLength = -1L;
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
        if (offset == 0L && length == size) {
            return slice();
        }
        return new GpuBufferSlice(this, offset, length);
    }

    @Override
    public GpuBufferSlice slice() {
        GpuBufferSlice s = fullSlice;
        if (s == null) {
            s = new GpuBufferSlice(this, 0L, size);
            fullSlice = s;
        }
        return s;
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
        if (transientOwner != null) {
            transientOwner.flushPendingUploads();
        }
        int len = Math.max(1, (int) length);
        final boolean useScratch = !mapScratchInUse && len <= MAX_MAP_SCRATCH_BYTES;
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
                mapScratchView = null;
                mapScratchViewLen = 0;
                cachedMappedView = null;
            }
            mapScratchInUse = true;
            if (mapScratchView == null || mapScratchViewLen != len) {
                mapScratchView = MemoryUtil.memByteBuffer(mapScratchAddr, len);
                mapScratchViewLen = len;
                cachedMappedView = null;
            } else {
                mapScratchView.clear().order(ByteOrder.nativeOrder());
            }
            if (read && length > 0) {
                WebGpuBridge.readBufferToAddr(id, offset, mapScratchAddr, (int) length);
            }
            scratchCloser.offset = offset;
            scratchCloser.length = (int) length;
            scratchCloser.write = write;
            scratchCloser.active = true;
            GpuBufferSlice.MappedView view = cachedMappedView;
            if (view == null || cachedMapOffset != offset || cachedMapLength != length) {
                GpuBufferSlice slice = (offset == 0L && length == size) ? slice() : new GpuBufferSlice(this, offset, length);
                view = new GpuBufferSlice.MappedView(slice, mapScratchView, scratchCloser);
                cachedMappedView = view;
                cachedMapOffset = offset;
                cachedMapLength = length;
            }
            return view;
        }

        ByteBuffer cpu = MemoryUtil.memAlloc(len).order(ByteOrder.nativeOrder());
        long addr = MemoryUtil.memAddress0(cpu);
        if (read && length > 0) {
            WebGpuBridge.readBufferToAddr(id, offset, addr, (int) length);
        }
        GpuBufferSlice slice = (offset == 0L && length == size) ? slice() : new GpuBufferSlice(this, offset, length);
        return new GpuBufferSlice.MappedView(slice, cpu, new OverflowCloseCallback(offset, (int) length, write, addr, cpu));
    }

    @Override
    public void close() {
        if (!closed) {
            closed = true;
            WebGpuBridge.destroyBuffer(id);
            if (!mapScratchInUse) {
                freeScratch();
            }
        }
    }
}
