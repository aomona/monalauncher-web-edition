package dev.mineweb.compat.mixin;

import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.Slice;

/**
 * Skips initializing MinecraftServicesSignalingService in Minecraft.<init> under Fabric.
 *
 * In 26.4, authlib's MinecraftServicesSignalingService builds a java.net.http.HttpClient
 * whose SSLContext.getDefaultSSLParameters() creates a dummy Socket/NioSocketImpl,
 * requiring sun.nio.ch.UnixDispatcher native support and raw TLS WebSockets unavailable
 * in the browser runtime. Returning true for the post-showWindow offlineDeveloperMode check
 * leaves this.signalingClient = null (which Minecraft.destroy() already null-checks).
 */
@Mixin(value = Minecraft.class, remap = false)
public class MinecraftSignalingMixin {
    private static final int OPCODE_GETFIELD = 180;

    @Redirect(
        method = "<init>(Lnet/minecraft/client/main/GameConfig;)V",
        slice = @Slice(
            from = @At(
                value = "INVOKE",
                target = "Lnet/minecraft/client/Minecraft;showWindow()V",
                remap = false
            )
        ),
        at = @At(
            value = "FIELD",
            target = "Lnet/minecraft/client/Minecraft;offlineDeveloperMode:Z",
            opcode = OPCODE_GETFIELD,
            remap = false
        ),
        remap = false
    )
    private boolean mineweb$disableSignalingClient(Minecraft instance) {
        return true;
    }
}
