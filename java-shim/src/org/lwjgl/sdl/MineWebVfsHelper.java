package org.lwjgl.sdl;

import java.io.IOException;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Processes browser File Manager requests against CheerpJ's live /files/.minecraft VFS
 * so uploads, downloads, screenshots, and resource packs stay 100% consistent with the JVM.
 */
final class MineWebVfsHelper {
    private static final Path ROOT = Paths.get("/files/.minecraft").toAbsolutePath().normalize();
    private static final int OP_LIST = 1;
    private static final int OP_READ = 2;
    private static final int OP_WRITE = 3;
    private static final int OP_DELETE = 4;
    private static final int OP_MKDIR = 5;

    private static final int[] META_BUF = new int[2];

    private MineWebVfsHelper() {}

    static synchronized void drainPending() {
        for (int i = 0; i < 8; i++) {
            META_BUF[0] = 0;
            META_BUF[1] = 0;
            if (!SdlBridge.pollVfsRequest(META_BUF)) {
                return;
            }
            int id = META_BUF[0];
            int op = META_BUF[1];
            String rawPath = SdlBridge.getVfsRequestPath();
            handleOp(id, op, rawPath);
        }
    }

    private static Path resolveSafe(String rawPath) throws IOException {
        if (rawPath == null || rawPath.isEmpty() || rawPath.equals("/") || rawPath.equals(".")) {
            return ROOT;
        }
        String trimmed = rawPath.trim();
        Path p;
        if (trimmed.startsWith("/files/.minecraft")) {
            p = Paths.get(trimmed).toAbsolutePath().normalize();
        } else {
            while (trimmed.startsWith("/")) {
                trimmed = trimmed.substring(1);
            }
            p = ROOT.resolve(trimmed).toAbsolutePath().normalize();
        }
        if (!p.startsWith(ROOT)) {
            throw new IOException("Access denied outside /files/.minecraft: " + rawPath);
        }
        return p;
    }

    private static void deleteRecursive(Path target) throws IOException {
        if (Files.isDirectory(target)) {
            try (DirectoryStream<Path> ds = Files.newDirectoryStream(target)) {
                for (Path child : ds) {
                    deleteRecursive(child);
                }
            }
        }
        Files.deleteIfExists(target);
    }

    private static void handleOp(int id, int op, String rawPath) {
        try {
            Path target = resolveSafe(rawPath);
            switch (op) {
                case OP_LIST -> {
                    if (!Files.exists(target)) {
                        Files.createDirectories(target);
                    }
                    if (!Files.isDirectory(target)) {
                        target = target.getParent();
                        if (target == null || !target.startsWith(ROOT)) {
                            target = ROOT;
                        }
                    }
                    record Entry(String name, boolean dir, long size, long mtime) {}
                    List<Entry> list = new ArrayList<>();
                    try (DirectoryStream<Path> ds = Files.newDirectoryStream(target)) {
                        for (Path child : ds) {
                            String name = child.getFileName() != null ? child.getFileName().toString() : "";
                            if (name.isEmpty()) continue;
                            boolean isDir = Files.isDirectory(child);
                            long size = 0L;
                            long mtime = 0L;
                            try {
                                if (!isDir) size = Files.size(child);
                                mtime = Files.getLastModifiedTime(child).toMillis();
                            } catch (Throwable ignored) {}
                            list.add(new Entry(name, isDir, size, mtime));
                        }
                    }
                    list.sort(Comparator.comparing((Entry e) -> !e.dir()).thenComparing(Entry::name, String.CASE_INSENSITIVE_ORDER));
                    StringBuilder sb = new StringBuilder();
                    sb.append(target.toString()).append('\n');
                    for (Entry e : list) {
                        sb.append(e.dir() ? 'D' : 'F')
                          .append('\t').append(e.name().replace('\t', ' ').replace('\n', ' '))
                          .append('\t').append(e.size())
                          .append('\t').append(e.mtime())
                          .append('\n');
                    }
                    SdlBridge.completeVfsRequest(id, true, sb.toString(), null);
                }
                case OP_READ -> {
                    if (!Files.isRegularFile(target)) {
                        SdlBridge.completeVfsRequest(id, false, "File not found: " + target, null);
                        return;
                    }
                    byte[] bytes = Files.readAllBytes(target);
                    SdlBridge.completeVfsRequest(id, true, target.getFileName().toString(), bytes);
                }
                case OP_WRITE -> {
                    byte[] bytes = SdlBridge.takeVfsRequestBytes();
                    if (bytes == null) bytes = new byte[0];
                    Path parent = target.getParent();
                    if (parent != null) {
                        Files.createDirectories(parent);
                    }
                    Files.write(target, bytes);
                    SdlBridge.completeVfsRequest(id, true, target.toString(), null);
                }
                case OP_DELETE -> {
                    if (target.equals(ROOT)) {
                        SdlBridge.completeVfsRequest(id, false, "Cannot delete .minecraft root", null);
                        return;
                    }
                    deleteRecursive(target);
                    SdlBridge.completeVfsRequest(id, true, target.toString(), null);
                }
                case OP_MKDIR -> {
                    Files.createDirectories(target);
                    SdlBridge.completeVfsRequest(id, true, target.toString(), null);
                }
                default -> SdlBridge.completeVfsRequest(id, false, "Unknown VFS op: " + op, null);
            }
        } catch (Throwable t) {
            SdlBridge.completeVfsRequest(id, false, t.getMessage() != null ? t.getMessage() : t.toString(), null);
        }
    }
}
