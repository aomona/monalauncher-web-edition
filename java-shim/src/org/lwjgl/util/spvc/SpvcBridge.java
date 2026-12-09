package org.lwjgl.util.spvc;

public final class SpvcBridge {
    private SpvcBridge() {}

    public static native long contextCreate();
    public static native void contextDestroy(long ctx);
    public static native long parseAndCreateCompiler(long ctx, byte[] slab, int offset, int byteLength);
    public static native int getLastErrorCode(long ctx);
    public static native int getResourceCount(long compiler, int resType);
    public static native int getResourceId(long compiler, int resType, int index);
    public static native int getResourceBaseTypeId(long compiler, int resType, int index);
    public static native int getResourceTypeId(long compiler, int resType, int index);
    public static native String getResourceName(long compiler, int resType, int index);
    public static native int getDecoration(long compiler, int id, int decoration);
    public static native int getBinaryOffsetForDecoration(long compiler, int id, int decoration);
    public static native int getTypeBaseType(long compiler, int typeId);
    public static native int getTypeVectorSize(long compiler, int typeId);
    public static native int getTypeNumArrayDims(long compiler, int typeId);
    public static native int getTypeArrayDim(long compiler, int typeId, int dimIdx);
    public static native int getTypeImageDim(long compiler, int typeId);
    public static native int getDeclaredStructSize(long compiler, int baseTypeId);
    public static native String getName(long compiler, int id);
    public static native void setName(long compiler, int id, String name);
    public static native void optionsSetBool(long compiler, int option, boolean value);
    public static native void optionsSetUint(long compiler, int option, int value);
    public static native void setEntryPoint(long compiler, String entryPoint, int executionModel);
    public static native String compileToGlsl(long compiler);
}
