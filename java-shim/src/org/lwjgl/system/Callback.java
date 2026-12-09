package org.lwjgl.system;

import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.Map;

public abstract class Callback implements CallbackI, NativeResource {
    private static final Map<Long, CallbackI> CALLBACKS = new HashMap<>();
    private static final Map<CallbackI, Long> ADDRESSES = new IdentityHashMap<>();
    private static long nextAddress = 1L << 48;
    private final long address = register(this);

    public static synchronized long register(CallbackI callback) {
        Long known = ADDRESSES.get(callback);
        if (known != null) return known;
        long addr = nextAddress++;
        CALLBACKS.put(addr, callback);
        ADDRESSES.put(callback, addr);
        return addr;
    }

    @SuppressWarnings("unchecked")
    public static synchronized <T extends CallbackI> T get(long address) {
        return (T) CALLBACKS.get(address);
    }

    public static synchronized void free(long address) {
        CallbackI callback = CALLBACKS.remove(address);
        if (callback != null) ADDRESSES.remove(callback);
    }

    @Override public final long address() { return address; }
    @Override public void free() { free(address); }
}
