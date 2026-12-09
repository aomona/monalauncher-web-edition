package org.lwjgl.system;

public enum Platform {
    FREEBSD("FreeBSD"),
    LINUX("Linux"),
    MACOSX("macOS"),
    WINDOWS("Windows");

    private final String name;
    Platform(String name) { this.name = name; }
    public static Platform get() { return LINUX; }
    public static Architecture getArchitecture() { return Architecture.X64; }
    @Override public String toString() { return name; }

    public static final class Architecture {
        public static final Architecture X64 = new Architecture("X64", "x86_64", 0);
        public static final Architecture X86 = new Architecture("X86", "x86", 1);
        public static final Architecture ARM64 = new Architecture("ARM64", "arm64", 2);
        public static final Architecture ARM32 = new Architecture("ARM32", "arm32", 3);
        public static final Architecture PPC64LE = new Architecture("PPC64LE", "ppc64le", 4);
        public static final Architecture RISCV64 = new Architecture("RISCV64", "riscv64", 5);
        private static final Architecture[] VALUES = { X64, X86, ARM64, ARM32, PPC64LE, RISCV64 };

        private final String archName;
        private final String displayName;
        private final int ordinal;

        private Architecture(String archName, String displayName, int ordinal) {
            this.archName = archName;
            this.displayName = displayName;
            this.ordinal = ordinal;
        }

        public static Architecture[] values() { return VALUES.clone(); }
        public int ordinal() { return ordinal; }
        public String name() { return archName; }
        @Override public String toString() { return displayName; }
    }
}
