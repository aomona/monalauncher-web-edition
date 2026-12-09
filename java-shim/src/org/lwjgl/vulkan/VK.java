package org.lwjgl.vulkan;

public final class VK {
    private VK() {}
    public static void create() {
        if ("webgpu".equals(System.getProperty("mineweb.graphicsBackend"))) {
            return;
        }
        throw new UnsatisfiedLinkError("Vulkan disabled in browser WebGL2 runtime");
    }
}
