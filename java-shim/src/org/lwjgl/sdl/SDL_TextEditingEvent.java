package org.lwjgl.sdl;

public record SDL_TextEditingEvent(int type, int windowID, String textString, int start, int length) {}
