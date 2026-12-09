package com.mojang.text2speech;

public interface Narrator {
    void say(String msg, boolean interrupt, float volume);

    void clear();

    default boolean active() {
        return true;
    }

    void destroy();

    class InitializeException extends Exception {
        public InitializeException(String message) {
            super(message);
        }

        public InitializeException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}
