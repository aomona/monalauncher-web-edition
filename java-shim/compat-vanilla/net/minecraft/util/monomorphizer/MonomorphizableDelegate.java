package net.minecraft.util.monomorphizer;

import java.lang.invoke.MethodHandles;

/**
 * Clean-room Vanilla browser override for Minecraft 26.4's {@code MonomorphizableDelegate}.
 * Bypasses {@code MonomorphicDelegateTemplate} (which requires {@code Class.isRecord()} and
 * {@code MethodHandles.Lookup.defineHiddenClass()}) and delegates directly via {@code asInterface()}.
 */
public abstract class MonomorphizableDelegate<Interface, Target extends Interface> {
    protected final Target target;

    protected MonomorphizableDelegate(Target target) {
        this.target = target;
    }

    @SuppressWarnings("unchecked")
    public Interface asInterface() {
        return (Interface) this;
    }

    public Interface makeMonomorphic(MethodHandles.Lookup lookup) {
        return asInterface();
    }
}
