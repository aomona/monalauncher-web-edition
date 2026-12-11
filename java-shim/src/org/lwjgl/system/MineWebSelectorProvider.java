package org.lwjgl.system;

import java.io.IOException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ProtocolFamily;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.net.SocketImpl;
import java.net.SocketOption;
import java.net.StandardSocketOptions;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.nio.channels.AlreadyConnectedException;
import java.nio.channels.ClosedChannelException;
import java.nio.channels.ClosedSelectorException;
import java.nio.channels.ConnectionPendingException;
import java.nio.channels.DatagramChannel;
import java.nio.channels.NoConnectionPendingException;
import java.nio.channels.NotYetConnectedException;
import java.nio.channels.Pipe;
import java.nio.channels.SelectableChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.channels.UnsupportedAddressTypeException;
import java.nio.channels.spi.AbstractSelectableChannel;
import java.nio.channels.spi.AbstractSelectionKey;
import java.nio.channels.spi.AbstractSelector;
import java.nio.channels.spi.SelectorProvider;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Standard JDK SelectorProvider backed by browser WebSockets via MineWebNetBridge.
 * Bypasses CheerpJ 5.0 Java 25's unimplemented sun.nio.ch.* natives cleanly so Netty
 * NioSocketChannel and Selector work identically in browsers.
 */
public final class MineWebSelectorProvider extends SelectorProvider {
    public MineWebSelectorProvider() {}

    @Override
    public DatagramChannel openDatagramChannel() throws IOException {
        throw new SocketException("UDP DatagramChannel is not supported in browser sandbox");
    }

    @Override
    public DatagramChannel openDatagramChannel(ProtocolFamily family) throws IOException {
        throw new SocketException("UDP DatagramChannel is not supported in browser sandbox");
    }

    @Override
    public Pipe openPipe() throws IOException {
        throw new UnsupportedOperationException("Pipe is not supported by MineWebSelectorProvider");
    }

    @Override
    public AbstractSelector openSelector() throws IOException {
        return new MineWebSelector(this);
    }

    @Override
    public ServerSocketChannel openServerSocketChannel() throws IOException {
        throw new UnsupportedOperationException("TCP ServerSocketChannel listen is not supported in browser");
    }

    @Override
    public ServerSocketChannel openServerSocketChannel(ProtocolFamily family) throws IOException {
        throw new UnsupportedOperationException("TCP ServerSocketChannel listen is not supported in browser");
    }

    @Override
    public SocketChannel openSocketChannel() throws IOException {
        return new MineWebSocketChannel(this);
    }

    @Override
    public SocketChannel openSocketChannel(ProtocolFamily family) throws IOException {
        Objects.requireNonNull(family, "family");
        return openSocketChannel();
    }

    static final class MineWebSelectionKey extends AbstractSelectionKey {
        private final MineWebSocketChannel channel;
        private final MineWebSelector selector;
        private volatile int interestOps;
        private volatile int readyOps;

        MineWebSelectionKey(MineWebSocketChannel channel, MineWebSelector selector, int ops, Object attachment) {
            this.channel = channel;
            this.selector = selector;
            this.interestOps = ops;
            attach(attachment);
        }

        MineWebSocketChannel mwChannel() {
            return channel;
        }

        void setReadyOpsDirect(int ops) {
            this.readyOps = ops;
        }

        @Override
        public SelectableChannel channel() {
            return channel;
        }

        @Override
        public Selector selector() {
            return selector;
        }

        @Override
        public int interestOps() {
            if (!isValid()) {
                throw new java.nio.channels.CancelledKeyException();
            }
            return interestOps;
        }

        @Override
        public SelectionKey interestOps(int ops) {
            if (!isValid()) {
                throw new java.nio.channels.CancelledKeyException();
            }
            if ((ops & ~channel.validOps()) != 0) {
                throw new IllegalArgumentException("Invalid interestOps: " + ops);
            }
            this.interestOps = ops;
            selector.updateInterest(this, ops);
            return this;
        }

        @Override
        public int readyOps() {
            if (!isValid()) {
                throw new java.nio.channels.CancelledKeyException();
            }
            return readyOps;
        }
    }

    static final class MineWebSelector extends AbstractSelector {
        private final int selectorId;
        private final Object keysLock = new Object();
        private final Set<SelectionKey> keys = new HashSet<>();
        private final Set<SelectionKey> publicKeys = Collections.unmodifiableSet(keys);
        private final Set<SelectionKey> selectedKeys = new HashSet<>();
        private final Map<Integer, MineWebSelectionKey> keysByChId = new HashMap<>();
        private int[] pollChIds = new int[32];
        private int[] pollOps = new int[32];

        MineWebSelector(SelectorProvider provider) {
            super(provider);
            this.selectorId = MineWebNetBridge.selectorCreate();
        }

        private void ensureOpen() {
            if (!isOpen()) {
                throw new ClosedSelectorException();
            }
        }

        void updateInterest(MineWebSelectionKey key, int ops) {
            if (isOpen() && key.isValid()) {
                MineWebNetBridge.selectorSetInterest(selectorId, key.mwChannel().chId, ops);
            }
        }

        @Override
        protected SelectionKey register(AbstractSelectableChannel ch, int ops, Object att) {
            ensureOpen();
            if (!(ch instanceof MineWebSocketChannel mwCh)) {
                throw new IllegalArgumentException("Unsupported channel: " + ch);
            }
            if ((ops & ~ch.validOps()) != 0) {
                throw new IllegalArgumentException("Invalid interestOps: " + ops);
            }
            MineWebSelectionKey key = new MineWebSelectionKey(mwCh, this, ops, att);
            synchronized (keysLock) {
                ensureOpen();
                keys.add(key);
                keysByChId.put(mwCh.chId, key);
                MineWebNetBridge.selectorSetInterest(selectorId, mwCh.chId, ops);
            }
            return key;
        }

        private void processCancelledKeys() {
            Set<SelectionKey> cancelled = cancelledKeys();
            synchronized (cancelled) {
                if (cancelled.isEmpty()) {
                    return;
                }
                for (SelectionKey k : cancelled) {
                    if (k instanceof MineWebSelectionKey mwKey) {
                        synchronized (keysLock) {
                            keys.remove(mwKey);
                            selectedKeys.remove(mwKey);
                            MineWebSocketChannel ch = mwKey.mwChannel();
                            if (keysByChId.get(ch.chId) == mwKey) {
                                keysByChId.remove(ch.chId);
                            }
                        }
                        if (isOpen()) {
                            MineWebNetBridge.selectorSetInterest(selectorId, mwKey.mwChannel().chId, 0);
                        }
                        deregister(mwKey);
                    }
                }
                cancelled.clear();
            }
        }

        private int collectReady() {
            int updated = 0;
            int matchedReady = 0;
            synchronized (keysLock) {
                int capNeeded = Math.max(16, keys.size());
                if (pollChIds.length < capNeeded) {
                    pollChIds = new int[capNeeded];
                    pollOps = new int[capNeeded];
                }
                int count = MineWebNetBridge.selectorPollReady(selectorId, pollChIds, pollOps);
                for (int i = 0; i < count; i++) {
                    int chId = pollChIds[i];
                    int rOps = pollOps[i];
                    MineWebSelectionKey key = keysByChId.get(chId);
                    if (key == null || !key.isValid()) {
                        MineWebNetBridge.selectorSetInterest(selectorId, chId, 0);
                        continue;
                    }
                    int maskedOps = rOps & key.interestOps();
                    if (maskedOps == 0) {
                        continue;
                    }
                    matchedReady++;
                    if (selectedKeys.contains(key)) {
                        if (key.readyOps() != maskedOps) {
                            key.setReadyOpsDirect(maskedOps);
                            updated++;
                        }
                    } else {
                        key.setReadyOpsDirect(maskedOps);
                        selectedKeys.add(key);
                        updated++;
                    }
                }
            }
            return updated > 0 ? updated : matchedReady;
        }

        private int doSelect(long timeoutMs) throws IOException {
            ensureOpen();
            processCancelledKeys();
            int ready = collectReady();
            if (ready == 0 && timeoutMs != 0L) {
                boolean completed = false;
                try {
                    begin();
                    MineWebNetBridge.selectorWait(selectorId, timeoutMs);
                    completed = true;
                } finally {
                    end();
                    if (!completed) {
                        MineWebNetBridge.selectorWakeup(selectorId);
                    }
                }
                if (isOpen()) {
                    processCancelledKeys();
                    ready = collectReady();
                }
            }
            return ready;
        }

        @Override
        public Set<SelectionKey> keys() {
            ensureOpen();
            return publicKeys;
        }

        @Override
        public Set<SelectionKey> selectedKeys() {
            ensureOpen();
            return selectedKeys;
        }

        @Override
        public int selectNow() throws IOException {
            return doSelect(0L);
        }

        @Override
        public int select(long timeout) throws IOException {
            if (timeout < 0L) {
                throw new IllegalArgumentException("Negative timeout: " + timeout);
            }
            // Per java.nio.channels.Selector.select(long): timeout == 0 blocks indefinitely.
            return doSelect(timeout == 0L ? -1L : timeout);
        }

        @Override
        public int select() throws IOException {
            return doSelect(-1L);
        }

        @Override
        public Selector wakeup() {
            if (isOpen()) {
                MineWebNetBridge.selectorWakeup(selectorId);
            }
            return this;
        }

        @Override
        protected void implCloseSelector() throws IOException {
            wakeup();
            synchronized (keysLock) {
                for (SelectionKey k : new HashSet<>(keys)) {
                    k.cancel();
                }
                keys.clear();
                selectedKeys.clear();
                keysByChId.clear();
            }
            processCancelledKeys();
            MineWebNetBridge.selectorClose(selectorId);
        }
    }

    static final class MineWebSocketChannel extends SocketChannel {
        private static final Set<SocketOption<?>> SUPPORTED_OPTIONS = Set.of(
            StandardSocketOptions.SO_KEEPALIVE,
            StandardSocketOptions.SO_RCVBUF,
            StandardSocketOptions.SO_SNDBUF,
            StandardSocketOptions.SO_REUSEADDR,
            StandardSocketOptions.SO_LINGER,
            StandardSocketOptions.IP_TOS,
            StandardSocketOptions.TCP_NODELAY
        );

        final int chId;
        private final Object stateLock = new Object();
        private final Map<SocketOption<?>, Object> options = new HashMap<>();
        private final byte[] scratchBuf = new byte[65536];

        private volatile boolean connected;
        private volatile boolean connectionPending;
        private volatile boolean inputShutdown;
        private volatile boolean outputShutdown;
        private volatile int soTimeoutMs;
        private InetSocketAddress localAddress;
        private InetSocketAddress remoteAddress;
        private MineWebSocketAdapter socketAdapter;

        MineWebSocketChannel(SelectorProvider provider) {
            super(provider);
            this.chId = MineWebNetBridge.socketCreate();
            options.put(StandardSocketOptions.TCP_NODELAY, Boolean.TRUE);
            options.put(StandardSocketOptions.SO_KEEPALIVE, Boolean.FALSE);
            options.put(StandardSocketOptions.SO_REUSEADDR, Boolean.TRUE);
            options.put(StandardSocketOptions.SO_RCVBUF, Integer.valueOf(65536));
            options.put(StandardSocketOptions.SO_SNDBUF, Integer.valueOf(65536));
            options.put(StandardSocketOptions.SO_LINGER, Integer.valueOf(-1));
            options.put(StandardSocketOptions.IP_TOS, Integer.valueOf(0));
        }

        private String lastErrorMessage() {
            byte[] msg = MineWebNetBridge.socketLastError(chId);
            if (msg == null || msg.length == 0) {
                return "WebSocket connection failed";
            }
            return new String(msg, StandardCharsets.UTF_8);
        }

        private InetSocketAddress ensureLocalAddress() {
            if (localAddress != null) {
                return localAddress;
            }
            int port = MineWebNetBridge.socketLocalPort(chId);
            try {
                localAddress = new InetSocketAddress(InetAddress.getByAddress("127.0.0.1", new byte[] {127, 0, 0, 1}), port);
            } catch (UnknownHostException e) {
                localAddress = new InetSocketAddress(port);
            }
            return localAddress;
        }

        @Override
        public SocketChannel bind(SocketAddress local) throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (local == null) {
                localAddress = ensureLocalAddress();
                return this;
            }
            if (!(local instanceof InetSocketAddress isa)) {
                throw new UnsupportedAddressTypeException();
            }
            if (isa.getPort() == 0) {
                localAddress = new InetSocketAddress(isa.getAddress(), MineWebNetBridge.socketLocalPort(chId));
            } else {
                localAddress = isa;
            }
            return this;
        }

        @Override
        public <T> SocketChannel setOption(SocketOption<T> name, T value) throws IOException {
            Objects.requireNonNull(name, "name");
            if (!SUPPORTED_OPTIONS.contains(name)) {
                throw new UnsupportedOperationException("Unsupported option: " + name);
            }
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            options.put(name, value);
            return this;
        }

        @Override
        @SuppressWarnings("unchecked")
        public <T> T getOption(SocketOption<T> name) throws IOException {
            Objects.requireNonNull(name, "name");
            if (!SUPPORTED_OPTIONS.contains(name)) {
                throw new UnsupportedOperationException("Unsupported option: " + name);
            }
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            return (T) options.get(name);
        }

        @Override
        public Set<SocketOption<?>> supportedOptions() {
            return SUPPORTED_OPTIONS;
        }

        @Override
        public SocketChannel shutdownInput() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            inputShutdown = true;
            MineWebNetBridge.socketShutdown(chId, 0);
            return this;
        }

        @Override
        public SocketChannel shutdownOutput() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            outputShutdown = true;
            MineWebNetBridge.socketShutdown(chId, 1);
            return this;
        }

        @Override
        public Socket socket() {
            synchronized (stateLock) {
                if (socketAdapter == null) {
                    try {
                        socketAdapter = new MineWebSocketAdapter(this);
                    } catch (SocketException e) {
                        throw new RuntimeException(e);
                    }
                }
                return socketAdapter;
            }
        }

        @Override
        public boolean isConnected() {
            return connected && isOpen();
        }

        @Override
        public boolean isConnectionPending() {
            return connectionPending && isOpen();
        }

        @Override
        public boolean connect(SocketAddress remote) throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (connected) {
                throw new AlreadyConnectedException();
            }
            if (connectionPending) {
                throw new ConnectionPendingException();
            }
            if (!(remote instanceof InetSocketAddress isa)) {
                throw new UnsupportedAddressTypeException();
            }

            this.remoteAddress = isa;
            ensureLocalAddress();
            String host = isa.getHostString();
            int rc = MineWebNetBridge.socketConnect(chId, host.getBytes(StandardCharsets.UTF_8), isa.getPort());
            if (rc < 0) {
                throw new ConnectException(lastErrorMessage());
            }
            if (rc == 1) {
                connected = true;
                connectionPending = false;
                return true;
            }
            if (!isBlocking()) {
                connectionPending = true;
                return false;
            }
            int waitRc = MineWebNetBridge.socketWaitConnect(chId);
            if (waitRc == 1) {
                connected = true;
                connectionPending = false;
                return true;
            }
            connectionPending = false;
            throw new ConnectException(lastErrorMessage());
        }

        @Override
        public boolean finishConnect() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (connected) {
                return true;
            }
            if (!connectionPending) {
                throw new NoConnectionPendingException();
            }
            int st = isBlocking()
                ? MineWebNetBridge.socketWaitConnect(chId)
                : MineWebNetBridge.socketFinishConnect(chId);
            if (st == 1) {
                connected = true;
                connectionPending = false;
                return true;
            }
            if (st == 0) {
                return false;
            }
            connectionPending = false;
            try {
                close();
            } catch (IOException ignored) {
                // ignore
            }
            throw new ConnectException(lastErrorMessage());
        }

        @Override
        public SocketAddress getRemoteAddress() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            return remoteAddress;
        }

        @Override
        public SocketAddress getLocalAddress() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            return localAddress != null ? localAddress : ensureLocalAddress();
        }

        @Override
        public int read(ByteBuffer dst) throws IOException {
            Objects.requireNonNull(dst, "dst");
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (!connected) {
                throw new NotYetConnectedException();
            }
            if (inputShutdown) {
                return -1;
            }
            int rem = dst.remaining();
            if (rem == 0) {
                return 0;
            }

            boolean blocking = isBlocking();
            if (dst.hasArray()) {
                byte[] arr = dst.array();
                int off = dst.arrayOffset() + dst.position();
                int n = blocking
                    ? MineWebNetBridge.socketReadBlocking(chId, arr, off, rem)
                    : MineWebNetBridge.socketRead(chId, arr, off, rem);
                if (n > 0) {
                    dst.position(dst.position() + n);
                    return n;
                }
                if (n == 0) {
                    return 0;
                }
                if (n == -1) {
                    return -1;
                }
                throw new IOException(lastErrorMessage());
            }

            int totalRead = 0;
            while (dst.hasRemaining()) {
                int chunk = Math.min(dst.remaining(), scratchBuf.length);
                int n = (blocking && totalRead == 0)
                    ? MineWebNetBridge.socketReadBlocking(chId, scratchBuf, 0, chunk)
                    : MineWebNetBridge.socketRead(chId, scratchBuf, 0, chunk);
                if (n > 0) {
                    dst.put(scratchBuf, 0, n);
                    totalRead += n;
                    if (n < chunk) {
                        break;
                    }
                } else if (n == 0) {
                    break;
                } else if (n == -1) {
                    return totalRead > 0 ? totalRead : -1;
                } else {
                    if (totalRead > 0) {
                        return totalRead;
                    }
                    throw new IOException(lastErrorMessage());
                }
            }
            return totalRead;
        }

        @Override
        public long read(ByteBuffer[] dsts, int offset, int length) throws IOException {
            Objects.checkFromIndexSize(offset, length, dsts.length);
            long total = 0L;
            for (int i = 0; i < length; i++) {
                ByteBuffer dst = dsts[offset + i];
                if (!dst.hasRemaining()) continue;
                int before = dst.remaining();
                int n = read(dst);
                if (n < 0) {
                    return total > 0 ? total : -1L;
                }
                if (n == 0) {
                    break;
                }
                total += n;
                if (n < before) {
                    break;
                }
            }
            return total;
        }

        @Override
        public int write(ByteBuffer src) throws IOException {
            Objects.requireNonNull(src, "src");
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (!connected) {
                throw new NotYetConnectedException();
            }
            if (outputShutdown) {
                throw new ClosedChannelException();
            }
            int rem = src.remaining();
            if (rem == 0) {
                return 0;
            }

            if (src.hasArray()) {
                byte[] arr = src.array();
                int off = src.arrayOffset() + src.position();
                int n = MineWebNetBridge.socketWrite(chId, arr, off, rem);
                if (n < 0) {
                    throw new IOException(lastErrorMessage());
                }
                if (n > 0) {
                    src.position(src.position() + n);
                }
                return n;
            }

            int totalWritten = 0;
            while (src.hasRemaining()) {
                int chunk = Math.min(src.remaining(), scratchBuf.length);
                src.get(scratchBuf, 0, chunk);
                int n = MineWebNetBridge.socketWrite(chId, scratchBuf, 0, chunk);
                if (n < 0) {
                    src.position(src.position() - chunk);
                    if (totalWritten > 0) {
                        return totalWritten;
                    }
                    throw new IOException(lastErrorMessage());
                }
                if (n < chunk) {
                    src.position(src.position() - (chunk - n));
                    totalWritten += n;
                    break;
                }
                totalWritten += n;
            }
            return totalWritten;
        }

        @Override
        public long write(ByteBuffer[] srcs, int offset, int length) throws IOException {
            Objects.checkFromIndexSize(offset, length, srcs.length);
            long total = 0L;
            for (int i = 0; i < length; i++) {
                ByteBuffer src = srcs[offset + i];
                if (!src.hasRemaining()) continue;
                int before = src.remaining();
                int n = write(src);
                total += n;
                if (n < before) {
                    break;
                }
            }
            return total;
        }

        @Override
        protected void implCloseSelectableChannel() throws IOException {
            connected = false;
            connectionPending = false;
            MineWebNetBridge.socketClose(chId);
        }

        @Override
        protected void implConfigureBlocking(boolean block) throws IOException {
            // AbstractSelectableChannel tracks blocking mode; non-blocking vs blocking read/connect
            // inspects isBlocking() at each call site.
        }
    }

    static final class MineWebSocketAdapter extends Socket {
        private final MineWebSocketChannel ch;

        MineWebSocketAdapter(MineWebSocketChannel ch) throws SocketException {
            super((SocketImpl) null);
            this.ch = ch;
        }

        @Override
        public SocketChannel getChannel() {
            return ch;
        }

        @Override
        public void connect(SocketAddress endpoint) throws IOException {
            ch.connect(endpoint);
        }

        @Override
        public void connect(SocketAddress endpoint, int timeout) throws IOException {
            ch.connect(endpoint);
        }

        @Override
        public void bind(SocketAddress bindpoint) throws IOException {
            ch.bind(bindpoint);
        }

        @Override
        public InetAddress getInetAddress() {
            InetSocketAddress remote = ch.remoteAddress;
            return remote != null ? remote.getAddress() : null;
        }

        @Override
        public InetAddress getLocalAddress() {
            InetSocketAddress local = ch.ensureLocalAddress();
            return local.getAddress();
        }

        @Override
        public int getPort() {
            InetSocketAddress remote = ch.remoteAddress;
            return remote != null ? remote.getPort() : 0;
        }

        @Override
        public int getLocalPort() {
            return ch.ensureLocalAddress().getPort();
        }

        @Override
        public SocketAddress getRemoteSocketAddress() {
            return ch.remoteAddress;
        }

        @Override
        public SocketAddress getLocalSocketAddress() {
            return ch.ensureLocalAddress();
        }

        @Override
        public boolean isConnected() {
            return ch.isConnected();
        }

        @Override
        public boolean isBound() {
            return ch.isOpen();
        }

        @Override
        public boolean isClosed() {
            return !ch.isOpen();
        }

        @Override
        public boolean isInputShutdown() {
            return ch.inputShutdown;
        }

        @Override
        public boolean isOutputShutdown() {
            return ch.outputShutdown;
        }

        @Override
        public void shutdownInput() throws IOException {
            ch.shutdownInput();
        }

        @Override
        public void shutdownOutput() throws IOException {
            ch.shutdownOutput();
        }

        @Override
        public synchronized void close() throws IOException {
            ch.close();
        }

        @Override
        public void setTcpNoDelay(boolean on) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.TCP_NODELAY, on);
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public boolean getTcpNoDelay() throws SocketException {
            try {
                return Boolean.TRUE.equals(ch.getOption(StandardSocketOptions.TCP_NODELAY));
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setKeepAlive(boolean on) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_KEEPALIVE, on);
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public boolean getKeepAlive() throws SocketException {
            try {
                return Boolean.TRUE.equals(ch.getOption(StandardSocketOptions.SO_KEEPALIVE));
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setReuseAddress(boolean on) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_REUSEADDR, on);
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public boolean getReuseAddress() throws SocketException {
            try {
                return Boolean.TRUE.equals(ch.getOption(StandardSocketOptions.SO_REUSEADDR));
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setSoLinger(boolean on, int linger) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_LINGER, on ? Math.max(0, linger) : -1);
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public int getSoLinger() throws SocketException {
            try {
                Integer v = ch.getOption(StandardSocketOptions.SO_LINGER);
                return v != null ? v.intValue() : -1;
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setSendBufferSize(int size) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_SNDBUF, Math.max(1, size));
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public int getSendBufferSize() throws SocketException {
            try {
                Integer v = ch.getOption(StandardSocketOptions.SO_SNDBUF);
                return v != null ? v.intValue() : 65536;
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setReceiveBufferSize(int size) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_RCVBUF, Math.max(1, size));
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public int getReceiveBufferSize() throws SocketException {
            try {
                Integer v = ch.getOption(StandardSocketOptions.SO_RCVBUF);
                return v != null ? v.intValue() : 65536;
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setTrafficClass(int tc) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.IP_TOS, tc);
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public int getTrafficClass() throws SocketException {
            try {
                Integer v = ch.getOption(StandardSocketOptions.IP_TOS);
                return v != null ? v.intValue() : 0;
            } catch (IOException e) {
                throw toSocketException(e);
            }
        }

        @Override
        public void setSoTimeout(int timeout) {
            ch.soTimeoutMs = Math.max(0, timeout);
        }

        @Override
        public int getSoTimeout() {
            return ch.soTimeoutMs;
        }

        @Override
        public void setOOBInline(boolean on) {
            // No-op in WebSocket bridge
        }

        @Override
        public boolean getOOBInline() {
            return false;
        }

        private static SocketException toSocketException(IOException e) {
            if (e instanceof SocketException se) {
                return se;
            }
            SocketException se = new SocketException(e.getMessage());
            se.initCause(e);
            return se;
        }
    }
}
