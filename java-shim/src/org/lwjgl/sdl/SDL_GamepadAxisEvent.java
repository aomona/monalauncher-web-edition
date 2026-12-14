package org.lwjgl.sdl;

public record SDL_GamepadAxisEvent(int type, long timestamp, int which, byte axis, short value) {}
