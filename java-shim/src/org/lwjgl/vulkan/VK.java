package org.lwjgl.vulkan;

import org.lwjgl.system.FunctionProvider;

public final class VK {
    private VK() {}

    public static void create() {
        // Native Vulkan loader is unavailable in the browser.
        // WebGPU mode overrides VulkanBackend directly (Vanilla JAR override / Fabric mixin),
        // so returning false from NativeLibrariesBootstrap.tryLoadingVulkan() also avoids
        // unnecessary VulkanFeatureSets reflection over native VkPhysicalDevice* structs.
        throw new UnsatisfiedLinkError("Vulkan native loader disabled in browser runtime");
    }

    public static FunctionProvider getFunctionProvider() {
        throw new IllegalStateException("Vulkan native loader disabled in browser runtime");
    }
}
