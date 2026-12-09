package org.lwjgl.openal;

import java.util.Arrays;
import java.util.List;

public final class ALUtil {
    private ALUtil() {}

    public static List<String> getStringList(long device, int param) {
        String names = ALC10.alcGetString(device, param);
        if (names == null) return null;
        return Arrays.stream(names.split("\0")).filter(name -> !name.isEmpty()).toList();
    }
}
