package dev.monalauncher.ws;

import io.netty.buffer.ByteBuf;
import io.netty.channel.ChannelDuplexHandler;
import io.netty.channel.ChannelHandlerContext;
import io.netty.channel.ChannelPromise;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Netty pipeline handler that transparently upgrades RFC 6455 WebSocket connections
 * into raw Minecraft TCP byte streams on the server's standard listening port, while
 * detaching immediately for regular desktop Minecraft TCP clients.
 */
public final class WebSocketBridgeHandler extends ChannelDuplexHandler {
    private static final String WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final byte[] GET_PREFIX = {'G', 'E', 'T', ' '};
    private static final int MAX_HTTP_HEADER_BYTES = 16 * 1024;
    private static final int MAX_WS_FRAME_BYTES = 4 * 1024 * 1024;

    private enum State {
        DETECTING,
        PASSTHROUGH,
        HTTP_HANDSHAKE,
        WEBSOCKET_OPEN,
        CLOSED
    }

    private State state = State.DETECTING;
    private final byte[] prefix = new byte[4];
    private int prefixLen = 0;
    private ByteBuf rxBuf;
    private boolean inFragmentedBinary = false;
    private boolean closeSent = false;

    private static String getConfiguredPath() {
        return System.getProperty("monalauncher.ws.path", "").trim();
    }

    private static String getAllowedOriginsRaw() {
        return System.getProperty("monalauncher.ws.allowedOrigins", "").trim();
    }

    private void releaseRxBuf() {
        if (rxBuf != null) {
            if (rxBuf.refCnt() > 0) {
                rxBuf.release();
            }
            rxBuf = null;
        }
    }

    @Override
    public void channelInactive(ChannelHandlerContext ctx) throws Exception {
        state = State.CLOSED;
        releaseRxBuf();
        super.channelInactive(ctx);
    }

    @Override
    public void handlerRemoved(ChannelHandlerContext ctx) throws Exception {
        releaseRxBuf();
        super.handlerRemoved(ctx);
    }

    @Override
    public void channelRead(ChannelHandlerContext ctx, Object msg) throws Exception {
        if (state == State.PASSTHROUGH) {
            ctx.fireChannelRead(msg);
            return;
        }

        if (!(msg instanceof ByteBuf in)) {
            ctx.fireChannelRead(msg);
            return;
        }

        if (state == State.CLOSED) {
            in.release();
            return;
        }

        try {
            if (state == State.DETECTING) {
                while (prefixLen < 4 && in.isReadable()) {
                    byte b = in.getByte(in.readerIndex());
                    if (b != GET_PREFIX[prefixLen]) {
                        state = State.PASSTHROUGH;
                        ByteBuf passthrough = ctx.alloc().buffer(prefixLen + in.readableBytes());
                        for (int i = 0; i < prefixLen; i++) {
                            passthrough.writeByte(prefix[i]);
                        }
                        passthrough.writeBytes(in);
                        ctx.pipeline().remove(this);
                        ctx.fireChannelRead(passthrough);
                        return;
                    }
                    prefix[prefixLen++] = in.readByte();
                }

                if (prefixLen < 4) {
                    return;
                }

                state = State.HTTP_HANDSHAKE;
                rxBuf = ctx.alloc().buffer(Math.max(1024, 4 + in.readableBytes()));
                for (int i = 0; i < 4; i++) {
                    rxBuf.writeByte(prefix[i]);
                }
                if (in.isReadable()) {
                    rxBuf.writeBytes(in);
                }
                processHttpHandshake(ctx);
                return;
            }

            if (rxBuf == null) {
                rxBuf = ctx.alloc().buffer(Math.max(1024, in.readableBytes()));
            }
            if (in.isReadable()) {
                rxBuf.writeBytes(in);
            }

            if (state == State.HTTP_HANDSHAKE) {
                processHttpHandshake(ctx);
            } else if (state == State.WEBSOCKET_OPEN) {
                processWebSocketFrames(ctx);
            }
        } finally {
            if (in.refCnt() > 0) {
                in.release();
            }
        }
    }

    private void processHttpHandshake(ChannelHandlerContext ctx) throws Exception {
        if (rxBuf == null) return;

        int headerEnd = findHeaderEnd(rxBuf);
        if (headerEnd < 0) {
            if (rxBuf.readableBytes() > MAX_HTTP_HEADER_BYTES) {
                sendHttpText(ctx, 431, "Request Header Fields Too Large", "HTTP headers too large\n");
            }
            return;
        }

        if (headerEnd > MAX_HTTP_HEADER_BYTES) {
            sendHttpText(ctx, 431, "Request Header Fields Too Large", "HTTP headers too large\n");
            return;
        }

        byte[] headerBytes = new byte[headerEnd];
        rxBuf.readBytes(headerBytes);
        rxBuf.readInt(); // Consume \r\n\r\n delimiter
        rxBuf.discardReadBytes();
        completeHttpUpgrade(ctx, headerBytes);
    }

    private int findHeaderEnd(ByteBuf buf) {
        int start = buf.readerIndex();
        int limit = start + buf.readableBytes() - 3;
        for (int i = start; i < limit; i++) {
            if (buf.getByte(i) == '\r'
                && buf.getByte(i + 1) == '\n'
                && buf.getByte(i + 2) == '\r'
                && buf.getByte(i + 3) == '\n') {
                return i - start;
            }
        }
        return -1;
    }

    private void sendHttpText(ChannelHandlerContext ctx, int code, String reason, String bodyText) {
        state = State.CLOSED;
        releaseRxBuf();
        byte[] body = bodyText.getBytes(StandardCharsets.UTF_8);
        String rawHeaders = "HTTP/1.1 " + code + " " + reason + "\r\n"
            + "Content-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: " + body.length + "\r\n"
            + "Connection: close\r\n\r\n";
        byte[] head = rawHeaders.getBytes(StandardCharsets.US_ASCII);
        ByteBuf out = ctx.alloc().buffer(head.length + body.length);
        out.writeBytes(head);
        out.writeBytes(body);
        ctx.writeAndFlush(out);
        ctx.close();
    }

    private static boolean isOriginAllowed(String origin, String allowedRaw) {
        if (allowedRaw.isEmpty()) {
            return true;
        }
        String normalizedOrigin = origin == null ? "" : origin.trim();
        for (String entry : allowedRaw.split(",")) {
            String candidate = entry.trim();
            if (candidate.isEmpty()) continue;
            if ("*".equals(candidate) || candidate.equalsIgnoreCase(normalizedOrigin)) {
                return true;
            }
        }
        return false;
    }

    private static boolean headerContainsToken(String value, String token) {
        if (value == null) return false;
        String needle = token.toLowerCase(Locale.ROOT);
        for (String part : value.split(",")) {
            if (part.trim().toLowerCase(Locale.ROOT).equals(needle)) {
                return true;
            }
        }
        return false;
    }

    private void completeHttpUpgrade(ChannelHandlerContext ctx, byte[] headerBytes) throws Exception {
        String raw = new String(headerBytes, StandardCharsets.ISO_8859_1);
        String[] lines = raw.split("\r\n");
        if (lines.length == 0) {
            sendHttpText(ctx, 400, "Bad Request", "Empty HTTP request\n");
            return;
        }

        String[] requestLine = lines[0].split(" ", 3);
        if (requestLine.length < 3 || !"GET".equals(requestLine[0])) {
            sendHttpText(ctx, 400, "Bad Request", "Malformed HTTP request line\n");
            return;
        }

        String rawTarget = requestLine[1];
        int qIdx = rawTarget.indexOf('?');
        String requestPath = qIdx >= 0 ? rawTarget.substring(0, qIdx) : rawTarget;

        Map<String, String> headers = new HashMap<>();
        for (int i = 1; i < lines.length; i++) {
            String line = lines[i];
            int colon = line.indexOf(':');
            if (colon <= 0) continue;
            String k = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
            String v = line.substring(colon + 1).trim();
            headers.merge(k, v, (prev, next) -> prev + ", " + next);
        }

        String upgrade = headers.get("upgrade");
        String connection = headers.get("connection");
        String wsKey = headers.get("sec-websocket-key");
        String wsVersion = headers.get("sec-websocket-version");

        if (upgrade == null || !headerContainsToken(upgrade, "websocket")) {
            sendHttpText(ctx, 200, "OK", "MonaLauncher WebSocket Bridge Ready\n");
            return;
        }

        String configuredPath = getConfiguredPath();
        if (!configuredPath.isEmpty() && !configuredPath.equals(requestPath)) {
            sendHttpText(ctx, 404, "Not Found", "Unknown WebSocket path\n");
            return;
        }

        if (!headerContainsToken(connection, "upgrade") || wsKey == null || wsKey.isEmpty()) {
            sendHttpText(ctx, 400, "Bad Request", "Invalid WebSocket upgrade headers\n");
            return;
        }

        if (wsVersion != null && !"13".equals(wsVersion.trim())) {
            sendHttpText(ctx, 426, "Upgrade Required", "Unsupported WebSocket version (expected 13)\n");
            return;
        }

        String allowedOrigins = getAllowedOriginsRaw();
        if (!isOriginAllowed(headers.get("origin"), allowedOrigins)) {
            sendHttpText(ctx, 403, "Forbidden", "Forbidden Origin\n");
            return;
        }

        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        byte[] digest = sha1.digest((wsKey.trim() + WS_MAGIC_GUID).getBytes(StandardCharsets.US_ASCII));
        String accept = Base64.getEncoder().encodeToString(digest);

        String responseHead = "HTTP/1.1 101 Switching Protocols\r\n"
            + "Upgrade: websocket\r\n"
            + "Connection: Upgrade\r\n"
            + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
        byte[] headBytes = responseHead.getBytes(StandardCharsets.US_ASCII);
        ByteBuf out = ctx.alloc().buffer(headBytes.length);
        out.writeBytes(headBytes);
        ctx.writeAndFlush(out);

        state = State.WEBSOCKET_OPEN;
        processWebSocketFrames(ctx);
    }

    private void processWebSocketFrames(ChannelHandlerContext ctx) {
        while (state == State.WEBSOCKET_OPEN && rxBuf != null && rxBuf.readableBytes() >= 2) {
            rxBuf.markReaderIndex();
            int b0 = rxBuf.readUnsignedByte();
            int b1 = rxBuf.readUnsignedByte();

            boolean fin = (b0 & 0x80) != 0;
            int rsv = b0 & 0x70;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;

            if (rsv != 0 || !masked) {
                rxBuf.resetReaderIndex();
                sendCloseAndClose(ctx, 1002);
                return;
            }

            long rawLen = b1 & 0x7F;
            if (rawLen == 126) {
                if (rxBuf.readableBytes() < 2) {
                    rxBuf.resetReaderIndex();
                    return;
                }
                rawLen = rxBuf.readUnsignedShort();
            } else if (rawLen == 127) {
                if (rxBuf.readableBytes() < 8) {
                    rxBuf.resetReaderIndex();
                    return;
                }
                rawLen = rxBuf.readLong();
                if (rawLen < 0 || rawLen > MAX_WS_FRAME_BYTES) {
                    rxBuf.resetReaderIndex();
                    sendCloseAndClose(ctx, 1009);
                    return;
                }
            }

            if (rawLen > MAX_WS_FRAME_BYTES) {
                rxBuf.resetReaderIndex();
                sendCloseAndClose(ctx, 1009);
                return;
            }

            int payloadLen = (int) rawLen;
            if (rxBuf.readableBytes() < 4 + payloadLen) {
                rxBuf.resetReaderIndex();
                return;
            }

            byte[] mask = new byte[4];
            rxBuf.readBytes(mask);

            if (opcode >= 0x8) {
                if (!fin || payloadLen > 125) {
                    sendCloseAndClose(ctx, 1002);
                    return;
                }
                ByteBuf ctrlPayload = ctx.alloc().buffer(payloadLen);
                for (int i = 0; i < payloadLen; i++) {
                    ctrlPayload.writeByte((rxBuf.readByte() & 0xFF) ^ (mask[i & 3] & 0xFF));
                }

                if (opcode == 0x8) {
                    ctrlPayload.release();
                    sendCloseAndClose(ctx, 1000);
                    return;
                }
                if (opcode == 0x9) {
                    ByteBuf pong = buildServerFrame(ctx, 0x0A, ctrlPayload);
                    ctrlPayload.release();
                    ctx.writeAndFlush(pong);
                } else if (opcode == 0xA) {
                    ctrlPayload.release();
                } else {
                    ctrlPayload.release();
                    sendCloseAndClose(ctx, 1002);
                    return;
                }
                continue;
            }

            if (opcode == 0x2) {
                if (inFragmentedBinary) {
                    sendCloseAndClose(ctx, 1002);
                    return;
                }
                inFragmentedBinary = !fin;
            } else if (opcode == 0x0) {
                if (!inFragmentedBinary) {
                    sendCloseAndClose(ctx, 1002);
                    return;
                }
                inFragmentedBinary = !fin;
            } else {
                sendCloseAndClose(ctx, opcode == 0x1 ? 1003 : 1002);
                return;
            }

            if (payloadLen == 0) {
                continue;
            }

            ByteBuf out = ctx.alloc().buffer(payloadLen);
            for (int i = 0; i < payloadLen; i++) {
                out.writeByte((rxBuf.readByte() & 0xFF) ^ (mask[i & 3] & 0xFF));
            }
            ctx.fireChannelRead(out);
        }

        if (rxBuf != null && (!rxBuf.isReadable() || rxBuf.readerIndex() >= 65536)) {
            rxBuf.discardReadBytes();
        }
    }

    private ByteBuf buildServerFrame(ChannelHandlerContext ctx, int opcode, ByteBuf payload) {
        int len = payload.readableBytes();
        int headerSize = len < 126 ? 2 : (len <= 0xFFFF ? 4 : 10);
        ByteBuf frame = ctx.alloc().buffer(headerSize + len);
        frame.writeByte(0x80 | (opcode & 0x0F));
        if (len < 126) {
            frame.writeByte(len);
        } else if (len <= 0xFFFF) {
            frame.writeByte(126);
            frame.writeShort(len);
        } else {
            frame.writeByte(127);
            frame.writeLong(len);
        }
        if (len > 0) {
            frame.writeBytes(payload);
        }
        return frame;
    }

    private void sendCloseAndClose(ChannelHandlerContext ctx, int closeCode) {
        if (!closeSent) {
            closeSent = true;
            ByteBuf closeFrame = ctx.alloc().buffer(4);
            closeFrame.writeByte(0x88);
            closeFrame.writeByte(2);
            closeFrame.writeShort(closeCode);
            ctx.writeAndFlush(closeFrame);
        }
        state = State.CLOSED;
        releaseRxBuf();
        ctx.close();
    }

    @Override
    public void write(ChannelHandlerContext ctx, Object msg, ChannelPromise promise) throws Exception {
        if (state == State.WEBSOCKET_OPEN && msg instanceof ByteBuf src) {
            ByteBuf frame = buildServerFrame(ctx, 0x02, src);
            src.release();
            ctx.write(frame, promise);
            return;
        }
        ctx.write(msg, promise);
    }
}
