package dev.mineweb.compat.mixin;

import net.minecraft.util.monomorphizer.MonomorphizableDelegate;
import net.minecraft.util.monomorphizer.MonomorphicDelegateTemplate;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

import java.lang.invoke.MethodHandles;

/**
 * Disables 26.4 runtime monomorphization (hidden class bytecode specialization) under CheerpJ.
 *
 * MonomorphicDelegateTemplate.validateTargetClass() calls Class.isRecord(), which returns false
 * under CheerpJ 5.0, and hidden-class generation provides no benefit without HotSpot C2.
 * Returning null from validateAndCreateTemplate() keeps ConcurrentHashMap.computeIfAbsent() happy
 * with delegateTemplate = null, and returning this from makeMonomorphic() delegates directly
 * through the existing reference delegate (same path as SharedConstants.DEBUG_DISABLE_RUNTIME_MONOMORPHIZATION).
 */
@Mixin(value = MonomorphizableDelegate.class, remap = false)
public abstract class MonomorphizableDelegateMixin {
    @Inject(
        method = "validateAndCreateTemplate(Ljava/lang/Class;)Lnet/minecraft/util/monomorphizer/MonomorphicDelegateTemplate;",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private static void mineweb$skipValidateTemplate(
        Class<?> delegateClass,
        CallbackInfoReturnable<MonomorphicDelegateTemplate<?>> cir
    ) {
        cir.setReturnValue(null);
    }

    @Inject(
        method = "makeMonomorphic(Ljava/lang/invoke/MethodHandles$Lookup;)Ljava/lang/Object;",
        at = @At("HEAD"),
        cancellable = true,
        remap = false
    )
    private void mineweb$skipMakeMonomorphic(
        MethodHandles.Lookup lookup,
        CallbackInfoReturnable<Object> cir
    ) {
        cir.setReturnValue(this);
    }
}
