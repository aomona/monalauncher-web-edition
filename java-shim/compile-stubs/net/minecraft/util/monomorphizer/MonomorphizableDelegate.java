package net.minecraft.util.monomorphizer;

import java.lang.invoke.MethodHandles;

public abstract class MonomorphizableDelegate<Interface, Target extends Interface> {
    protected final Target target;
    protected MonomorphizableDelegate(Target target) { this.target = target; }
    public Interface asInterface() { return null; }
    public Interface makeMonomorphic(MethodHandles.Lookup lookup) { return null; }
}
