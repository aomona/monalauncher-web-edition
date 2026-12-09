package org.lwjgl.sdl;

public record SDL_KeyboardEvent(int type, int windowID, int scancode, int key, short mod, boolean repeat) {}
