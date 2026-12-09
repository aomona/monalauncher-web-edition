package com.mojang.authlib.services.signaling;

import com.mojang.authlib.services.MinecraftServicesDiscoveryService;
import com.mojang.authlib.services.response.FriendUpdate;
import com.mojang.authlib.services.response.PresenceStatusDto;

import java.net.Proxy;
import java.util.function.Consumer;

/**
 * Clean-room browser no-op override for authlib's {@code MinecraftServicesSignalingService}.
 *
 * Minecraft 26.4 constructs this service at the end of {@code Minecraft.<init>} and
 * immediately builds a {@code java.net.http.HttpClient}, which triggers
 * {@code SSLContext.getDefaultSSLParameters() -> new Socket() -> NioSocketImpl -> UnixDispatcher.<clinit>()}
 * and fails under CheerpJ 5.0 with {@code UnsatisfiedLinkError: Java_sun_nio_ch_UnixDispatcher_init}.
 *
 * Real-time Mojang signaling WebSockets over raw Java TLS sockets are unavailable in the
 * browser sandbox anyway, so keeping this service as a clean no-op prevents both the crash
 * and background reconnect thread churn.
 */
public final class MinecraftServicesSignalingService implements AutoCloseable {
    public MinecraftServicesSignalingService(
        String accessToken,
        Proxy proxy,
        MinecraftServicesDiscoveryService discoveryService
    ) {}

    public synchronized void start() {}

    public void addPresenceListener(Consumer<PresenceStatusDto> listener) {}

    public void addFriendsListener(Consumer<FriendUpdate> listener) {}

    @Override
    public synchronized void close() {}
}
