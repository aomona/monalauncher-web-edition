package com.sun.jna;

import java.io.File;
import java.io.IOException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/**
 * Clean-room browser override for JNA's {@code com.sun.jna.Native}.
 *
 * Minecraft 26.4's {@code NativeLibrariesBootstrap.loadJNA()} eagerly invokes
 * {@code Native.getLastError()} during startup, which normally triggers JNA's
 * static initializer to unpack {@code jnidispatch} from the classpath and fail
 * with {@code UnsatisfiedLinkError} under CheerpJ.
 *
 * Returning {@code 0} from {@code getLastError()} allows startup to proceed,
 * while explicit native library loading entry points still throw
 * {@code UnsatisfiedLinkError} so optional callers (such as {@code NarratorLinux})
 * fall back cleanly.
 */
public final class Native implements Version {
    public static final Charset DEFAULT_CHARSET = StandardCharsets.UTF_8;
    public static final String DEFAULT_ENCODING = DEFAULT_CHARSET.name();
    public static final boolean DEBUG_LOAD = false;
    public static final boolean DEBUG_JNA_LOAD = false;
    static String jnidispatchPath = null;

    public static final int POINTER_SIZE = 8;
    public static final int LONG_SIZE = 8;
    public static final int WCHAR_SIZE = 4;
    public static final int SIZE_T_SIZE = 8;
    public static final int BOOL_SIZE = 4;
    public static final int LONG_DOUBLE_SIZE = 16;

    static final int MAX_ALIGNMENT = 8;
    static final int MAX_PADDING = 8;
    static final String JNA_TMPLIB_PREFIX = "jna";
    static final int CB_HAS_INITIALIZER = 1;
    static final int CB_OPTION_DIRECT = 2;
    static final int CB_OPTION_IN_DLL = 4;

    private static final ThreadLocal<Integer> LAST_ERROR = ThreadLocal.withInitial(() -> 0);

    private Native() {}

    public static int getLastError() {
        Integer err = LAST_ERROR.get();
        return err != null ? err : 0;
    }

    public static void setLastError(int code) {
        LAST_ERROR.set(code);
    }

    public static synchronized void setProtected(boolean enable) {}

    public static synchronized boolean isProtected() {
        return false;
    }

    public static String getDefaultStringEncoding() {
        return DEFAULT_ENCODING;
    }

    public static String getWebStartLibraryPath(String libName) {
        return null;
    }

    public static File extractFromResourcePath(String name) throws IOException {
        return extractFromResourcePath(name, null);
    }

    public static File extractFromResourcePath(String name, ClassLoader loader) throws IOException {
        throw new IOException("JNA native libraries are unavailable in browser runtime: " + name);
    }

    static boolean isUnpacked(File file) {
        return false;
    }

    static boolean deleteLibrary(File file) {
        return false;
    }

    static long open(String name) {
        return open(name, 0);
    }

    static long open(String name, int flags) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + name);
    }

    public static <T extends Library> T load(Class<T> interfaceClass) {
        return load(null, interfaceClass, null);
    }

    public static <T extends Library> T load(Class<T> interfaceClass, Map<String, ?> options) {
        return load(null, interfaceClass, options);
    }

    public static <T extends Library> T load(String name, Class<T> interfaceClass) {
        return load(name, interfaceClass, null);
    }

    public static <T extends Library> T load(String name, Class<T> interfaceClass, Map<String, ?> options) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + name);
    }

    public static <T> T loadLibrary(Class<T> interfaceClass) {
        return loadLibrary(null, interfaceClass, null);
    }

    public static <T> T loadLibrary(Class<T> interfaceClass, Map<String, ?> options) {
        return loadLibrary(null, interfaceClass, options);
    }

    public static <T> T loadLibrary(String name, Class<T> interfaceClass) {
        return loadLibrary(name, interfaceClass, null);
    }

    public static <T> T loadLibrary(String name, Class<T> interfaceClass, Map<String, ?> options) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + name);
    }

    public static void register(String libName) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + libName);
    }

    public static void register(NativeLibrary lib) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime");
    }

    public static void register(Class<?> cls, String libName) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime: " + libName);
    }

    public static void register(Class<?> cls, NativeLibrary lib) {
        throw new UnsatisfiedLinkError("JNA native libraries are unavailable in browser runtime");
    }

    public static void unregister() {}

    public static void unregister(Class<?> cls) {}

    public static boolean registered(Class<?> cls) {
        return false;
    }
}
