package org.lwjgl.sdl;

public record SDL_MouseMotionEvent(int type, int windowID, float x, float y, float xrel, float yrel) {}
