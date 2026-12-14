package org.lwjgl.sdl;

import org.lwjgl.system.MemoryArena;
import org.lwjgl.system.Struct;

public final class SDL_Event extends Struct<SDL_Event> {
    public static final int SIZEOF = 128;
    private EventData current = new EventData(new int[13], new float[6], null);

    private record EventData(int[] values, float[] coords, String text) {}

    private SDL_Event(long address) { super(address); }
    public static SDL_Event malloc() { return new SDL_Event(MemoryArena.alloc(SIZEOF)); }
    @Override public int sizeof() { return SIZEOF; }

    // Each poll gives the event its own arrays. Union accessors copy fields into immutable values.
    void snapshot(int[] values, float[] coords, String text) {
        current = new EventData(values, coords, text);
    }

    public int type() { return current.values()[0]; }
    public int windowID() { return current.values()[1]; }
    public SDL_KeyboardEvent key() {
        int[] values = current.values();
        return new SDL_KeyboardEvent(values[0], values[1], values[2], values[3], (short) values[4], values[5] != 0);
    }
    public SDL_MouseMotionEvent motion() {
        float[] coords = current.coords();
        return new SDL_MouseMotionEvent(type(), windowID(), coords[0], coords[1], coords[2], coords[3]);
    }
    public SDL_MouseButtonEvent button() {
        int[] values = current.values();
        float[] coords = current.coords();
        return new SDL_MouseButtonEvent(values[0], values[1], (byte) values[6], (byte) values[7], coords[0], coords[1]);
    }
    public SDL_MouseWheelEvent wheel() {
        float[] coords = current.coords();
        return new SDL_MouseWheelEvent(type(), windowID(), coords[4], coords[5], coords[0], coords[1]);
    }
    public SDL_WindowEvent window() {
        int[] values = current.values();
        return new SDL_WindowEvent(values[0], values[1], values[8], values[9]);
    }
    public SDL_DisplayEvent display() {
        int[] values = current.values();
        return new SDL_DisplayEvent(values[0], values[12], values[8], values[9]);
    }
    public SDL_TextInputEvent text() { return new SDL_TextInputEvent(type(), windowID(), current.text()); }
    public SDL_TextEditingEvent edit() {
        int[] values = current.values();
        return new SDL_TextEditingEvent(values[0], values[1], current.text(), values[10], values[11]);
    }
    public SDL_DropEvent drop() {
        float[] coords = current.coords();
        return new SDL_DropEvent(type(), windowID(), current.text(), coords[0], coords[1]);
    }
    public SDL_GamepadDeviceEvent gdevice() {
        return new SDL_GamepadDeviceEvent(type(), 0L, 0);
    }
    public SDL_GamepadButtonEvent gbutton() {
        return new SDL_GamepadButtonEvent(type(), 0L, 0, (byte) 0, false);
    }
    public SDL_GamepadAxisEvent gaxis() {
        return new SDL_GamepadAxisEvent(type(), 0L, 0, (byte) 0, (short) 0);
    }
}
