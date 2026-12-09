package org.lwjgl.sdl;

import java.nio.ByteBuffer;
import org.lwjgl.system.MemoryStack;
import org.lwjgl.system.MemoryUtil;
import org.lwjgl.system.Struct;

public final class SDL_MessageBoxData extends Struct<SDL_MessageBoxData> {
    public static final int SIZEOF = 56;
    private SDL_MessageBoxButtonData.Buffer buttons;
    private SDL_MessageBoxData(long address) { super(address); }
    public static SDL_MessageBoxData calloc(MemoryStack stack) {
        return new SDL_MessageBoxData(stack.ncalloc(8, 1, SIZEOF));
    }
    @Override public int sizeof() { return SIZEOF; }
    public SDL_MessageBoxData flags(int flags) { MemoryUtil.memPutInt(address(), flags); return this; }
    public int flags() { return MemoryUtil.memGetInt(address()); }
    public SDL_MessageBoxData message(ByteBuffer message) {
        MemoryUtil.memPutAddress(address() + 24, MemoryUtil.memAddress(message));
        return this;
    }
    public String message() { return MemoryUtil.memUTF8(MemoryUtil.memGetAddress(address() + 24)); }
    public SDL_MessageBoxData title(ByteBuffer title) {
        MemoryUtil.memPutAddress(address() + 16, MemoryUtil.memAddress(title));
        return this;
    }
    public String title() { return MemoryUtil.memUTF8(MemoryUtil.memGetAddress(address() + 16)); }
    public SDL_MessageBoxData buttons(SDL_MessageBoxButtonData.Buffer buttons) {
        this.buttons = buttons;
        MemoryUtil.memPutInt(address() + 32, buttons.remaining());
        MemoryUtil.memPutAddress(address() + 40, buttons.address());
        return this;
    }
    public SDL_MessageBoxButtonData.Buffer buttons() { return buttons; }
}
