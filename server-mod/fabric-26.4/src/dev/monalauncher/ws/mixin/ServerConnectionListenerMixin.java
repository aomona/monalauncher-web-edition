package dev.monalauncher.ws.mixin;

import dev.monalauncher.ws.WebSocketBridgeHandler;
import io.netty.channel.Channel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(targets = "net.minecraft.server.network.ServerConnectionListener$1", remap = false)
public class ServerConnectionListenerMixin {
    @Inject(method = "initChannel(Lio/netty/channel/Channel;)V", at = @At("TAIL"), remap = false)
    private void monalauncher$attachWebSocketBridge(Channel channel, CallbackInfo ci) {
        if (channel.pipeline().get("monalauncher_ws_bridge") != null) {
            return;
        }
        if (channel.pipeline().get("timeout") != null) {
            channel.pipeline().addAfter("timeout", "monalauncher_ws_bridge", new WebSocketBridgeHandler());
        } else {
            channel.pipeline().addFirst("monalauncher_ws_bridge", new WebSocketBridgeHandler());
        }
    }
}
