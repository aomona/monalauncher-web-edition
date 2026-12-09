package org.lwjgl.system;

final class MemoryManage {
    private MemoryManage() {}

    static MemoryUtil.MemoryAllocator getInstance() {
        return MemoryUtil.getAllocator(false);
    }

    static final class DebugAllocator implements MemoryUtil.MemoryAllocator {
        DebugAllocator(MemoryUtil.MemoryAllocator allocator) {}

        @Override public long malloc(long size) { return MemoryUtil.nmemAlloc(size); }
        @Override public long calloc(long count, long size) { return MemoryUtil.nmemCalloc(count, size); }
        @Override public long realloc(long address, long size) { return MemoryUtil.nmemRealloc(address, size); }
        @Override public void free(long address) { MemoryUtil.nmemFree(address); }

        static void untrack(long address) {}
    }
}
