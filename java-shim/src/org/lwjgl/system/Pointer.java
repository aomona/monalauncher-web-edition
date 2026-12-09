package org.lwjgl.system;

public interface Pointer {
    int POINTER_SIZE = Long.BYTES;
    int POINTER_SHIFT = 3;
    boolean BITS32 = false;
    boolean BITS64 = true;
    long address();

    abstract class Default implements Pointer {
        protected long address;

        protected Default(long address) {
            this.address = address;
        }

        @Override
        public long address() {
            return address;
        }
    }
}
