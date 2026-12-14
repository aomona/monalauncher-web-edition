package org.lwjgl.sdl;

public record SDL_GamepadDeviceEvent(int type, long timestamp, int which) {}
