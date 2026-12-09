package io.netty.channel;

public class ChannelDuplexHandler extends ChannelInboundHandlerAdapter {
    public void write(ChannelHandlerContext ctx, Object msg, ChannelPromise promise) throws Exception {
        ctx.write(msg, promise);
    }
}
