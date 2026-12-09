package io.netty.channel;

public interface ChannelPipeline {
    ChannelPipeline addFirst(String name, ChannelHandler handler);
    ChannelPipeline addBefore(String baseName, String name, ChannelHandler handler);
    ChannelPipeline addAfter(String baseName, String name, ChannelHandler handler);
    ChannelHandler get(String name);
    ChannelHandler remove(String name);
    ChannelPipeline remove(ChannelHandler handler);
}
