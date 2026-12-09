package org.lwjgl.util.vma;

import org.lwjgl.system.MemoryStack;
import org.lwjgl.vulkan.VkInstance;
import org.lwjgl.vulkan.VkDevice;

public final class VmaVulkanFunctions {
    private VkInstance instance;
    private VkDevice device;

    private VmaVulkanFunctions() {}
    public static VmaVulkanFunctions calloc(MemoryStack stack) { return new VmaVulkanFunctions(); }

    public VkInstance instance() { return instance; }
    public VkDevice device() { return device; }
    public VmaVulkanFunctions set(VkInstance instance, VkDevice device) {
        this.instance = instance;
        this.device = device;
        return this;
    }
}
