package org.lwjgl.util.vma;

import java.nio.LongBuffer;
import org.lwjgl.PointerBuffer;
import org.lwjgl.vulkan.VkBufferCreateInfo;
import org.lwjgl.vulkan.VkImageCreateInfo;

public final class Vma {
    private static final int VK_ERROR_FEATURE_NOT_PRESENT = -8;
    private Vma() {}

    public static int vmaCreateAllocator(VmaAllocatorCreateInfo info, PointerBuffer output) {
        return VK_ERROR_FEATURE_NOT_PRESENT;
    }
    public static int vmaCreateBuffer(long allocator, VkBufferCreateInfo bufferInfo, VmaAllocationCreateInfo allocationInfo,
                                      LongBuffer buffer, PointerBuffer allocation, VmaAllocationInfo mapped) {
        return VK_ERROR_FEATURE_NOT_PRESENT;
    }
    public static int vmaCreateImage(long allocator, VkImageCreateInfo imageInfo, VmaAllocationCreateInfo allocationInfo,
                                     LongBuffer image, PointerBuffer allocation, VmaAllocationInfo mapped) {
        return VK_ERROR_FEATURE_NOT_PRESENT;
    }
    public static int vmaMapMemory(long allocator, long allocation, PointerBuffer output) {
        return VK_ERROR_FEATURE_NOT_PRESENT;
    }
    public static void vmaDestroyAllocator(long allocator) {}
    public static void vmaDestroyBuffer(long allocator, long buffer, long allocation) {}
    public static void vmaDestroyImage(long allocator, long image, long allocation) {}
    public static void vmaUnmapMemory(long allocator, long allocation) {}
}
