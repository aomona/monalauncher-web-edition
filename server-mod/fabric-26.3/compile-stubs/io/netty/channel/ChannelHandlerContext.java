package io.netty.channel;

import io.netty.buffer.ByteBufAllocator;

public interface ChannelHandlerContext {
    Channel channel();
    ByteBufAllocator alloc();
    ChannelPipeline pipeline();
    ChannelHandlerContext fireChannelRead(Object msg);
    ChannelHandlerContext fireChannelInactive();
    ChannelFuture write(Object msg, ChannelPromise promise);
    ChannelFuture writeAndFlush(Object msg);
    ChannelFuture close();
}
