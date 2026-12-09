package org.lwjgl.sdl;

import java.nio.LongBuffer;
import org.lwjgl.PointerBuffer;
import org.lwjgl.vulkan.VkAllocationCallbacks;
import org.lwjgl.vulkan.VkInstance;
import org.lwjgl.vulkan.VkPhysicalDevice;

public final class SDLVulkan {
    private SDLVulkan() {}

    public static boolean SDL_Vulkan_CreateSurface(long window, VkInstance instance, VkAllocationCallbacks allocator,
                                                    LongBuffer surface) { return false; }
    public static PointerBuffer SDL_Vulkan_GetInstanceExtensions() { return null; }
    public static boolean SDL_Vulkan_GetPresentationSupport(VkInstance instance, VkPhysicalDevice device,
                                                           int queueFamilyIndex) { return false; }
    public static long SDL_Vulkan_GetVkGetInstanceProcAddr() { return 0; }
    public static boolean SDL_Vulkan_LoadLibrary(CharSequence path) { return false; }
    public static void SDL_Vulkan_UnloadLibrary() {}
}
