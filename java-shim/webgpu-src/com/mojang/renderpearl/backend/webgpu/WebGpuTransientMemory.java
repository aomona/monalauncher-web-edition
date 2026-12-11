package com.mojang.renderpearl.backend.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.buffers.TransientMemory;
import org.lwjgl.system.MemoryArena;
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
    private static final long MAX_POOLED_SLAB_BYTES = 1024L * 1024L;
    private static final long MAX_COALESCED_SLAB_BYTES = 4L * 1024L * 1024L;
    private static final long MAX_COALESCE_GAP_BYTES = 4096L;
    private static final int GPU_ONLY_POOL_BIT = 0x40000000;
    private static final int INITIAL_CPU_STAGING_BYTES = 512 * 1024;
    private static final int MAX_CPU_STAGING_BYTES = 4 * 1024 * 1024;
    private static final int MAX_POOLED_CLOSERS = 2048;

    private static final class Slab {
        final WebGpuBuffer buffer;
        final int usage;
        final int poolKey;
        long cursor;
        long cpuAddr;
        int cpuCap;
        ByteBuffer cpuBuf;
        long dirtyStart;
        long dirtyEnd;
        boolean dirty;

        Slab(WebGpuBuffer buffer, int usage, int poolKey) {
            this.buffer = buffer;
            this.usage = usage;
            this.poolKey = poolKey;
        }
    }

    private final class PooledMapCloser implements Runnable {
        Slab slab;
        WebGpuBuffer buffer;
        long offset;
        int length;
        long fallbackAddr;
        ByteBuffer fallbackCpu;
        boolean closed;

        void initCoalesced(Slab slab, long offset, int length) {
            this.slab = slab;
            this.buffer = slab.buffer;
            this.offset = offset;
            this.length = length;
            this.fallbackAddr = 0L;
            this.fallbackCpu = null;
            this.closed = false;
        }

        void initDirect(WebGpuBuffer buffer, long offset, int length, long addr, ByteBuffer ownedCpu) {
            this.slab = null;
            this.buffer = buffer;
            this.offset = offset;
            this.length = length;
            this.fallbackAddr = addr;
            this.fallbackCpu = ownedCpu;
            this.closed = false;
        }

        void clearRefs() {
            this.slab = null;
            this.buffer = null;
            this.fallbackCpu = null;
            this.closed = true;
        }

        @Override
        public void run() {
            if (closed) return;
            closed = true;
            Slab s = this.slab;
            WebGpuBuffer buf = this.buffer;
            ByteBuffer owned = this.fallbackCpu;
            long off = this.offset;
            int len = this.length;
            long addr = this.fallbackAddr;
            this.slab = null;
            this.buffer = null;
            this.fallbackCpu = null;
            try {
                if (s != null) {
                    if (buf != null && !buf.isClosed() && len > 0) {
                        markSlabDirty(s, off, len);
                    }
                } else if (buf != null && !buf.isClosed() && len > 0) {
                    WebGpuBridge.writeBufferAddr(buf.id(), off, addr, len);
                }
            } finally {
                if (owned != null) {
                    MemoryUtil.memFree(owned);
                }
            }
        }
    }

    private final WebGpuDevice device;
    private final int minUniformAlign;
    private final Map<Integer, Slab> activeSlabs = new HashMap<>();
    private final Map<Integer, Deque<Slab>> freeSlabs = new HashMap<>();
    private final List<Slab> usedSlabs = new ArrayList<>();
    private final List<Slab> dirtySlabs = new ArrayList<>();
    private final List<ByteBuffer> cpuAllocs = new ArrayList<>();
    private final List<PooledMapCloser> closerPool = new ArrayList<>(128);
    private int closerCursor;
    private Slab lastAllocatedSlab;
    private long stagingAddr;
    private int stagingCap;
    private ByteBuffer stagingBuf;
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

    private PooledMapCloser acquireCloser() {
        int idx = closerCursor++;
        if (idx < closerPool.size()) {
            return closerPool.get(idx);
        }
        PooledMapCloser closer = new PooledMapCloser();
        if (closerPool.size() < MAX_POOLED_CLOSERS) {
            closerPool.add(closer);
        }
        return closer;
    }

    private boolean ensureSlabCpu(Slab s) {
        if (s.cpuAddr != 0L) return true;
        long sz = s.buffer.size();
        if (sz <= 0L || sz > MAX_COALESCED_SLAB_BYTES) return false;
        int cap = (int) sz;
        s.cpuAddr = MemoryUtil.nmemAlloc(cap);
        s.cpuCap = cap;
        s.cpuBuf = MemoryUtil.memByteBuffer(s.cpuAddr, cap);
        return true;
    }

    private static void freeSlabCpu(Slab s) {
        if (s.cpuAddr != 0L) {
            MemoryUtil.nmemFree(s.cpuAddr);
            s.cpuAddr = 0L;
            s.cpuCap = 0;
            s.cpuBuf = null;
        }
        s.dirty = false;
        s.dirtyStart = 0L;
        s.dirtyEnd = 0L;
    }

    private void markSlabDirty(Slab s, long offset, int length) {
        if (length <= 0 || s.buffer.isClosed() || s.cpuAddr == 0L) return;
        long end = offset + length;
        if (!s.dirty) {
            s.dirty = true;
            s.dirtyStart = offset;
            s.dirtyEnd = end;
            dirtySlabs.add(s);
            return;
        }
        // Flush current contiguous window before jumping over a large uninitialized gap.
        if (offset > s.dirtyEnd + MAX_COALESCE_GAP_BYTES || end + MAX_COALESCE_GAP_BYTES < s.dirtyStart) {
            flushSlab(s);
            s.dirty = true;
            s.dirtyStart = offset;
            s.dirtyEnd = end;
            return;
        }
        if (offset < s.dirtyStart) s.dirtyStart = offset;
        if (end > s.dirtyEnd) s.dirtyEnd = end;
    }

    private static void flushSlab(Slab s) {
        long start = s.dirtyStart;
        long end = s.dirtyEnd;
        s.dirty = false;
        s.dirtyStart = 0L;
        s.dirtyEnd = 0L;
        long len = end - start;
        if (len > 0L && s.cpuAddr != 0L && !s.buffer.isClosed()) {
            WebGpuBridge.writeBufferAddr(s.buffer.id(), start, s.cpuAddr + start, (int) len);
        }
    }

    public void flushPendingUploads() {
        int n = dirtySlabs.size();
        if (n == 0) return;
        for (int i = 0; i < n; i++) {
            Slab s = dirtySlabs.get(i);
            if (s.dirty) {
                flushSlab(s);
            }
        }
        dirtySlabs.clear();
    }

    private GpuBufferSlice allocateSlice(
        long size,
        long alignment,
        int usage,
        long minimumAllocation,
        long elementSize,
        boolean cpuBacked
    ) {
        int effUsage = usage | GpuBuffer.USAGE_COPY_DST | GpuBuffer.USAGE_COPY_SRC | GpuBuffer.USAGE_MAP_WRITE;
        int poolKey = cpuBacked ? effUsage : (effUsage | GPU_ONLY_POOL_BIT);
        long align = lcmAlign(alignment, elementSize);
        if ((effUsage & GpuBuffer.USAGE_UNIFORM) != 0) {
            align = lcmAlign(align, minUniformAlign);
        }
        long reqSize = Math.max(4L, size);

        Slab cur = activeSlabs.get(poolKey);
        if (cur != null) {
            long off = alignUp(cur.cursor, align);
            if (off + reqSize <= cur.buffer.size()) {
                cur.cursor = off + reqSize;
                lastAllocatedSlab = cur;
                return new GpuBufferSlice(cur.buffer, off, size);
            }
        }

        long targetCap = Math.max(DEFAULT_SLAB_SIZE, Math.max(minimumAllocation, reqSize));
        Slab next = null;
        Deque<Slab> pool = freeSlabs.get(poolKey);
        if (pool != null && !pool.isEmpty()) {
            java.util.Iterator<Slab> it = pool.iterator();
            while (it.hasNext()) {
                Slab candidate = it.next();
                if (candidate.buffer.size() >= reqSize) {
                    next = candidate;
                    it.remove();
                    break;
                }
            }
        }

        if (next == null) {
            WebGpuBuffer buf = (WebGpuBuffer) device.createBuffer(() -> "Transient", effUsage, targetCap);
            buf.transientOwner = this;
            next = new Slab(buf, effUsage, poolKey);
        }
        next.cursor = reqSize;
        usedSlabs.add(next);
        if (next.buffer.size() - reqSize >= 256L) {
            activeSlabs.put(poolKey, next);
        }
        lastAllocatedSlab = next;
        return new GpuBufferSlice(next.buffer, 0L, size);
    }

    private long tryAllocStagingScratch(int len, long alignment) {
        if (len > MAX_CPU_STAGING_BYTES) {
            return 0L;
        }
        if (stagingAddr == 0L) {
            stagingCap = INITIAL_CPU_STAGING_BYTES;
            stagingAddr = MemoryUtil.nmemAlloc(stagingCap);
            stagingBuf = MemoryUtil.memByteBuffer(stagingAddr, stagingCap);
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

    private GpuBufferSlice.MappedView mapNewSlice(GpuBufferSlice slice, Slab slab) {
        int sliceLen = (int) slice.length();
        int len = Math.max(1, sliceLen);
        if (slab != null && slab.buffer == slice.buffer() && ensureSlabCpu(slab)) {
            int off = (int) slice.offset();
            if (off >= 0 && off + len <= slab.cpuCap) {
                ByteBuffer cpu = slab.cpuBuf.slice(off, len).order(ByteOrder.nativeOrder());
                PooledMapCloser closer = acquireCloser();
                closer.initCoalesced(slab, slice.offset(), sliceLen);
                return new GpuBufferSlice.MappedView(slice, cpu, closer);
            }
        }

        long scratchAddr = tryAllocStagingScratch(len, 16L);
        final boolean fromScratch = scratchAddr != 0L;
        ByteBuffer cpu = fromScratch
            ? stagingBuf.slice((int) (scratchAddr - stagingAddr), len).order(ByteOrder.nativeOrder())
            : MemoryUtil.memAlloc(len).order(ByteOrder.nativeOrder());
        long uploadAddr = fromScratch ? scratchAddr : MemoryUtil.memAddress0(cpu);
        PooledMapCloser closer = acquireCloser();
        closer.initDirect((WebGpuBuffer) slice.buffer(), slice.offset(), sliceLen, uploadAddr, fromScratch ? null : cpu);
        return new GpuBufferSlice.MappedView(slice, cpu, closer);
    }

    private static void copyByteBufferToArena(ByteBuffer data, byte[] dstSlab, int dstOff, int len) {
        long srcAddr = WebGpuDevice.tryMemAddress(data);
        if (srcAddr != 0L) {
            System.arraycopy(MemoryArena.slab(srcAddr), MemoryArena.offset(srcAddr), dstSlab, dstOff, len);
        } else if (data.hasArray()) {
            System.arraycopy(data.array(), data.arrayOffset() + data.position(), dstSlab, dstOff, len);
        } else {
            data.duplicate().get(dstSlab, dstOff, len);
        }
    }

    private void uploadIntoSlice(GpuBufferSlice slice, Slab slab, ByteBuffer data) {
        if (data == null) return;
        int len = data.remaining();
        if (len <= 0) return;
        if (slab != null && slab.buffer == slice.buffer() && ensureSlabCpu(slab)) {
            int off = (int) slice.offset();
            if (off >= 0 && off + len <= slab.cpuCap) {
                copyByteBufferToArena(data, MemoryArena.slab(slab.cpuAddr), MemoryArena.offset(slab.cpuAddr) + off, len);
                markSlabDirty(slab, slice.offset(), len);
                return;
            }
        }
        uploadDirect(slice, data);
    }

    private static void uploadDirect(GpuBufferSlice slice, ByteBuffer data) {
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
        flushPendingUploads();
        activeSlabs.clear();
        lastAllocatedSlab = null;
        for (int i = 0, n = usedSlabs.size(); i < n; i++) {
            Slab s = usedSlabs.get(i);
            s.cursor = 0L;
            Deque<Slab> pool = freeSlabs.computeIfAbsent(s.poolKey, k -> new ArrayDeque<>());
            if (pool.size() < MAX_POOLED_SLABS_PER_USAGE && s.buffer.size() <= MAX_POOLED_SLAB_BYTES && !s.buffer.isClosed()) {
                pool.addLast(s);
            } else {
                freeSlabCpu(s);
                s.buffer.close();
            }
        }
        usedSlabs.clear();
        for (int i = 0, n = cpuAllocs.size(); i < n; i++) {
            MemoryUtil.memFree(cpuAllocs.get(i));
        }
        cpuAllocs.clear();
        int usedClosers = Math.min(closerCursor, closerPool.size());
        for (int i = 0; i < usedClosers; i++) {
            closerPool.get(i).clearRefs();
        }
        closerCursor = 0;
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
            stagingBuf = MemoryUtil.memByteBuffer(stagingAddr, grown);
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
            return stagingBuf.slice((int) (scratchAddr - stagingAddr), len).order(ByteOrder.nativeOrder());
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
        GpuBufferSlice slice = allocateSlice(size, alignment, usage, minimumAllocation, elementSize, true);
        return mapNewSlice(slice, lastAllocatedSlab);
    }

    @Override
    public GpuBufferSlice allocateGpu(long size, long alignment, int usage) {
        return allocateSlice(size, alignment, usage, 0L, 1L, false);
    }

    @Override
    public GpuBufferSlice allocateGpu(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        return allocateSlice(size, alignment, usage, minimumAllocation, elementSize, false);
    }

    @Override
    public GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage) {
        return allocateGpuMapped(size, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice.MappedView allocateGpuMapped(long size, long alignment, int usage, long minimumAllocation, long elementSize) {
        GpuBufferSlice slice = allocateSlice(size, alignment, usage, minimumAllocation, elementSize, true);
        return mapNewSlice(slice, lastAllocatedSlab);
    }

    @Override
    public GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadStaging(ByteBuffer data, long alignment, int usage, long minimumAllocation, long elementSize) {
        GpuBufferSlice slice = allocateSlice(data.remaining(), alignment, usage, minimumAllocation, elementSize, true);
        uploadIntoSlice(slice, lastAllocatedSlab, data);
        return slice;
    }

    @Override
    public GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage) {
        return uploadStaging(data, alignment, usage, 0L, 1L);
    }

    @Override
    public GpuBufferSlice uploadStaging(List<ByteBuffer> data, long alignment, int usage, long minimumAllocation, long elementSize) {
        long total = 0L;
        for (int i = 0, n = data.size(); i < n; i++) {
            total += data.get(i).remaining();
        }
        GpuBufferSlice slice = allocateSlice(total, alignment, usage, minimumAllocation, elementSize, true);
        Slab slab = lastAllocatedSlab;
        if (total > 0L && slab != null && slab.buffer == slice.buffer() && ensureSlabCpu(slab)) {
            int baseOff = (int) slice.offset();
            if (baseOff >= 0 && baseOff + total <= slab.cpuCap) {
                byte[] dstSlab = MemoryArena.slab(slab.cpuAddr);
                int dstBase = MemoryArena.offset(slab.cpuAddr) + baseOff;
                int cursor = 0;
                for (int i = 0, n = data.size(); i < n; i++) {
                    ByteBuffer b = data.get(i);
                    int rem = b.remaining();
                    if (rem > 0) {
                        copyByteBufferToArena(b, dstSlab, dstBase + cursor, rem);
                        cursor += rem;
                    }
                }
                markSlabDirty(slab, slice.offset(), cursor);
                return slice;
            }
        }
        long off = 0L;
        for (int i = 0, n = data.size(); i < n; i++) {
            ByteBuffer b = data.get(i);
            int rem = b.remaining();
            if (rem > 0) {
                uploadDirect(slice.slice(off, rem), b);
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
        int n = data.size();
        List<GpuBufferSlice> out = new ArrayList<>(n);
        for (int i = 0; i < n; i++) {
            out.add(uploadStaging(data.get(i), alignment, usage));
        }
        return out;
    }

    @Override
    public List<GpuBufferSlice> multiUploadGpu(List<ByteBuffer> data, long alignment, int usage) {
        return multiUploadStaging(data, alignment, usage);
    }
}
