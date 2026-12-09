package io.netty.channel;

import java.net.SocketAddress;

public interface Channel {
    ChannelPipeline pipeline();
    SocketAddress remoteAddress();
}
