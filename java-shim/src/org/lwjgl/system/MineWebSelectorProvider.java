package org.lwjgl.system;

import java.io.IOException;
import java.net.BindException;
import java.net.ConnectException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ProtocolFamily;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.SocketException;
import java.net.SocketImpl;
import java.net.SocketOption;
import java.net.SocketTimeoutException;
import java.net.StandardSocketOptions;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.nio.channels.AlreadyBoundException;
import java.nio.channels.AlreadyConnectedException;
import java.nio.channels.ClosedChannelException;
import java.nio.channels.ClosedSelectorException;
import java.nio.channels.ConnectionPendingException;
import java.nio.channels.DatagramChannel;
import java.nio.channels.NoConnectionPendingException;
import java.nio.channels.NotYetBoundException;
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
        return new MineWebServerSocketChannel(this);
    }

    @Override
    public ServerSocketChannel openServerSocketChannel(ProtocolFamily family) throws IOException {
        Objects.requireNonNull(family, "family");
        return openServerSocketChannel();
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

    interface MineWebSelectable {
        int mwChId();
    }

    static final class MineWebSelectionKey extends AbstractSelectionKey {
        private final AbstractSelectableChannel channel;
        private final int chId;
        private final MineWebSelector selector;
        private volatile int interestOps;
        private volatile int readyOps;

        MineWebSelectionKey(AbstractSelectableChannel channel, int chId, MineWebSelector selector, int ops, Object attachment) {
            this.channel = channel;
            this.chId = chId;
            this.selector = selector;
            this.interestOps = ops;
            attach(attachment);
        }

        int mwChId() {
            return chId;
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
                MineWebNetBridge.selectorSetInterest(selectorId, key.mwChId(), ops);
            }
        }

        @Override
        protected SelectionKey register(AbstractSelectableChannel ch, int ops, Object att) {
            ensureOpen();
            if (!(ch instanceof MineWebSelectable mwCh)) {
                throw new IllegalArgumentException("Unsupported channel: " + ch);
            }
            if ((ops & ~ch.validOps()) != 0) {
                throw new IllegalArgumentException("Invalid interestOps: " + ops);
            }
            int chId = mwCh.mwChId();
            MineWebSelectionKey key = new MineWebSelectionKey(ch, chId, this, ops, att);
            synchronized (keysLock) {
                ensureOpen();
                keys.add(key);
                keysByChId.put(chId, key);
                MineWebNetBridge.selectorSetInterest(selectorId, chId, ops);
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
                        int chId = mwKey.mwChId();
                        synchronized (keysLock) {
                            keys.remove(mwKey);
                            selectedKeys.remove(mwKey);
                            if (keysByChId.get(chId) == mwKey) {
                                keysByChId.remove(chId);
                            }
                        }
                        if (isOpen()) {
                            MineWebNetBridge.selectorSetInterest(selectorId, chId, 0);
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

    static final class MineWebSocketChannel extends SocketChannel implements MineWebSelectable {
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
            initDefaultOptions();
        }

        MineWebSocketChannel(
            SelectorProvider provider,
            int acceptedChId,
            InetSocketAddress localAddress,
            InetSocketAddress remoteAddress
        ) {
            super(provider);
            this.chId = acceptedChId;
            this.connected = true;
            this.connectionPending = false;
            this.localAddress = localAddress;
            this.remoteAddress = remoteAddress;
            initDefaultOptions();
        }

        private void initDefaultOptions() {
            options.put(StandardSocketOptions.TCP_NODELAY, Boolean.TRUE);
            options.put(StandardSocketOptions.SO_KEEPALIVE, Boolean.FALSE);
            options.put(StandardSocketOptions.SO_REUSEADDR, Boolean.TRUE);
            options.put(StandardSocketOptions.SO_RCVBUF, Integer.valueOf(65536));
            options.put(StandardSocketOptions.SO_SNDBUF, Integer.valueOf(65536));
            options.put(StandardSocketOptions.SO_LINGER, Integer.valueOf(-1));
            options.put(StandardSocketOptions.IP_TOS, Integer.valueOf(0));
        }

        @Override
        public int mwChId() {
            return chId;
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

    static final class MineWebServerSocketChannel extends ServerSocketChannel implements MineWebSelectable {
        private static final Set<SocketOption<?>> SUPPORTED_OPTIONS = Set.of(
            StandardSocketOptions.SO_RCVBUF,
            StandardSocketOptions.SO_REUSEADDR
        );

        final int chId;
        private final Object stateLock = new Object();
        private final Map<SocketOption<?>, Object> options = new HashMap<>();

        private volatile boolean bound;
        private volatile int soTimeoutMs;
        private InetSocketAddress localAddress;
        private MineWebServerSocketAdapter socketAdapter;

        MineWebServerSocketChannel(SelectorProvider provider) {
            super(provider);
            this.chId = MineWebNetBridge.serverSocketCreate();
            options.put(StandardSocketOptions.SO_RCVBUF, Integer.valueOf(65536));
            options.put(StandardSocketOptions.SO_REUSEADDR, Boolean.TRUE);
        }

        @Override
        public int mwChId() {
            return chId;
        }

        private static InetAddress loopbackAddr() {
            try {
                return InetAddress.getByAddress("127.0.0.1", new byte[] {127, 0, 0, 1});
            } catch (UnknownHostException e) {
                return InetAddress.getLoopbackAddress();
            }
        }

        @Override
        public ServerSocketChannel bind(SocketAddress local, int backlog) throws IOException {
            synchronized (stateLock) {
                if (!isOpen()) {
                    throw new ClosedChannelException();
                }
                if (bound) {
                    throw new AlreadyBoundException();
                }
                InetSocketAddress isa;
                if (local == null) {
                    isa = new InetSocketAddress(loopbackAddr(), 0);
                } else if (local instanceof InetSocketAddress inet) {
                    isa = inet;
                } else {
                    throw new UnsupportedAddressTypeException();
                }

                String host = isa.getAddress() != null
                    ? isa.getAddress().getHostAddress()
                    : isa.getHostString();
                if (host == null || host.isEmpty()) {
                    host = "127.0.0.1";
                }
                int reqPort = Math.max(0, isa.getPort());
                int effectiveBacklog = backlog < 1 ? 50 : backlog;
                int boundPort = MineWebNetBridge.serverSocketBind(
                    chId,
                    host.getBytes(StandardCharsets.UTF_8),
                    reqPort,
                    effectiveBacklog
                );
                if (boundPort < 0) {
                    throw new BindException("Failed to bind local loopback server on " + host + ":" + reqPort);
                }
                InetAddress addr = isa.getAddress() != null ? isa.getAddress() : loopbackAddr();
                this.localAddress = new InetSocketAddress(addr, boundPort);
                this.bound = true;
                return this;
            }
        }

        @Override
        public <T> ServerSocketChannel setOption(SocketOption<T> name, T value) throws IOException {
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
        public ServerSocket socket() {
            synchronized (stateLock) {
                if (socketAdapter == null) {
                    socketAdapter = new MineWebServerSocketAdapter(this);
                }
                return socketAdapter;
            }
        }

        private MineWebSocketChannel wrapAccepted(int childChId) {
            int localPort = localAddress != null ? localAddress.getPort() : MineWebNetBridge.serverSocketLocalPort(chId);
            InetSocketAddress local = localAddress != null
                ? localAddress
                : new InetSocketAddress(loopbackAddr(), localPort);
            int peerPort = 49152 + (childChId & 0x3fff);
            InetSocketAddress remote = new InetSocketAddress(loopbackAddr(), peerPort);
            return new MineWebSocketChannel(provider(), childChId, local, remote);
        }

        @Override
        public SocketChannel accept() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            if (!bound) {
                throw new NotYetBoundException();
            }

            if (!isBlocking()) {
                int childChId = MineWebNetBridge.serverSocketAccept(chId);
                if (childChId == 0) {
                    return null;
                }
                if (childChId < 0) {
                    throw new ClosedChannelException();
                }
                return wrapAccepted(childChId);
            }

            int selId = MineWebNetBridge.selectorCreate();
            try {
                MineWebNetBridge.selectorSetInterest(selId, chId, SelectionKey.OP_ACCEPT);
                long deadline = soTimeoutMs > 0 ? System.currentTimeMillis() + soTimeoutMs : 0L;
                while (isOpen()) {
                    int childChId = MineWebNetBridge.serverSocketAccept(chId);
                    if (childChId > 0) {
                        return wrapAccepted(childChId);
                    }
                    if (childChId < 0) {
                        throw new ClosedChannelException();
                    }
                    long waitMs = -1L;
                    if (soTimeoutMs > 0) {
                        waitMs = deadline - System.currentTimeMillis();
                        if (waitMs <= 0L) {
                            throw new SocketTimeoutException("Accept timed out");
                        }
                    }
                    MineWebNetBridge.selectorWait(selId, waitMs);
                }
                throw new ClosedChannelException();
            } finally {
                MineWebNetBridge.selectorClose(selId);
            }
        }

        @Override
        public SocketAddress getLocalAddress() throws IOException {
            if (!isOpen()) {
                throw new ClosedChannelException();
            }
            return localAddress;
        }

        @Override
        protected void implCloseSelectableChannel() throws IOException {
            bound = false;
            MineWebNetBridge.serverSocketClose(chId);
        }

        @Override
        protected void implConfigureBlocking(boolean block) throws IOException {
            // AbstractSelectableChannel tracks blocking mode; accept() checks isBlocking().
        }
    }

    static final class MineWebServerSocketAdapter extends ServerSocket {
        private final MineWebServerSocketChannel ch;

        MineWebServerSocketAdapter(MineWebServerSocketChannel ch) {
            super((SocketImpl) null);
            this.ch = ch;
        }

        @Override
        public ServerSocketChannel getChannel() {
            return ch;
        }

        @Override
        public void bind(SocketAddress endpoint) throws IOException {
            ch.bind(endpoint, 50);
        }

        @Override
        public void bind(SocketAddress endpoint, int backlog) throws IOException {
            ch.bind(endpoint, backlog);
        }

        @Override
        public InetAddress getInetAddress() {
            InetSocketAddress local = ch.localAddress;
            return local != null ? local.getAddress() : null;
        }

        @Override
        public int getLocalPort() {
            InetSocketAddress local = ch.localAddress;
            return local != null ? local.getPort() : -1;
        }

        @Override
        public SocketAddress getLocalSocketAddress() {
            return ch.localAddress;
        }

        @Override
        public Socket accept() throws IOException {
            SocketChannel accepted = ch.accept();
            if (accepted == null) {
                throw new java.nio.channels.IllegalBlockingModeException();
            }
            return accepted.socket();
        }

        @Override
        public void close() throws IOException {
            ch.close();
        }

        @Override
        public boolean isBound() {
            return ch.bound && ch.isOpen();
        }

        @Override
        public boolean isClosed() {
            return !ch.isOpen();
        }

        @Override
        public void setSoTimeout(int timeout) throws SocketException {
            if (timeout < 0) {
                throw new IllegalArgumentException("timeout can't be negative");
            }
            ch.soTimeoutMs = timeout;
        }

        @Override
        public int getSoTimeout() throws IOException {
            return ch.soTimeoutMs;
        }

        @Override
        public void setReuseAddress(boolean on) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_REUSEADDR, on);
            } catch (IOException e) {
                throw MineWebSocketAdapter.toSocketException(e);
            }
        }

        @Override
        public boolean getReuseAddress() throws SocketException {
            try {
                return Boolean.TRUE.equals(ch.getOption(StandardSocketOptions.SO_REUSEADDR));
            } catch (IOException e) {
                throw MineWebSocketAdapter.toSocketException(e);
            }
        }

        @Override
        public void setReceiveBufferSize(int size) throws SocketException {
            try {
                ch.setOption(StandardSocketOptions.SO_RCVBUF, Math.max(1, size));
            } catch (IOException e) {
                throw MineWebSocketAdapter.toSocketException(e);
            }
        }

        @Override
        public int getReceiveBufferSize() throws SocketException {
            try {
                Integer v = ch.getOption(StandardSocketOptions.SO_RCVBUF);
                return v != null ? v.intValue() : 65536;
            } catch (IOException e) {
                throw MineWebSocketAdapter.toSocketException(e);
            }
        }
    }
}
