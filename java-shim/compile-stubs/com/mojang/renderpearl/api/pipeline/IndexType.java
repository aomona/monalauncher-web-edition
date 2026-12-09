package com.mojang.renderpearl.api.pipeline;

public enum IndexType {
    SHORT, INT;

    public static IndexType least(int maxVertex) {
        return maxVertex <= 65535 ? SHORT : INT;
    }
}
