package org.lwjgl.util.vma;

import org.lwjgl.system.MemoryStack;
import org.lwjgl.vulkan.VkInstance;
import org.lwjgl.vulkan.VkDevice;
import org.lwjgl.vulkan.VkPhysicalDevice;

public final class VmaAllocatorCreateInfo {
    private VkInstance instance;
    private VkDevice device;
    private VkPhysicalDevice physicalDevice;
    private VmaVulkanFunctions pVulkanFunctions;
    private int vulkanApiVersion;

    private VmaAllocatorCreateInfo() {}
    public static VmaAllocatorCreateInfo calloc(MemoryStack stack) { return new VmaAllocatorCreateInfo(); }

    public VkInstance instance() { return instance; }
    public VmaAllocatorCreateInfo instance(VkInstance value) { instance = value; return this; }
    public VkDevice device() { return device; }
    public VmaAllocatorCreateInfo device(VkDevice value) { device = value; return this; }
    public VkPhysicalDevice physicalDevice() { return physicalDevice; }
    public VmaAllocatorCreateInfo physicalDevice(VkPhysicalDevice value) { physicalDevice = value; return this; }
    public VmaVulkanFunctions pVulkanFunctions() { return pVulkanFunctions; }
    public VmaAllocatorCreateInfo pVulkanFunctions(VmaVulkanFunctions value) { pVulkanFunctions = value; return this; }
    public int vulkanApiVersion() { return vulkanApiVersion; }
    public VmaAllocatorCreateInfo vulkanApiVersion(int value) { vulkanApiVersion = value; return this; }
}
