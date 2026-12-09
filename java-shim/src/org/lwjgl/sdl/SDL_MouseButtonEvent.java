package org.lwjgl.sdl;

public record SDL_MouseButtonEvent(int type, int windowID, byte button, byte clicks, float x, float y) {}
