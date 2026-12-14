package org.lwjgl.sdl;

public record SDL_GamepadButtonEvent(int type, long timestamp, int which, byte button, boolean down) {}
