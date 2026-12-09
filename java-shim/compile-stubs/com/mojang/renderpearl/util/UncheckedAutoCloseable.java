package com.mojang.renderpearl.util;

public interface UncheckedAutoCloseable extends AutoCloseable {
    @Override
    void close();

    static void safeClose(UncheckedAutoCloseable c) {
        if (c != null) c.close();
    }
}
