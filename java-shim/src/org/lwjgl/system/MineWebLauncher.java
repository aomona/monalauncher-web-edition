package org.lwjgl.system;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.DatagramSocketImpl;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketAddress;
import java.net.SocketException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

public final class MineWebLauncher {
    private MineWebLauncher() {}

    @SuppressWarnings("deprecation")
    private static void installBrowserDatagramSocketFactory() {
        try {
            DatagramSocket.setDatagramSocketImplFactory(BrowserDatagramSocketImpl::new);
        } catch (Throwable t) {
            System.out.println("[MineWebLauncher] installBrowserDatagramSocketFactory failed: " + t);
        }
    }

    /**
     * Pre-link and initialize java.util.logging + System.Logger (LoggingProviderImpl$JULWrapper)
     * while single-threaded before Fabric/Minecraft spawn concurrent VirtualThreads (e.g. ModMenu
     * update checkers racing with XaeroLib during bootstrap), preventing CheerpJ concurrent
     * bootstrap-class linking races on JULWrapper.
     */
    private static void preinitializeJdkLogging() {
        try {
            java.util.logging.Level info = java.util.logging.Level.INFO;
            java.util.logging.Logger jul = java.util.logging.Logger.getLogger("mineweb");
            jul.isLoggable(info);
            System.Logger sysLogger = System.getLogger("mineweb");
            sysLogger.isLoggable(System.Logger.Level.INFO);
        } catch (Throwable t) {
            System.out.println("[MineWebLauncher] preinitializeJdkLogging failed: " + t);
        }
    }

    private static final class BrowserDatagramSocketImpl extends DatagramSocketImpl {
        private static SocketException unsupportedUdp() {
            return new SocketException("UDP/Multicast sockets are not supported in browser");
        }

        @Override
        protected void create() throws SocketException {
            throw unsupportedUdp();
        }

        @Override
        protected void bind(int lport, InetAddress laddr) throws SocketException {
            throw unsupportedUdp();
        }

        @Override
        protected void send(DatagramPacket p) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected int peek(InetAddress i) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected int peekData(DatagramPacket p) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void receive(DatagramPacket p) throws IOException {
            throw unsupportedUdp();
        }

        protected void setTTL(byte ttl) throws IOException {
            throw unsupportedUdp();
        }

        protected byte getTTL() throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void setTimeToLive(int ttl) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected int getTimeToLive() throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void join(InetAddress inetaddr) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void leave(InetAddress inetaddr) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void joinGroup(SocketAddress mcastaddr, NetworkInterface netIf) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void leaveGroup(SocketAddress mcastaddr, NetworkInterface netIf) throws IOException {
            throw unsupportedUdp();
        }

        @Override
        protected void close() {}

        @Override
        public void setOption(int optID, Object value) throws SocketException {
            throw unsupportedUdp();
        }

        @Override
        public Object getOption(int optID) throws SocketException {
            throw unsupportedUdp();
        }
    }

    private static final String DEFAULT_SERVER_NAME = "mc.aomona.com";
    private static final String DEFAULT_SERVER_IP = "mc.aomona.com";

    private static final class NbtValue {
        final byte type;
        final Object value;

        NbtValue(byte type, Object value) {
            this.type = type;
            this.value = value;
        }
    }

    private static final class NbtList {
        byte elemType;
        final List<Object> items;

        NbtList(byte elemType, List<Object> items) {
            this.elemType = elemType;
            this.items = items;
        }
    }

    private static String resolveGameDir(String[] args) {
        for (int i = 0; i + 1 < args.length; i++) {
            if ("--gameDir".equals(args[i]) && args[i + 1] != null && !args[i + 1].isEmpty()) {
                return args[i + 1];
            }
        }
        return "/files/.minecraft";
    }

    private static void ensureBrowserDefaultOptions(String gameDir) {
        try {
            Path dir = Path.of(gameDir);
            Files.createDirectories(dir.resolve("assets").resolve("skins"));
            Path optionsPath = dir.resolve("options.txt");
            Path markerPath = dir.resolve(".monalauncher-perf-options-v1");

            if (!Files.exists(optionsPath)) {
                Path parent = optionsPath.getParent();
                if (parent != null) {
                    Files.createDirectories(parent);
                }
                int worldVersion = 5023;
                String content =
                    "version:" + worldVersion + "\n" +
                    "graphicsPreset:\"custom\"\n" +
                    "renderDistance:4\n" +
                    "simulationDistance:5\n" +
                    "entityShadows:false\n" +
                    "maxFps:60\n" +
                    "prioritizeChunkUpdates:0\n" +
                    "biomeBlendRadius:0\n";
                Files.writeString(optionsPath, content, StandardCharsets.UTF_8);
                Files.writeString(markerPath, "v1\n", StandardCharsets.UTF_8);
                System.out.println("[MineWebLauncher] Created browser default options.txt: " + optionsPath);
                return;
            }

            if (Files.exists(markerPath)) {
                return;
            }

            List<String> lines = Files.readAllLines(optionsPath, StandardCharsets.UTF_8);
            List<String> updated = new ArrayList<>(lines.size() + 2);
            boolean hasPrioritize = false;
            boolean hasBiomeBlend = false;
            boolean changed = false;

            for (String line : lines) {
                if (line.startsWith("prioritizeChunkUpdates:")) {
                    hasPrioritize = true;
                    String val = line.substring("prioritizeChunkUpdates:".length()).trim();
                    if ("1".equals(val) || "2".equals(val)) {
                        updated.add("prioritizeChunkUpdates:0");
                        changed = true;
                        continue;
                    }
                } else if (line.startsWith("biomeBlendRadius:")) {
                    hasBiomeBlend = true;
                    String val = line.substring("biomeBlendRadius:".length()).trim();
                    if ("2".equals(val)) {
                        updated.add("biomeBlendRadius:0");
                        changed = true;
                        continue;
                    }
                }
                updated.add(line);
            }

            if (!hasPrioritize) {
                updated.add("prioritizeChunkUpdates:0");
                changed = true;
            }
            if (!hasBiomeBlend) {
                updated.add("biomeBlendRadius:0");
                changed = true;
            }

            if (changed) {
                Path tmpPath = dir.resolve("options.txt.tmp");
                String out = String.join("\n", updated) + "\n";
                Files.writeString(tmpPath, out, StandardCharsets.UTF_8);
                Files.move(tmpPath, optionsPath, StandardCopyOption.REPLACE_EXISTING);
                System.out.println("[MineWebLauncher] Upgraded existing options.txt with perf settings: " + optionsPath);
            }
            Files.writeString(markerPath, "v1\n", StandardCharsets.UTF_8);
        } catch (Throwable t) {
            System.out.println("[MineWebLauncher] ensureBrowserDefaultOptions failed: " + t);
        }
    }

    @SuppressWarnings("unchecked")
    private static void ensureDefaultServerList(String gameDir) {
        try {
            Path dir = Path.of(gameDir);
            Files.createDirectories(dir);
            Path markerPath = dir.resolve(".monalauncher-default-servers-v1");
            if (Files.exists(markerPath)) {
                return;
            }

            Path serversPath = dir.resolve("servers.dat");
            Map<String, NbtValue> rootMap;
            String rootName = "";

            if (Files.isRegularFile(serversPath)) {
                byte[] existing = Files.readAllBytes(serversPath);
                if (existing.length > 0) {
                    ByteArrayInputStream rawIn = new ByteArrayInputStream(existing);
                    DataInputStream dis = (existing.length >= 2 && existing[0] == (byte) 0x1f && existing[1] == (byte) 0x8b)
                        ? new DataInputStream(new GZIPInputStream(rawIn))
                        : new DataInputStream(rawIn);
                    byte rootType = dis.readByte();
                    if (rootType != 10) {
                        System.out.println("[MineWebLauncher] Unexpected servers.dat NBT root type: " + rootType);
                        return;
                    }
                    rootName = dis.readUTF();
                    rootMap = readCompound(dis);
                } else {
                    rootMap = new LinkedHashMap<>();
                }
            } else {
                rootMap = new LinkedHashMap<>();
            }

            NbtValue serversVal = rootMap.get("servers");
            NbtList serversList;
            if (serversVal != null && serversVal.type == 9 && serversVal.value instanceof NbtList list) {
                serversList = list;
                if (serversList.elemType == 0) {
                    serversList.elemType = 10;
                }
            } else {
                serversList = new NbtList((byte) 10, new ArrayList<>());
                rootMap.put("servers", new NbtValue((byte) 9, serversList));
            }

            boolean alreadyListed = false;
            if (serversList.elemType == 10) {
                for (Object item : serversList.items) {
                    if (item instanceof Map<?, ?> entry) {
                        Object ipVal = entry.get("ip");
                        if (ipVal instanceof NbtValue nv && nv.type == 8 && nv.value instanceof String s) {
                            if (DEFAULT_SERVER_IP.equalsIgnoreCase(s.trim())) {
                                alreadyListed = true;
                                break;
                            }
                        }
                    }
                }
            }

            if (!alreadyListed) {
                if (serversList.elemType != 10) {
                    serversList = new NbtList((byte) 10, new ArrayList<>());
                    rootMap.put("servers", new NbtValue((byte) 9, serversList));
                }
                Map<String, NbtValue> entry = new LinkedHashMap<>();
                entry.put("name", new NbtValue((byte) 8, DEFAULT_SERVER_NAME));
                entry.put("ip", new NbtValue((byte) 8, DEFAULT_SERVER_IP));
                entry.put("hidden", new NbtValue((byte) 1, (byte) 0));
                serversList.items.add(0, entry);

                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                DataOutputStream dos = new DataOutputStream(baos);
                dos.writeByte(10);
                dos.writeUTF(rootName);
                writeCompound(dos, rootMap);
                dos.flush();

                Path tmpPath = dir.resolve("servers.dat.tmp");
                Files.write(tmpPath, baos.toByteArray());
                Files.move(tmpPath, serversPath, StandardCopyOption.REPLACE_EXISTING);
                System.out.println("[MineWebLauncher] Registered default server in servers.dat: " + DEFAULT_SERVER_IP);
            }

            Files.writeString(markerPath, DEFAULT_SERVER_IP + "\n", StandardCharsets.UTF_8);
        } catch (Throwable t) {
            System.out.println("[MineWebLauncher] ensureDefaultServerList failed: " + t);
        }
    }

    private static Map<String, NbtValue> readCompound(DataInputStream dis) throws IOException {
        Map<String, NbtValue> map = new LinkedHashMap<>();
        while (true) {
            byte type;
            try {
                type = dis.readByte();
            } catch (EOFException eof) {
                break;
            }
            if (type == 0) {
                break;
            }
            String name = dis.readUTF();
            Object payload = readPayload(dis, type);
            map.put(name, new NbtValue(type, payload));
        }
        return map;
    }

    private static Object readPayload(DataInputStream dis, byte type) throws IOException {
        return switch (type) {
            case 1 -> dis.readByte();
            case 2 -> dis.readShort();
            case 3, 5 -> dis.readInt();
            case 4, 6 -> dis.readLong();
            case 7 -> {
                int len = dis.readInt();
                byte[] b = new byte[Math.max(0, len)];
                dis.readFully(b);
                yield b;
            }
            case 8 -> dis.readUTF();
            case 9 -> {
                byte elemType = dis.readByte();
                int count = Math.max(0, dis.readInt());
                List<Object> list = new ArrayList<>(count);
                for (int i = 0; i < count; i++) {
                    list.add(readPayload(dis, elemType));
                }
                yield new NbtList(elemType, list);
            }
            case 10 -> readCompound(dis);
            case 11 -> {
                int len = Math.max(0, dis.readInt());
                int[] ints = new int[len];
                for (int i = 0; i < len; i++) ints[i] = dis.readInt();
                yield ints;
            }
            case 12 -> {
                int len = Math.max(0, dis.readInt());
                long[] longs = new long[len];
                for (int i = 0; i < len; i++) longs[i] = dis.readLong();
                yield longs;
            }
            default -> throw new IOException("Unsupported NBT tag type: " + type);
        };
    }

    @SuppressWarnings("unchecked")
    private static void writeCompound(DataOutputStream dos, Map<String, NbtValue> map) throws IOException {
        for (Map.Entry<String, NbtValue> entry : map.entrySet()) {
            NbtValue val = entry.getValue();
            dos.writeByte(val.type);
            dos.writeUTF(entry.getKey());
            writePayload(dos, val.type, val.value);
        }
        dos.writeByte(0);
    }

    @SuppressWarnings("unchecked")
    private static void writePayload(DataOutputStream dos, byte type, Object value) throws IOException {
        switch (type) {
            case 1 -> dos.writeByte(((Byte) value).byteValue());
            case 2 -> dos.writeShort(((Short) value).shortValue());
            case 3, 5 -> dos.writeInt(((Integer) value).intValue());
            case 4, 6 -> dos.writeLong(((Long) value).longValue());
            case 7 -> {
                byte[] b = (byte[]) value;
                dos.writeInt(b.length);
                dos.write(b);
            }
            case 8 -> dos.writeUTF((String) value);
            case 9 -> {
                NbtList list = (NbtList) value;
                dos.writeByte(list.elemType);
                dos.writeInt(list.items.size());
                for (Object item : list.items) {
                    writePayload(dos, list.elemType, item);
                }
            }
            case 10 -> writeCompound(dos, (Map<String, NbtValue>) value);
            case 11 -> {
                int[] ints = (int[]) value;
                dos.writeInt(ints.length);
                for (int v : ints) dos.writeInt(v);
            }
            case 12 -> {
                long[] longs = (long[]) value;
                dos.writeInt(longs.length);
                for (long v : longs) dos.writeLong(v);
            }
            default -> throw new IOException("Unsupported NBT tag type: " + type);
        }
    }

    public static void main(String[] args) throws Throwable {
        Thread.setDefaultUncaughtExceptionHandler((thread, err) -> {
            System.out.println("[MINEWEB_UNCAUGHT] thread=" + thread.getName());
            printFullTrace(err);
        });
        String gameDir = resolveGameDir(args);
        ensureBrowserDefaultOptions(gameDir);
        ensureDefaultServerList(gameDir);
        installBrowserDatagramSocketFactory();
        preinitializeJdkLogging();
        try {
            String targetMain = System.getProperty("mineweb.mainClass", "net.minecraft.client.main.Main");
            if (targetMain == null || targetMain.isBlank()) {
                targetMain = "net.minecraft.client.main.Main";
            }
            Class<?> mainCls = Class.forName(targetMain);
            Method m = mainCls.getMethod("main", String[].class);
            m.invoke(null, (Object) args);
            // Minecraft 26.4 returns normally from Main.main() after exitWorldAndClose()
            // and relies on non-daemon threads dying (or a 15s watchdog calling System.exit(-8)).
            // Exit cleanly with code 0 immediately so browser launcher returns promptly.
            System.out.println("[MineWebLauncher] Main returned normally; exiting JVM (code 0)");
            Thread haltWatchdog = new Thread(() -> {
                try {
                    Thread.sleep(2000L);
                } catch (InterruptedException ignored) {
                    return;
                }
                Runtime.getRuntime().halt(0);
            }, "MineWeb-ExitWatchdog");
            haltWatchdog.setDaemon(true);
            haltWatchdog.start();
            System.exit(0);
        } catch (InvocationTargetException ite) {
            Throwable cause = ite.getTargetException();
            System.out.println("[MINEWEB_MAIN_CRASH]");
            printFullTrace(cause != null ? cause : ite);
            throw (cause != null ? cause : ite);
        } catch (Throwable t) {
            System.out.println("[MINEWEB_LAUNCHER_CRASH]");
            printFullTrace(t);
            throw t;
        }
    }

    private static void printFullTrace(Throwable t) {
        System.out.println("  class=" + t.getClass().getName() + " msg=" + t.getMessage() + " frames=" + t.getStackTrace().length);
        for (StackTraceElement ste : t.getStackTrace()) {
            System.out.println("    at " + ste);
        }
        StringWriter sw = new StringWriter();
        t.printStackTrace(new PrintWriter(sw));
        System.out.println(sw.toString());
        if (t.getCause() != null) {
            System.out.println("  CAUSED BY:");
            printFullTrace(t.getCause());
        }
    }
}
