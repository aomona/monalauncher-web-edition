package org.lwjgl.openal;

import org.lwjgl.system.CallbackI;

@FunctionalInterface
public interface SOFTSystemEventProcI extends CallbackI {
    void invoke(int eventType, int deviceType, long device, int length, long message, long userParam);
}
