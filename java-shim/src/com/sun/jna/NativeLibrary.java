package com.sun.jna;

import java.io.Closeable;
import java.io.File;
import java.util.Collections;
import java.util.Map;

/**
 * Clean-room browser override for JNA's {@code com.sun.jna.NativeLibrary}.
 *
 * The upstream Linux implementation invokes {@code Runtime.getRuntime().exec("/sbin/ldconfig -p")}
 * while probing shared libraries (such as {@code flite} from {@code NarratorLinux}), which causes
 * CheerpJ 5.0 to spawn {@code /lt/25//lib/jspawnhelper} and abruptly exit the JVM with code 0.
 * Failing fast with {@code UnsatisfiedLinkError} lets optional callers fall back cleanly.
 */
public class NativeLibrary implements Closeable {
    private final String name;

    private NativeLibrary(String name) {
        this.name = name;
    }

    private static UnsatisfiedLinkError unavailable(String libraryName) {
        return new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + libraryName);
    }

    public static final NativeLibrary getInstance(String libraryName) {
        throw unavailable(libraryName);
    }

    public static final NativeLibrary getInstance(String libraryName, ClassLoader classLoader) {
        throw unavailable(libraryName);
    }

    public static final NativeLibrary getInstance(String libraryName, Map<String, ?> options) {
        throw unavailable(libraryName);
    }

    public static final synchronized NativeLibrary getProcess() {
        throw unavailable("<process>");
    }

    public static final synchronized NativeLibrary getProcess(Map<String, ?> options) {
        throw unavailable("<process>");
    }

    public static final void addSearchPath(String libraryName, String path) {}

    public Map<String, ?> getOptions() {
        return Collections.emptyMap();
    }

    public String getName() {
        return name;
    }

    public File getFile() {
        return null;
    }

    @Override
    public void close() {}

    public void dispose() {}

    static void disposeAll() {}
}
