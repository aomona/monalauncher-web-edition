package org.lwjgl.util.vma;

import org.lwjgl.system.MemoryStack;

public final class VmaAllocationCreateInfo {
    private int flags;
    private int requiredFlags;
    private int preferredFlags;
    private int usage;

    private VmaAllocationCreateInfo() {}
    public static VmaAllocationCreateInfo calloc(MemoryStack stack) { return new VmaAllocationCreateInfo(); }

    public int flags() { return flags; }
    public VmaAllocationCreateInfo flags(int value) { flags = value; return this; }
    public int requiredFlags() { return requiredFlags; }
    public VmaAllocationCreateInfo requiredFlags(int value) { requiredFlags = value; return this; }
    public int preferredFlags() { return preferredFlags; }
    public VmaAllocationCreateInfo preferredFlags(int value) { preferredFlags = value; return this; }
    public int usage() { return usage; }
    public VmaAllocationCreateInfo usage(int value) { usage = value; return this; }
}
