package org.lwjgl.sdl;

import org.lwjgl.system.SharedLibrary;

public final class SDL {
    private SDL() {}

    private static final SharedLibrary LIBRARY = SharedLibrary.browser("SDL3");
    public static SharedLibrary getLibrary() { return LIBRARY; }
}
