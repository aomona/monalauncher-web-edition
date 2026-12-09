package org.lwjgl.sdl;

public record SDL_MouseWheelEvent(int type, int windowID, float x, float y, float mouse_x, float mouse_y) {}
