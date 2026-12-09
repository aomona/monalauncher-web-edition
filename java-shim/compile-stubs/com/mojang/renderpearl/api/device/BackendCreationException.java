package com.mojang.renderpearl.api.device;

import java.util.Collections;
import java.util.List;

public class BackendCreationException extends Exception {
    private final Reason reason;
    private final List<String> missingCapabilities;

    public BackendCreationException(String message, Reason reason, List<String> missingCapabilities) {
        super(message);
        this.reason = reason;
        this.missingCapabilities = missingCapabilities;
    }

    public BackendCreationException(String message, Reason reason) {
        this(message, reason, Collections.emptyList());
    }

    public Reason getReason() { return reason; }
    public List<String> getMissingCapabilities() { return missingCapabilities; }

    public enum Reason {
        PLATFORM_ERROR,
        VULKAN_LOADER_MISSING,
        VULKAN_INSTANCE_CREATION_FAILED,
        VULKAN_NO_DEVICE,
        VULKAN_KNOWN_PROBLEMATIC,
        VULKAN_DEVICE_VERSION_TOO_LOW,
        VULKAN_NO_GRAPHICS_QUEUE,
        VULKAN_MISSING_EXTENSION,
        VULKAN_MISSING_FEATURE,
        OPENGL_MISSING,
        OTHER
    }
}
