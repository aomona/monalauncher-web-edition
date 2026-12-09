package org.lwjgl.util.vma;

import org.lwjgl.system.MemoryStack;

public final class VmaAllocationInfo {
    private int memoryType;

    private VmaAllocationInfo() {}
    public static VmaAllocationInfo calloc(MemoryStack stack) { return new VmaAllocationInfo(); }

    public int memoryType() { return memoryType; }
}
