package org.lwjgl.sdl;

public record SDL_DropEvent(int type, int windowID, String dataString, float x, float y) {}
