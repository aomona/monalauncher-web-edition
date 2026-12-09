package org.lwjgl.system;

public interface SharedLibrary extends FunctionProvider, Pointer, NativeResource {
    String getName();
    String getPath();

    static SharedLibrary browser(String name) {
        return new SharedLibrary() {
            public String getName() { return name; }
            public String getPath() { return name; }
            public long address() { return 1L; }
            public long getFunctionAddress(java.nio.ByteBuffer name) { return 0; }
            public void free() {}
        };
    }
}
