package org.lwjgl.sdl;

public record SDL_TextInputEvent(int type, int windowID, String textString) {}
