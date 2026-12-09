package org.lwjgl.opengl;

import org.lwjgl.system.FunctionProvider;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.SharedLibrary;
import java.nio.ByteBuffer;

public final class GL {
    private static final ThreadLocal<GLCapabilities> CAPABILITIES = new ThreadLocal<>();

    private static final class WebGLProvider implements SharedLibrary {
        @Override public String getName() { return "webgl2"; }
        @Override public String getPath() { return "webgl2"; }
        @Override public long address() { return 1L; }
        @Override public void free() {}
        @Override public long getFunctionAddress(ByteBuffer name) {
            return getFunctionAddress(MemoryUtil.memASCII(name).replace("\0", ""));
        }
        @Override public long getFunctionAddress(CharSequence name) {
            return "glGetError".contentEquals(name) ? 1L : 2L;
        }
    }

    private static final SharedLibrary FUNCTIONS = new WebGLProvider();
    private static volatile FunctionProvider functionProvider = FUNCTIONS;

    private GL() {}
    public static void create(FunctionProvider provider) {
        functionProvider = provider != null ? provider : FUNCTIONS;
    }
    public static void destroy() {
        functionProvider = FUNCTIONS;
    }
    public static FunctionProvider getFunctionProvider() { return functionProvider; }
    public static GLCapabilities createCapabilities() {
        GLCapabilities capabilities = new GLCapabilities();
        CAPABILITIES.set(capabilities);
        return capabilities;
    }
    public static GLCapabilities getCapabilities() {
        GLCapabilities capabilities = CAPABILITIES.get();
        if (capabilities == null) throw new IllegalStateException("No current OpenGL capabilities");
        return capabilities;
    }
}
