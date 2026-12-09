package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.buffers.TransientMemory;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.webgpu.WebGpuBridge;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public final class WebGpuTransientMemory implements TransientMemory {
    private static final long DEFAULT_SLAB_SIZE = 262144L;
    private static final int MAX_POOLED_SLABS_PER_USAGE = 8;
    private static final int INITIAL_CPU_STAGING_BYTES = 512 * 1024;
    private static final int MAX_CPU_STAGING_BYTES = 4 * 1024 * 1024;

    private static final class Slab {
        final WebGpuBuffer buffer;
        final int usage;
        long cursor;

        Slab(WebGpuBuffer buffer, int usage) {
            this.buffer = buffer;
            this.usage = usage;
        }
    }

    private final WebGpuDevice device;
    private final int minUniformAlign;
    private final Map<Integer, Slab> activeSlabs = new HashMap<>();
    private final Map<Integer, Deque<Slab>> freeSlabs = new HashMap<>();
    private final List<Slab> usedSlabs = new ArrayList<>();
    private final List<ByteBuffer> cpuAllocs = new ArrayList<>();
    private long stagingAddr;
    private int stagingCap;
    private int stagingCursor;
    private int stagingOverflowPeak;

    public WebGpuTransientMemory(WebGpuDevice device) {
        this.device = device;
        this.minUniformAlign = Math.max(256, device.getDeviceInfo().limits().minUniformOffsetAlignment());
    }

    private static long gcd(long a, long b) {
        while (b != 0L) {
            long t = a % b;
            a = b;
            b = t;
        }
        return Math.max(1L, a);
    }

    private static long lcmAlign(long a, long b) {
        long x = Math.max(4L, a);
        long y = Math.max(1L, b);
        return (x / gcd(x, y)) * y;
    }

    private static long alignUp(long val, long align) {
        long rem = val % align;
        return rem == 0L ? val : val + (align - rem);
    }

    private GpuBufferSlice allocateSlice(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        int effUsage = usage | GpuBuffer.USAGE_COPY_DST | GpuBuffer.USAGE_COPY_SRC | GpuBuffer.USAGE_MAP_WRITE;
        long align = lcmAlign(alignment, elementSize);
        if ((effUsage & GpuBuffer.USAGE_UNIFORM) != 0) {
            align = lcmAlign(align, minUniformAlign);
        }
        long reqSize = Math.max(4L, size);

        Slab cur = activeSlabs.get(effUsage);
        if (cur != null) {
            long off = alignUp(cur.cursor, align);
            if (off + reqSize <= cur.buffer.size()) {
                cur.cursor = off + reqSize;
                return new GpuBufferSlice(cur.buffer, off, size);
            }
        }

        long targetCap = Math.max(DEFAULT_SLAB_SIZE, Math.max(minimumAllocation, reqSize));
        Slab next = null;
        Deque<Slab> pool = freeSlabs.get(effUsage);
        if (pool != null) {
            Deque<Slab> keep = null;
            while (!pool.isEmpty()) {
                Slab candidate = pool.pollFirst();
                if (next == null && candidate.buffer.size() >= reqSize) {
                    next = candidate;
                } else {
                    if (keep == null) keep = new ArrayDeque<>();
                    keep.addLast(candidate);
                }
            }
            if (keep != null) pool.addAll(keep);
        }

        if (next == null) {
            WebGpuBuffer buf = (WebGpuBuffer) device.createBuffer(() -> "Transient", effUsage, targetCap);
            next = new Slab(buf, effUsage);
        }
        next.cursor = reqSize;
        usedSlabs.add(next);
        if (next.buffer.size() - reqSize >= 256L) {
            activeSlabs.put(effUsage, next);
        }
        return new GpuBufferSlice(next.buffer, 0L, size);
    }

    private long tryAllocStagingScratch(int len, long alignment) {
        if (len > MAX_CPU_STAGING_BYTES) {
            return 0L;
        }
        if (stagingAddr == 0L) {
            stagingCap = INITIAL_CPU_STAGING_BYTES;
            stagingAddr = MemoryUtil.nmemAlloc(stagingCap);
            stagingCursor = 0;
        }
        long clampedAlign = Math.min(4096L, Math.max(16L, alignment));
        long alignedStart = alignUp(stagingCursor, clampedAlign);
        int paddedLen = (len + 15) & ~15;
        long nextCursor = alignedStart + paddedLen;
        if (nextCursor <= stagingCap) {
            stagingCursor = (int) nextCursor;
            return stagingAddr + alignedStart;
        }
        if (nextCursor <= MAX_CPU_STAGING_BYTES && nextCursor > stagingOverflowPeak) {
            stagingOverflowPeak = (int) nextCursor;
        }
        return 0L;
    }

    private GpuBufferSlice.MappedView mapNewSlice(GpuBufferSlice slice) {
        int len = Math.max(1, (int) slice.length());
        long scratchAddr = tryAllocStagingScratch(len, 16L);
        final boolean fromScratch = scratchAddr != 0L;
        ByteBuffer cpu = fromScratch
            ? MemoryUtil.memByteBuffer(scratchAddr, len)
            : MemoryUtil.memAlloc(len).order(ByteOrder.nativeOrder());
        long uploadAddr = fromScratch ? scratchAddr : MemoryUtil.memAddress0(cpu);
        boolean[] closed = { false };
        WebGpuBuffer wgBuf = (WebGpuBuffer) slice.buffer();
        Runnable onClose = () -> {
            if (closed[0]) return;
            closed[0] = true;
            try {
                if (!wgBuf.isClosed() && slice.length() > 0) {
                    WebGpuBridge.writeBufferAddr(wgBuf.id(), slice.offset(), uploadAddr, (int) slice.length());
                }
            } finally {
                if (!fromScratch) {
                    MemoryUtil.memFree(cpu);
                }
            }
        };
        return new GpuBufferSlice.MappedView(slice, cpu, onClose);
    }

    private static void uploadIntoSlice(GpuBufferSlice slice, ByteBuffer data) {
        if (data == null) return;
        int len = data.remaining();
        if (len <= 0) return;
        WebGpuBuffer wgBuf = (WebGpuBuffer) slice.buffer();
        long addr = WebGpuDevice.tryMemAddress(data);
        if (addr != 0L) {
            WebGpuBridge.writeBufferAddr(wgBuf.id(), slice.offset(), addr, len);
        } else if (data.hasArray()) {
            WebGpuBridge.writeBufferBytes(wgBuf.id(), slice.offset(), data.array(), data.arrayOffset() + data.position(), len);
        } else {
            byte[] tmp = WebGpuDevice.toByteArray(data);
            WebGpuBridge.writeBufferBytes(wgBuf.id(), slice.offset(), tmp, 0, len);
        }
    }

    public void reset() {
        activeSlabs.clear();
        for (Slab s : usedSlabs) {
            s.cursor = 0L;
            Deque<Slab> pool = freeSlabs.computeIfAbsent(s.usage, k -> new ArrayDeque<>());
            if (pool.size() < MAX_POOLED_SLABS_PER_USAGE && !s.buffer.isClosed()) {
                pool.addLast(s);
            } else {
                s.buffer.close();
            }
        }
        usedSlabs.clear();
        for (ByteBuffer buf : cpuAllocs) {
            MemoryUtil.memFree(buf);
        }
        cpuAllocs.clear();
        stagingCursor = 0;
        if (stagingOverflowPeak > stagingCap && stagingCap < MAX_CPU_STAGING_BYTES) {
            int grown = Math.min(
                MAX_CPU_STAGING_BYTES,
                Math.max(stagingCap * 2, (stagingOverflowPeak + 65535) & ~65535)
            );
            if (stagingAddr != 0L) {
                MemoryUtil.nmemFree(stagingAddr);
            }
            stagingAddr = MemoryUtil.nmemAlloc(grown);
            stagingCap = grown;
        }
        stagingOverflowPeak = 0;
    }

    @Override
    public ByteBuffer allocateCpu(long size, long alignment) {
        return allocateCpu(size, alignment, 0L, 1L);
    }

    @Override
    public ByteBuffer allocateCpu(long size, long alignment, long minimumAllocation, long elementSize) {
        int len = Math.max(1, (int) size);
        long align = lcmAlign(alignment, elementSize);
        long scratchAddr = tryAllocStagingScratch(len, align);
        if (scratchAddr != 0L) {
            return MemoryUtil.memByteBuffer(scratchAddr, len);
        }
        ByteBuffer buf = MemoryUtil.memAlloc(len).order(ByteOrder.nativeOrder());
        cpuAllocs.add(buf);
        return buf;
    }

    @Override
    public GpuBufferSlice.MappedView allocateStaging(long size, long alignment, int usage) {
        return allocateStaging(size, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice.MappedView allocateStaging(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        return mapNewSlice(allocateSlice(size, alignment, usage, minimumAllocation, elementSize));
    }

    @Override
    public GpuBufferSlice allocateGpu(long size, long alignment, int usage) {
        return allocateSlice(size, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice allocateGpu(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        return allocateSlice(size, alignment, usage, minimumAllocation, elementSize);
    }

    @Override
    public GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage) {
        return allocateGpuMapped(size, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        return mapNewSlice(allocateSlice(size, alignment, usage, minimumAllocation, elementSize));
    }

    @Override
    public GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage, long minimumAllocation, long elementSize) {
        GpuBufferSlice slice = allocateSlice(data.remaining(), alignment, usage, minimumAllocation, elementSize);
        uploadIntoSlice(slice, data);
        return slice;
    }

    @Override
    public GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage, long minimumAllocation, long elementSize) {
        long total = 0L;
        for (ByteBuffer b : data) total += b.remaining();
        GpuBufferSlice slice = allocateSlice(total, alignment, usage, minimumAllocation, elementSize);
        long off = 0L;
        for (ByteBuffer b : data) {
            int rem = b.remaining();
            if (rem > 0) {
                uploadIntoSlice(slice.slice(off, rem), b);
                off += rem;
            }
        }
        return slice;
    }

    @Override
    public GpuBufferSlice uploadGpu(ByteBuffer data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadGpu(ByteBuffer data, long alignment, int usage, long minimumAllocation, long elementSize) {
        return uploadStaging(data, alignment, usage, minimumAllocation, elementSize);
    }

    @Override
    public GpuBufferSlice uploadGpu(List<ByteBuffer> data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadGpu(List<ByteBuffer> data, long alignment, int usage, long minimumAllocation, long elementSize) {
        return uploadStaging(data, alignment, usage, minimumAllocation, elementSize);
    }

    @Override
    public List<GpuBufferSlice> multiUploadStaging(List<ByteBuffer> data, long alignment, int usage) {
        List<GpuBufferSlice> out = new ArrayList<>(data.size());
        for (ByteBuffer b : data) {
            out.add(uploadStaging(b, alignment, usage));
        }
        return out;
    }

    @Override
    public List<GpuBufferSlice> multiUploadGpu(List<ByteBuffer> data, long alignment, int usage) {
        return multiUploadStaging(data, alignment, usage);
    }
}
