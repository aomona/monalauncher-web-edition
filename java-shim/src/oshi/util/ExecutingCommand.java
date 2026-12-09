package oshi.util;

import java.util.Collections;
import java.util.List;

/**
 * Clean-room browser override for OSHI's native command runner.
 * Returning empty results avoids invoking Runtime.exec() / POSIX pipe2(),
 * which is unimplemented in CheerpJ's browser syscall layer.
 */
public final class ExecutingCommand {
    private ExecutingCommand() {}

    public static List<String> runNative(String cmdToRun) {
        return Collections.emptyList();
    }

    public static List<String> runNative(String[] cmdToRunWithArgs) {
        return Collections.emptyList();
    }

    public static List<String> runNative(String[] cmdToRunWithArgs, String[] envp) {
        return Collections.emptyList();
    }

    public static String getFirstAnswer(String cmd2launch) {
        return "";
    }

    public static String getAnswerAt(String cmd2launch, int answerIdx) {
        return "";
    }

    public static List<String> runPrivilegedNative(String cmdToRun) {
        return Collections.emptyList();
    }

    public static String getFirstPrivilegedAnswer(String cmd2launch) {
        return "";
    }
}
