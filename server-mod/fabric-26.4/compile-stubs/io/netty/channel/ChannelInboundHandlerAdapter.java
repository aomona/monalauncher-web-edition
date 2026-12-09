package io.netty.channel;

public class ChannelInboundHandlerAdapter implements ChannelHandler {
    @Override public void handlerAdded(ChannelHandlerContext ctx) throws Exception {}
    @Override public void handlerRemoved(ChannelHandlerContext ctx) throws Exception {}
    public void channelActive(ChannelHandlerContext ctx) throws Exception {}
    public void channelInactive(ChannelHandlerContext ctx) throws Exception { ctx.fireChannelInactive(); }
    public void channelRead(ChannelHandlerContext ctx, Object msg) throws Exception { ctx.fireChannelRead(msg); }
    @Override public void exceptionCaught(ChannelHandlerContext ctx, Throwable cause) throws Exception {}
}
