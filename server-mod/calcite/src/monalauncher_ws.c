/*
 * MonaLauncher WebSocket Bridge for Calcite (calcite_v1 native plugin)
 *
 * Bridges RFC 6455 Binary WebSocket connections (and optionally raw TCP) into
 * Calcite's standard Minecraft TCP listener, with optional reverse-proxy WSS
 * enforcement (trusted proxy IP allowlist, X-Forwarded-Proto: https, and
 * constant-time shared token header verification).
 *
 * Cross-platform C11 implementation (Linux, macOS, Windows; x64 & ARM64).
 */

#if !defined(_WIN32)
#define _POSIX_C_SOURCE 200809L
#else
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0600
#endif
#endif

#include "../include/calcite_v1.h"

#include <ctype.h>
#include <errno.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <direct.h>
#include <process.h>
#include <winsock2.h>
#include <ws2tcpip.h>
typedef SOCKET sock_t;
#define INVALID_SOCK INVALID_SOCKET
typedef CRITICAL_SECTION mutex_t;
typedef HANDLE thread_t;
#define SHUT_BOTH SD_BOTH
#else
#include <arpa/inet.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>
typedef int sock_t;
#define INVALID_SOCK (-1)
typedef pthread_mutex_t mutex_t;
typedef pthread_t thread_t;
#define SHUT_BOTH SHUT_RDWR
#endif

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

#define WS_MAGIC_GUID "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
#define MAX_HTTP_HEADER_BYTES (16 * 1024)
#define MAX_WS_FRAME_BYTES (4 * 1024 * 1024)
#define MAX_RX_BUFFER_BYTES (MAX_WS_FRAME_BYTES + 65536)
#define BACKEND_READ_CHUNK 65536
#define HANDSHAKE_TIMEOUT_MS 15000
#define BACKEND_CONNECT_TIMEOUT_MS 5000
#define SEND_TIMEOUT_MS 30000
#define MAX_CONNS 512

static const char DEFAULT_CONFIG_TOML[] =
    "# MonaLauncher WebSocket Bridge for Calcite\n"
    "#\n"
    "# Modes:\n"
    "# 1. Dedicated WebSocket port (default):\n"
    "#    Calcite listens on server.properties (e.g. 25565) for normal Java clients,\n"
    "#    and this plugin listens on listen_host:listen_port (e.g. 0.0.0.0:25566),\n"
    "#    bridging WebSocket (and optionally raw TCP) connections to Calcite.\n"
    "# 2. Same-port Java + WebSocket (or WSS-only reverse proxy):\n"
    "#    Set server-ip=127.0.0.1 and server-port=25566 in server.properties,\n"
    "#    and set listen_port = 25565, backend_port = 25566 here.\n"
    "\n"
    "# Address and port the WebSocket bridge listens on.\n"
    "listen_host = \"0.0.0.0\"\n"
    "listen_port = 25566\n"
    "\n"
    "# Calcite backend address and port to forward decoded Minecraft TCP streams to.\n"
    "# Leave backend_host empty and backend_port = 0 to auto-detect from server.properties.\n"
    "backend_host = \"\"\n"
    "backend_port = 0\n"
    "\n"
    "# Optional HTTP path filter (e.g. \"/mc-ws\"). Empty allows any path.\n"
    "path = \"\"\n"
    "\n"
    "# Optional comma-separated list of allowed Origin headers.\n"
    "# Empty or \"*\" allows any Origin.\n"
    "allowed_origins = \"\"\n"
    "\n"
    "# Allow normal Minecraft Java TCP clients on listen_port when traffic does not start with \"GET \".\n"
    "allow_raw_tcp = true\n"
    "\n"
    "# Strict reverse-proxy TLS termination mode:\n"
    "# When true, rejects raw TCP, plain HTTP, and requests without X-Forwarded-Proto: https.\n"
    "require_wss = false\n"
    "\n"
    "# Optional comma-separated list of trusted proxy source IPs (e.g. \"127.0.0.1,10.77.0.1\").\n"
    "# Empty allows any source IP.\n"
    "trusted_proxies = \"\"\n"
    "\n"
    "# Optional shared secret header checked on WebSocket upgrades.\n"
    "# Activated whenever wss_token is non-empty or wss_token_env points to a non-empty env var.\n"
    "wss_token_header = \"X-Proxy-Token\"\n"
    "wss_token = \"\"\n"
    "wss_token_env = \"\"\n";

/* -------------------------------------------------------------------------- */
/* Configuration & Global State                                               */
/* -------------------------------------------------------------------------- */

typedef struct {
    char listen_host[128];
    int listen_port;
    char backend_host[128];
    int backend_port;
    char path[256];
    char allowed_origins[1024];
    bool allow_raw_tcp;
    bool require_wss;
    char trusted_proxies[512];
    char wss_token_header[128];
    char wss_token[512];
    char wss_token_env[128];
} BridgeConfig;

typedef struct {
    bool in_use;
    sock_t client_fd;
    sock_t backend_fd;
} ConnSlot;

typedef struct {
    sock_t client_fd;
    int slot_index;
    char peer_ip[64];
} WorkerArgs;

static const CalciteHostV1* g_host = NULL;
static BridgeConfig g_cfg;

static atomic_int g_running = 0;
static atomic_int g_stop = 0;
static atomic_int g_active_workers = 0;

static mutex_t g_slots_mutex;
static bool g_mutex_initialized = false;
static ConnSlot g_slots[MAX_CONNS];

static sock_t g_listen_fd = INVALID_SOCK;
static bool g_accept_thread_started = false;
static thread_t g_accept_thread;
#if !defined(_WIN32)
static int g_wake_pipe[2] = {-1, -1};
#else
static bool g_wsa_initialized = false;
#endif

/* -------------------------------------------------------------------------- */
/* Platform Helpers                                                           */
/* -------------------------------------------------------------------------- */

static void mutex_init_once(void) {
    if (!g_mutex_initialized) {
#if defined(_WIN32)
        InitializeCriticalSection(&g_slots_mutex);
#else
        pthread_mutex_init(&g_slots_mutex, NULL);
#endif
        g_mutex_initialized = true;
    }
}

static void mutex_lock(mutex_t* m) {
#if defined(_WIN32)
    EnterCriticalSection(m);
#else
    pthread_mutex_lock(m);
#endif
}

static void mutex_unlock(mutex_t* m) {
#if defined(_WIN32)
    LeaveCriticalSection(m);
#else
    pthread_mutex_unlock(m);
#endif
}

static void sleep_ms(int ms) {
#if defined(_WIN32)
    Sleep((DWORD)ms);
#else
    struct timespec ts;
    ts.tv_sec = ms / 1000;
    ts.tv_nsec = (long)(ms % 1000) * 1000000L;
    nanosleep(&ts, NULL);
#endif
}

static int64_t monotonic_ms(void) {
#if defined(_WIN32)
    return (int64_t)GetTickCount64();
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + (int64_t)(ts.tv_nsec / 1000000L);
#endif
}

static void close_sock(sock_t fd) {
    if (fd == INVALID_SOCK) return;
#if defined(_WIN32)
    closesocket(fd);
#else
    close(fd);
#endif
}

static void configure_socket_flags(sock_t fd) {
    if (fd == INVALID_SOCK) return;
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, (const char*)&one, sizeof(one));
#if !defined(_WIN32)
    int flags = fcntl(fd, F_GETFD, 0);
    if (flags >= 0) {
        fcntl(fd, F_SETFD, flags | FD_CLOEXEC);
    }
#if defined(SO_NOSIGPIPE)
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one));
#endif
#endif
}

static void set_nonblocking(sock_t fd, bool nonblock) {
#if defined(_WIN32)
    u_long mode = nonblock ? 1UL : 0UL;
    ioctlsocket(fd, FIONBIO, &mode);
#else
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        if (nonblock) {
            fcntl(fd, F_SETFL, flags | O_NONBLOCK);
        } else {
            fcntl(fd, F_SETFL, flags & ~O_NONBLOCK);
        }
    }
#endif
}

static int sock_last_err(void) {
#if defined(_WIN32)
    return WSAGetLastError();
#else
    return errno;
#endif
}

static bool is_would_block(int err) {
#if defined(_WIN32)
    return err == WSAEWOULDBLOCK || err == WSAEINPROGRESS;
#else
    return err == EAGAIN || err == EWOULDBLOCK || err == EINPROGRESS;
#endif
}

static bool is_eintr(int err) {
#if defined(_WIN32)
    return err == WSAEINTR;
#else
    return err == EINTR;
#endif
}

static bool is_addr_in_use(int err) {
#if defined(_WIN32)
    return err == WSAEADDRINUSE;
#else
    return err == EADDRINUSE;
#endif
}

static int poll_sockets(struct pollfd* fds, unsigned int nfds, int timeout_ms) {
#if defined(_WIN32)
    return WSAPoll(fds, (ULONG)nfds, timeout_ms);
#else
    return poll(fds, (nfds_t)nfds, timeout_ms);
#endif
}

static int sock_send_once(sock_t fd, const uint8_t* data, size_t len) {
    int flags = 0;
#if defined(MSG_NOSIGNAL)
    flags |= MSG_NOSIGNAL;
#endif
#if defined(_WIN32)
    int chunk = len > 65536 ? 65536 : (int)len;
    return send(fd, (const char*)data, chunk, flags);
#else
    size_t chunk = len > 65536 ? 65536 : len;
    return (int)send(fd, (const void*)data, chunk, flags);
#endif
}

static int sock_recv_once(sock_t fd, uint8_t* buf, size_t cap) {
#if defined(_WIN32)
    int chunk = cap > 65536 ? 65536 : (int)cap;
    return recv(fd, (char*)buf, chunk, 0);
#else
    size_t chunk = cap > 65536 ? 65536 : cap;
    return (int)recv(fd, (void*)buf, chunk, 0);
#endif
}

/* Reliable non-blocking/timeout-bounded send_all that aborts promptly on g_stop. */
static bool send_all(sock_t fd, const uint8_t* data, size_t len) {
    size_t sent = 0;
    int64_t last_progress = monotonic_ms();
    while (sent < len) {
        if (atomic_load(&g_stop)) return false;
        int n = sock_send_once(fd, data + sent, len - sent);
        if (n > 0) {
            sent += (size_t)n;
            last_progress = monotonic_ms();
            continue;
        }
        if (n == 0) return false;
        int err = sock_last_err();
        if (is_eintr(err)) continue;
        if (!is_would_block(err)) return false;

        if (monotonic_ms() - last_progress > SEND_TIMEOUT_MS) return false;

        struct pollfd pfd;
        memset(&pfd, 0, sizeof(pfd));
        pfd.fd = fd;
        pfd.events = POLLOUT;
        int pr = poll_sockets(&pfd, 1, 250);
        if (pr < 0) {
            if (is_eintr(sock_last_err())) continue;
            return false;
        }
        if (pr > 0 && (pfd.revents & (POLLERR | POLLHUP | POLLNVAL))) {
            return false;
        }
    }
    return true;
}

/* -------------------------------------------------------------------------- */
/* Calcite Host Table Wrappers                                                */
/* -------------------------------------------------------------------------- */

static void host_log(uint64_t ctx, uint32_t level, const char* msg) {
    if (g_host == NULL || msg == NULL) return;
    if (g_host->fn_count > 4u &&
        (size_t)g_host->struct_size >= offsetof(CalciteHostV1, log) + sizeof(g_host->log) &&
        g_host->log != NULL) {
        g_host->log(g_host->host, ctx, level, (const uint8_t*)msg, strlen(msg));
    }
}

static int32_t host_config_write_default(uint64_t ctx, const char* toml) {
    if (g_host == NULL || toml == NULL) return CALCITE_V1_STATUS_UNSUPPORTED;
    if (g_host->fn_count > 89u &&
        (size_t)g_host->struct_size >=
            offsetof(CalciteHostV1, config_write_default) + sizeof(g_host->config_write_default) &&
        g_host->config_write_default != NULL) {
        return g_host->config_write_default(g_host->host, ctx, (const uint8_t*)toml, strlen(toml));
    }
    return CALCITE_V1_STATUS_UNSUPPORTED;
}

static char* host_config_read_alloc(uint64_t ctx) {
    if (g_host == NULL) return NULL;
    if (g_host->fn_count <= 88u ||
        (size_t)g_host->struct_size < offsetof(CalciteHostV1, config_read) + sizeof(g_host->config_read) ||
        g_host->config_read == NULL) {
        return NULL;
    }

    size_t cap = 16384;
    uint8_t* buf = (uint8_t*)malloc(cap + 1);
    if (buf == NULL) return NULL;

    int32_t ret = g_host->config_read(g_host->host, ctx, buf, cap);
    if (ret < 0) {
        free(buf);
        return NULL;
    }
    if ((size_t)ret <= cap) {
        buf[ret] = '\0';
        return (char*)buf;
    }

    /* Host kept the oversized result for take_result. */
    free(buf);
    if (g_host->fn_count <= 135u ||
        (size_t)g_host->struct_size < offsetof(CalciteHostV1, take_result) + sizeof(g_host->take_result) ||
        g_host->take_result == NULL) {
        return NULL;
    }
    size_t needed = (size_t)ret;
    buf = (uint8_t*)malloc(needed + 1);
    if (buf == NULL) return NULL;
    int32_t ret2 = g_host->take_result(g_host->host, ctx, buf, needed);
    if (ret2 < 0 || (size_t)ret2 > needed) {
        free(buf);
        return NULL;
    }
    buf[ret2] = '\0';
    return (char*)buf;
}

/* -------------------------------------------------------------------------- */
/* String / Crypto / Encoding Helpers                                         */
/* -------------------------------------------------------------------------- */

static int ascii_tolower(int c) {
    return (c >= 'A' && c <= 'Z') ? (c - 'A' + 'a') : c;
}

static bool ascii_ieq(const char* a, const char* b) {
    if (a == NULL || b == NULL) return false;
    while (*a && *b) {
        if (ascii_tolower((unsigned char)*a) != ascii_tolower((unsigned char)*b)) return false;
        a++;
        b++;
    }
    return *a == '\0' && *b == '\0';
}

static bool ascii_ieq_n(const char* a, size_t alen, const char* b) {
    size_t blen = strlen(b);
    if (alen != blen) return false;
    for (size_t i = 0; i < alen; i++) {
        if (ascii_tolower((unsigned char)a[i]) != ascii_tolower((unsigned char)b[i])) return false;
    }
    return true;
}

static bool ct_equals(const char* a, const char* b) {
    if (a == NULL || b == NULL) return false;
    size_t alen = strlen(a);
    size_t blen = strlen(b);
    size_t max_len = alen > blen ? alen : blen;
    volatile uint8_t diff = (alen == blen) ? 0u : 1u;
    for (size_t i = 0; i < max_len; i++) {
        uint8_t ca = i < alen ? (uint8_t)a[i] : 0u;
        uint8_t cb = i < blen ? (uint8_t)b[i] : 0u;
        diff |= (uint8_t)(ca ^ cb);
    }
    return diff == 0u;
}

static void trim_inplace(char* s) {
    if (s == NULL) return;
    char* p = s;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') p++;
    size_t len = strlen(p);
    while (len > 0 && (p[len - 1] == ' ' || p[len - 1] == '\t' || p[len - 1] == '\r' || p[len - 1] == '\n')) {
        len--;
    }
    if (p != s && len > 0) {
        memmove(s, p, len);
    }
    s[len] = '\0';
}

static void copy_str(char* dst, size_t dst_cap, const char* src) {
    if (dst_cap == 0) return;
    if (src == NULL) {
        dst[0] = '\0';
        return;
    }
    size_t n = strlen(src);
    if (n >= dst_cap) n = dst_cap - 1;
    memcpy(dst, src, n);
    dst[n] = '\0';
}

static void append_header_value(char* dst, size_t dst_cap, const char* val, size_t val_len) {
    if (dst_cap == 0 || val_len == 0) return;
    size_t cur = strlen(dst);
    if (cur > 0 && cur + 2 < dst_cap) {
        dst[cur++] = ',';
        dst[cur++] = ' ';
        dst[cur] = '\0';
    }
    size_t avail = dst_cap - 1 - cur;
    if (val_len > avail) val_len = avail;
    if (val_len > 0) {
        memcpy(dst + cur, val, val_len);
        dst[cur + val_len] = '\0';
    }
}

static bool header_contains_token(const char* value, const char* token) {
    if (value == NULL || token == NULL || *value == '\0') return false;
    const char* p = value;
    while (*p) {
        while (*p == ',' || *p == ' ' || *p == '\t') p++;
        const char* start = p;
        while (*p && *p != ',') p++;
        const char* end = p;
        while (end > start && (end[-1] == ' ' || end[-1] == '\t')) end--;
        if (end > start && ascii_ieq_n(start, (size_t)(end - start), token)) {
            return true;
        }
        if (*p == ',') p++;
    }
    return false;
}

static void normalize_ip(const char* ip, char* out, size_t out_cap) {
    char tmp[128];
    copy_str(tmp, sizeof(tmp), ip);
    trim_inplace(tmp);
    if (strlen(tmp) > 7 && ascii_ieq_n(tmp, 7, "::ffff:")) {
        copy_str(out, out_cap, tmp + 7);
    } else {
        copy_str(out, out_cap, tmp);
    }
}

static bool is_trusted_proxy(const char* peer_ip, const char* trusted_csv) {
    if (trusted_csv == NULL || *trusted_csv == '\0') return true;
    char norm_peer[64];
    normalize_ip(peer_ip, norm_peer, sizeof(norm_peer));

    const char* p = trusted_csv;
    while (*p) {
        while (*p == ',' || *p == ' ' || *p == '\t') p++;
        const char* start = p;
        while (*p && *p != ',') p++;
        const char* end = p;
        while (end > start && (end[-1] == ' ' || end[-1] == '\t')) end--;
        if (end > start) {
            char entry[64];
            size_t n = (size_t)(end - start);
            if (n >= sizeof(entry)) n = sizeof(entry) - 1;
            memcpy(entry, start, n);
            entry[n] = '\0';
            char norm_entry[64];
            normalize_ip(entry, norm_entry, sizeof(norm_entry));
            if (norm_entry[0] != '\0' && ascii_ieq(norm_entry, norm_peer)) {
                return true;
            }
        }
        if (*p == ',') p++;
    }
    return false;
}

static bool is_origin_allowed(const char* origin, const char* allowed_csv) {
    if (allowed_csv == NULL || *allowed_csv == '\0') return true;
    char norm_origin[512];
    copy_str(norm_origin, sizeof(norm_origin), origin ? origin : "");
    trim_inplace(norm_origin);

    const char* p = allowed_csv;
    while (*p) {
        while (*p == ',' || *p == ' ' || *p == '\t') p++;
        const char* start = p;
        while (*p && *p != ',') p++;
        const char* end = p;
        while (end > start && (end[-1] == ' ' || end[-1] == '\t')) end--;
        if (end > start) {
            size_t n = (size_t)(end - start);
            if ((n == 1 && start[0] == '*') || ascii_ieq_n(start, n, norm_origin)) {
                return true;
            }
        }
        if (*p == ',') p++;
    }
    return false;
}

/* SHA-1 (RFC 3174) for RFC 6455 Sec-WebSocket-Accept */
static uint32_t rol32(uint32_t v, unsigned int n) {
    return (v << n) | (v >> (32u - n));
}

static void sha1_transform(uint32_t state[5], const uint8_t block[64]) {
    uint32_t w[80];
    for (int i = 0; i < 16; i++) {
        w[i] = ((uint32_t)block[i * 4] << 24) |
               ((uint32_t)block[i * 4 + 1] << 16) |
               ((uint32_t)block[i * 4 + 2] << 8) |
               (uint32_t)block[i * 4 + 3];
    }
    for (int i = 16; i < 80; i++) {
        w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    uint32_t a = state[0], b = state[1], c = state[2], d = state[3], e = state[4];
    for (int i = 0; i < 80; i++) {
        uint32_t f, k;
        if (i < 20) {
            f = (b & c) | ((~b) & d);
            k = 0x5A827999u;
        } else if (i < 40) {
            f = b ^ c ^ d;
            k = 0x6ED9EBA1u;
        } else if (i < 60) {
            f = (b & c) | (b & d) | (c & d);
            k = 0x8F1BBCDCu;
        } else {
            f = b ^ c ^ d;
            k = 0xCA62C1D6u;
        }
        uint32_t temp = rol32(a, 5) + f + e + k + w[i];
        e = d;
        d = c;
        c = rol32(b, 30);
        b = a;
        a = temp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;
    state[4] += e;
}

static void sha1_digest(const uint8_t* data, size_t len, uint8_t out[20]) {
    uint32_t state[5] = {
        0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u
    };
    size_t offset = 0;
    while (offset + 64 <= len) {
        sha1_transform(state, data + offset);
        offset += 64;
    }

    uint8_t tail[128];
    memset(tail, 0, sizeof(tail));
    size_t rem = len - offset;
    if (rem > 0) memcpy(tail, data + offset, rem);
    tail[rem] = 0x80u;
    size_t total_blocks = (rem + 1 + 8 <= 64) ? 1 : 2;
    uint64_t bit_len = (uint64_t)len * 8u;
    size_t len_pos = total_blocks * 64 - 8;
    for (int i = 0; i < 8; i++) {
        tail[len_pos + (size_t)i] = (uint8_t)(bit_len >> (56 - i * 8));
    }
    sha1_transform(state, tail);
    if (total_blocks == 2) {
        sha1_transform(state, tail + 64);
    }

    for (int i = 0; i < 5; i++) {
        out[i * 4]     = (uint8_t)(state[i] >> 24);
        out[i * 4 + 1] = (uint8_t)(state[i] >> 16);
        out[i * 4 + 2] = (uint8_t)(state[i] >> 8);
        out[i * 4 + 3] = (uint8_t)(state[i]);
    }
}

static void base64_encode(const uint8_t* in, size_t len, char* out) {
    static const char tbl[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t j = 0;
    for (size_t i = 0; i < len; i += 3) {
        uint32_t v = ((uint32_t)in[i]) << 16;
        if (i + 1 < len) v |= ((uint32_t)in[i + 1]) << 8;
        if (i + 2 < len) v |= (uint32_t)in[i + 2];
        out[j++] = tbl[(v >> 18) & 0x3Fu];
        out[j++] = tbl[(v >> 12) & 0x3Fu];
        out[j++] = (i + 1 < len) ? tbl[(v >> 6) & 0x3Fu] : '=';
        out[j++] = (i + 2 < len) ? tbl[v & 0x3Fu] : '=';
    }
    out[j] = '\0';
}

/* -------------------------------------------------------------------------- */
/* Configuration Loading (TOML + server.properties + env overrides)           */
/* -------------------------------------------------------------------------- */

static void parse_toml_value_str(const char* raw, char* out, size_t out_cap) {
    if (out_cap == 0) return;
    while (*raw == ' ' || *raw == '\t') raw++;
    if (*raw == '"' || *raw == '\'') {
        char quote = *raw++;
        size_t j = 0;
        while (*raw && *raw != quote && j + 1 < out_cap) {
            if (quote == '"' && *raw == '\\' && raw[1] != '\0') {
                raw++;
                if (*raw == 'n') out[j++] = '\n';
                else if (*raw == 'r') out[j++] = '\r';
                else if (*raw == 't') out[j++] = '\t';
                else out[j++] = *raw;
                raw++;
            } else {
                out[j++] = *raw++;
            }
        }
        out[j] = '\0';
        return;
    }
    /* Unquoted fallback: copy until # or newline */
    size_t j = 0;
    while (*raw && *raw != '#' && *raw != '\r' && *raw != '\n' && j + 1 < out_cap) {
        out[j++] = *raw++;
    }
    out[j] = '\0';
    trim_inplace(out);
}

static bool parse_bool_str(const char* s, bool fallback) {
    char tmp[32];
    copy_str(tmp, sizeof(tmp), s);
    trim_inplace(tmp);
    if (ascii_ieq(tmp, "true") || strcmp(tmp, "1") == 0 || ascii_ieq(tmp, "yes")) return true;
    if (ascii_ieq(tmp, "false") || strcmp(tmp, "0") == 0 || ascii_ieq(tmp, "no")) return false;
    return fallback;
}

static void parse_config_toml(const char* text, BridgeConfig* cfg) {
    if (text == NULL) return;
    const char* p = text;
    while (*p) {
        const char* line_start = p;
        while (*p && *p != '\n') p++;
        const char* line_end = p;
        if (*p == '\n') p++;

        while (line_start < line_end && (*line_start == ' ' || *line_start == '\t' || *line_start == '\r')) {
            line_start++;
        }
        if (line_start >= line_end || *line_start == '#' || *line_start == '[') continue;

        const char* eq = NULL;
        for (const char* q = line_start; q < line_end; q++) {
            if (*q == '=') {
                eq = q;
                break;
            }
        }
        if (eq == NULL) continue;

        char key[64];
        size_t klen = (size_t)(eq - line_start);
        if (klen >= sizeof(key)) klen = sizeof(key) - 1;
        memcpy(key, line_start, klen);
        key[klen] = '\0';
        trim_inplace(key);

        char val_raw[1024];
        size_t vlen = (size_t)(line_end - (eq + 1));
        if (vlen >= sizeof(val_raw)) vlen = sizeof(val_raw) - 1;
        memcpy(val_raw, eq + 1, vlen);
        val_raw[vlen] = '\0';

        char val[1024];
        parse_toml_value_str(val_raw, val, sizeof(val));

        if (strcmp(key, "listen_host") == 0) {
            copy_str(cfg->listen_host, sizeof(cfg->listen_host), val);
        } else if (strcmp(key, "listen_port") == 0) {
            int port = atoi(val);
            if (port > 0 && port <= 65535) cfg->listen_port = port;
        } else if (strcmp(key, "backend_host") == 0) {
            copy_str(cfg->backend_host, sizeof(cfg->backend_host), val);
        } else if (strcmp(key, "backend_port") == 0) {
            int port = atoi(val);
            if (port >= 0 && port <= 65535) cfg->backend_port = port;
        } else if (strcmp(key, "path") == 0) {
            copy_str(cfg->path, sizeof(cfg->path), val);
        } else if (strcmp(key, "allowed_origins") == 0) {
            copy_str(cfg->allowed_origins, sizeof(cfg->allowed_origins), val);
        } else if (strcmp(key, "allow_raw_tcp") == 0) {
            cfg->allow_raw_tcp = parse_bool_str(val, cfg->allow_raw_tcp);
        } else if (strcmp(key, "require_wss") == 0) {
            cfg->require_wss = parse_bool_str(val, cfg->require_wss);
        } else if (strcmp(key, "trusted_proxies") == 0) {
            copy_str(cfg->trusted_proxies, sizeof(cfg->trusted_proxies), val);
        } else if (strcmp(key, "wss_token_header") == 0) {
            copy_str(cfg->wss_token_header, sizeof(cfg->wss_token_header), val);
        } else if (strcmp(key, "wss_token") == 0) {
            copy_str(cfg->wss_token, sizeof(cfg->wss_token), val);
        } else if (strcmp(key, "wss_token_env") == 0) {
            copy_str(cfg->wss_token_env, sizeof(cfg->wss_token_env), val);
        }
    }
}

static char* read_file_alloc(const char* path) {
    FILE* fp = fopen(path, "rb");
    if (fp == NULL) return NULL;
    if (fseek(fp, 0, SEEK_END) != 0) {
        fclose(fp);
        return NULL;
    }
    long sz = ftell(fp);
    if (sz < 0 || sz > 1024 * 1024) {
        fclose(fp);
        return NULL;
    }
    if (fseek(fp, 0, SEEK_SET) != 0) {
        fclose(fp);
        return NULL;
    }
    char* buf = (char*)malloc((size_t)sz + 1);
    if (buf == NULL) {
        fclose(fp);
        return NULL;
    }
    size_t got = sz > 0 ? fread(buf, 1, (size_t)sz, fp) : 0;
    fclose(fp);
    buf[got] = '\0';
    return buf;
}

static void make_dir_ignore_exists(const char* path) {
#if defined(_WIN32)
    (void)_mkdir(path);
#else
    (void)mkdir(path, 0755);
#endif
}

static char* load_or_create_config_alloc(uint64_t ctx) {
    static const char* CFG_DIR_PARENT = "plugins";
    static const char* CFG_DIR = "plugins/monalauncher-ws";
    static const char* CFG_FILE = "plugins/monalauncher-ws/config.toml";

    /* Prefer Calcite's host config API when implemented by the host. */
    int32_t wr = host_config_write_default(ctx, DEFAULT_CONFIG_TOML);
    if (wr == CALCITE_V1_STATUS_OK) {
        char* text = host_config_read_alloc(ctx);
        if (text != NULL) return text;
    }

    /* Fallback to direct file I/O for Calcite nightlies where host config slots are not wired yet. */
    char* existing = read_file_alloc(CFG_FILE);
    if (existing != NULL) return existing;

    make_dir_ignore_exists(CFG_DIR_PARENT);
    make_dir_ignore_exists(CFG_DIR);
    FILE* fp = fopen(CFG_FILE, "wb");
    if (fp != NULL) {
        (void)fwrite(DEFAULT_CONFIG_TOML, 1, strlen(DEFAULT_CONFIG_TOML), fp);
        fclose(fp);
    }
    return read_file_alloc(CFG_FILE);
}

static void detect_server_properties(char* out_ip, size_t ip_cap, int* out_port) {
    *out_port = 25565;
    if (out_ip && ip_cap > 0) out_ip[0] = '\0';

    FILE* fp = fopen("server.properties", "r");
    if (fp == NULL) return;

    char line[512];
    while (fgets(line, sizeof(line), fp) != NULL) {
        trim_inplace(line);
        if (line[0] == '\0' || line[0] == '#' || line[0] == '!') continue;
        char* eq = strchr(line, '=');
        if (eq == NULL) continue;
        *eq = '\0';
        char* k = line;
        char* v = eq + 1;
        trim_inplace(k);
        trim_inplace(v);
        if (strcmp(k, "server-port") == 0) {
            int p = atoi(v);
            if (p > 0 && p <= 65535) *out_port = p;
        } else if (strcmp(k, "server-ip") == 0 && out_ip != NULL) {
            copy_str(out_ip, ip_cap, v);
        }
    }
    fclose(fp);
}

static void apply_env_overrides(BridgeConfig* cfg) {
    const char* v;
    if ((v = getenv("MONA_WS_LISTEN_HOST")) != NULL && *v != '\0') {
        copy_str(cfg->listen_host, sizeof(cfg->listen_host), v);
    }
    if ((v = getenv("MONA_WS_LISTEN_PORT")) != NULL && *v != '\0') {
        int p = atoi(v);
        if (p > 0 && p <= 65535) cfg->listen_port = p;
    }
    if ((v = getenv("MONA_WS_BACKEND_HOST")) != NULL && *v != '\0') {
        copy_str(cfg->backend_host, sizeof(cfg->backend_host), v);
    }
    if ((v = getenv("MONA_WS_BACKEND_PORT")) != NULL && *v != '\0') {
        int p = atoi(v);
        if (p >= 0 && p <= 65535) cfg->backend_port = p;
    }
    if ((v = getenv("MONA_WS_PATH")) != NULL) {
        copy_str(cfg->path, sizeof(cfg->path), v);
    }
    if ((v = getenv("MONA_WS_ALLOWED_ORIGINS")) != NULL) {
        copy_str(cfg->allowed_origins, sizeof(cfg->allowed_origins), v);
    }
    if ((v = getenv("MONA_WS_ALLOW_RAW_TCP")) != NULL && *v != '\0') {
        cfg->allow_raw_tcp = parse_bool_str(v, cfg->allow_raw_tcp);
    }
    if ((v = getenv("MONA_WS_REQUIRE_WSS")) != NULL && *v != '\0') {
        cfg->require_wss = parse_bool_str(v, cfg->require_wss);
    }
    if ((v = getenv("MONA_WS_TRUSTED_PROXIES")) != NULL) {
        copy_str(cfg->trusted_proxies, sizeof(cfg->trusted_proxies), v);
    }
    if ((v = getenv("MONA_WS_TOKEN_HEADER")) != NULL && *v != '\0') {
        copy_str(cfg->wss_token_header, sizeof(cfg->wss_token_header), v);
    }
    if ((v = getenv("MONA_WS_TOKEN")) != NULL && *v != '\0') {
        copy_str(cfg->wss_token, sizeof(cfg->wss_token), v);
    }
    if (cfg->wss_token[0] == '\0' && cfg->wss_token_env[0] != '\0') {
        v = getenv(cfg->wss_token_env);
        if (v != NULL && *v != '\0') {
            copy_str(cfg->wss_token, sizeof(cfg->wss_token), v);
            trim_inplace(cfg->wss_token);
        }
    }
}

static bool is_wildcard_host(const char* h) {
    return h == NULL || h[0] == '\0' || strcmp(h, "0.0.0.0") == 0 || strcmp(h, "::") == 0 || strcmp(h, "*") == 0;
}

/* -------------------------------------------------------------------------- */
/* Connection Slot Registry (for prompt clean shutdown)                       */
/* -------------------------------------------------------------------------- */

static int slot_acquire(sock_t client_fd) {
    mutex_lock(&g_slots_mutex);
    int idx = -1;
    for (int i = 0; i < MAX_CONNS; i++) {
        if (!g_slots[i].in_use) {
            g_slots[i].in_use = true;
            g_slots[i].client_fd = client_fd;
            g_slots[i].backend_fd = INVALID_SOCK;
            idx = i;
            break;
        }
    }
    mutex_unlock(&g_slots_mutex);
    return idx;
}

static void slot_set_backend(int idx, sock_t backend_fd) {
    if (idx < 0 || idx >= MAX_CONNS) return;
    mutex_lock(&g_slots_mutex);
    if (g_slots[idx].in_use) {
        g_slots[idx].backend_fd = backend_fd;
    }
    mutex_unlock(&g_slots_mutex);
}

static void slot_release(int idx) {
    if (idx < 0 || idx >= MAX_CONNS) return;
    mutex_lock(&g_slots_mutex);
    g_slots[idx].in_use = false;
    g_slots[idx].client_fd = INVALID_SOCK;
    g_slots[idx].backend_fd = INVALID_SOCK;
    mutex_unlock(&g_slots_mutex);
}

static void shutdown_all_active_slots(void) {
    mutex_lock(&g_slots_mutex);
    for (int i = 0; i < MAX_CONNS; i++) {
        if (g_slots[i].in_use) {
            if (g_slots[i].client_fd != INVALID_SOCK) {
                shutdown(g_slots[i].client_fd, SHUT_BOTH);
            }
            if (g_slots[i].backend_fd != INVALID_SOCK) {
                shutdown(g_slots[i].backend_fd, SHUT_BOTH);
            }
        }
    }
    mutex_unlock(&g_slots_mutex);
}

/* -------------------------------------------------------------------------- */
/* Socket Listen & Connect                                                    */
/* -------------------------------------------------------------------------- */

static sock_t open_listen_socket(const char* host, int port, int* out_err) {
    if (out_err) *out_err = 0;
    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    hints.ai_flags = AI_PASSIVE;
    hints.ai_family = AF_UNSPEC;

    const char* bind_host = (host == NULL || host[0] == '\0' || strcmp(host, "*") == 0) ? "0.0.0.0" : host;
    char port_str[16];
    snprintf(port_str, sizeof(port_str), "%d", port);

    struct addrinfo* res = NULL;
    int gai = getaddrinfo(bind_host, port_str, &hints, &res);
    if (gai != 0 || res == NULL) {
        if (out_err) *out_err = EADDRNOTAVAIL;
        return INVALID_SOCK;
    }

    sock_t fd = INVALID_SOCK;
    int last_err = 0;
    for (struct addrinfo* ai = res; ai != NULL; ai = ai->ai_next) {
        sock_t s = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == INVALID_SOCK) {
            last_err = sock_last_err();
            continue;
        }
        int one = 1;
        setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char*)&one, sizeof(one));
        if (ai->ai_family == AF_INET6 && strcmp(bind_host, "::") == 0) {
            int zero = 0;
            setsockopt(s, IPPROTO_IPV6, IPV6_V6ONLY, (const char*)&zero, sizeof(zero));
        }
        configure_socket_flags(s);

        if (bind(s, ai->ai_addr, (int)ai->ai_addrlen) == 0 && listen(s, 128) == 0) {
            set_nonblocking(s, true);
            fd = s;
            break;
        }
        last_err = sock_last_err();
        close_sock(s);
    }

    freeaddrinfo(res);
    if (fd == INVALID_SOCK && out_err) *out_err = last_err;
    return fd;
}

static sock_t connect_backend(const char* host, int port) {
    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;
    hints.ai_family = AF_UNSPEC;

    const char* target_host = is_wildcard_host(host) ? "127.0.0.1" : host;
    char port_str[16];
    snprintf(port_str, sizeof(port_str), "%d", port);

    struct addrinfo* res = NULL;
    if (getaddrinfo(target_host, port_str, &hints, &res) != 0 || res == NULL) {
        return INVALID_SOCK;
    }

    sock_t fd = INVALID_SOCK;
    for (struct addrinfo* ai = res; ai != NULL; ai = ai->ai_next) {
        if (atomic_load(&g_stop)) break;
        sock_t s = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (s == INVALID_SOCK) continue;
        configure_socket_flags(s);
        set_nonblocking(s, true);

        int rc = connect(s, ai->ai_addr, (int)ai->ai_addrlen);
        if (rc == 0) {
            fd = s;
            break;
        }
        int err = sock_last_err();
        if (is_would_block(err)) {
            int64_t deadline = monotonic_ms() + BACKEND_CONNECT_TIMEOUT_MS;
            bool connected = false;
            while (!atomic_load(&g_stop)) {
                int64_t rem = deadline - monotonic_ms();
                if (rem <= 0) break;
                int wait = rem > 200 ? 200 : (int)rem;
                struct pollfd pfd;
                memset(&pfd, 0, sizeof(pfd));
                pfd.fd = s;
                pfd.events = POLLOUT;
                int pr = poll_sockets(&pfd, 1, wait);
                if (pr > 0) {
                    int so_err = 0;
                    socklen_t so_len = (socklen_t)sizeof(so_err);
                    if (getsockopt(s, SOL_SOCKET, SO_ERROR, (char*)&so_err, &so_len) == 0 && so_err == 0) {
                        connected = true;
                    }
                    break;
                }
                if (pr < 0 && !is_eintr(sock_last_err())) break;
            }
            if (connected) {
                fd = s;
                break;
            }
        }
        close_sock(s);
    }

    freeaddrinfo(res);
    return fd;
}

/* -------------------------------------------------------------------------- */
/* Growable RX Buffer                                                         */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint8_t* data;
    size_t pos;
    size_t len;
    size_t cap;
} RxBuf;

static bool rx_init(RxBuf* b, size_t initial_cap) {
    b->data = (uint8_t*)malloc(initial_cap);
    if (b->data == NULL) return false;
    b->pos = 0;
    b->len = 0;
    b->cap = initial_cap;
    return true;
}

static void rx_free(RxBuf* b) {
    free(b->data);
    b->data = NULL;
    b->pos = b->len = b->cap = 0;
}

static size_t rx_readable(const RxBuf* b) {
    return b->len - b->pos;
}

static void rx_compact(RxBuf* b) {
    if (b->pos == 0) return;
    size_t rem = b->len - b->pos;
    if (rem > 0) {
        memmove(b->data, b->data + b->pos, rem);
    }
    b->pos = 0;
    b->len = rem;
}

static bool rx_ensure_write(RxBuf* b, size_t need) {
    if (b->cap - b->len >= need) return true;
    rx_compact(b);
    if (b->cap - b->len >= need) return true;

    size_t new_cap = b->cap ? b->cap : 8192;
    while (new_cap - b->len < need) {
        if (new_cap >= MAX_RX_BUFFER_BYTES) return false;
        new_cap *= 2;
        if (new_cap > MAX_RX_BUFFER_BYTES) new_cap = MAX_RX_BUFFER_BYTES;
    }
    uint8_t* p = (uint8_t*)realloc(b->data, new_cap);
    if (p == NULL) return false;
    b->data = p;
    b->cap = new_cap;
    return true;
}

/* -------------------------------------------------------------------------- */
/* HTTP & RFC 6455 Framing Helpers                                            */
/* -------------------------------------------------------------------------- */

static void send_http_text(sock_t fd, int code, const char* reason, const char* body) {
    size_t body_len = strlen(body);
    char resp[1024];
    int n = snprintf(resp, sizeof(resp),
                     "HTTP/1.1 %d %s\r\n"
                     "Content-Type: text/plain; charset=utf-8\r\n"
                     "Content-Length: %zu\r\n"
                     "Connection: close\r\n\r\n"
                     "%s",
                     code, reason, body_len, body);
    if (n > 0 && (size_t)n < sizeof(resp)) {
        send_all(fd, (const uint8_t*)resp, (size_t)n);
    }
}

static bool send_ws_frame_buf(sock_t fd, uint8_t opcode, uint8_t* buf_with_10_prefix, size_t len) {
    size_t hdr_len = len < 126 ? 2u : (len <= 0xFFFFu ? 4u : 10u);
    uint8_t* frame = buf_with_10_prefix + (10u - hdr_len);
    frame[0] = (uint8_t)(0x80u | (opcode & 0x0Fu));
    if (len < 126) {
        frame[1] = (uint8_t)len;
    } else if (len <= 0xFFFFu) {
        frame[1] = 126u;
        frame[2] = (uint8_t)((len >> 8) & 0xFFu);
        frame[3] = (uint8_t)(len & 0xFFu);
    } else {
        uint64_t l64 = (uint64_t)len;
        frame[1] = 127u;
        for (int i = 0; i < 8; i++) {
            frame[2 + i] = (uint8_t)((l64 >> (56 - i * 8)) & 0xFFu);
        }
    }
    return send_all(fd, frame, hdr_len + len);
}

static bool send_ws_frame(sock_t fd, uint8_t opcode, const uint8_t* payload, size_t len) {
    if (len <= 125u) {
        uint8_t small[10 + 125];
        if (len > 0) memcpy(small + 10, payload, len);
        return send_ws_frame_buf(fd, opcode, small, len);
    }
    uint8_t hdr[10];
    size_t hdr_len = 0;
    hdr[0] = (uint8_t)(0x80u | (opcode & 0x0Fu));
    if (len <= 0xFFFFu) {
        hdr[1] = 126u;
        hdr[2] = (uint8_t)((len >> 8) & 0xFFu);
        hdr[3] = (uint8_t)(len & 0xFFu);
        hdr_len = 4;
    } else {
        uint64_t l64 = (uint64_t)len;
        hdr[1] = 127u;
        for (int i = 0; i < 8; i++) {
            hdr[2 + i] = (uint8_t)((l64 >> (56 - i * 8)) & 0xFFu);
        }
        hdr_len = 10;
    }
    if (!send_all(fd, hdr, hdr_len)) return false;
    if (len > 0 && !send_all(fd, payload, len)) return false;
    return true;
}

static void send_ws_close(sock_t fd, uint16_t code, bool* close_sent) {
    if (*close_sent) return;
    *close_sent = true;
    uint8_t payload[2];
    payload[0] = (uint8_t)((code >> 8) & 0xFFu);
    payload[1] = (uint8_t)(code & 0xFFu);
    send_ws_frame(fd, 0x08u, payload, 2);
}

static ptrdiff_t find_header_end(const uint8_t* buf, size_t len) {
    if (len < 4) return -1;
    for (size_t i = 0; i + 3 < len; i++) {
        if (buf[i] == '\r' && buf[i + 1] == '\n' && buf[i + 2] == '\r' && buf[i + 3] == '\n') {
            return (ptrdiff_t)i;
        }
    }
    return -1;
}

/* -------------------------------------------------------------------------- */
/* Per-Connection Pumps (Raw TCP & WebSocket)                                 */
/* -------------------------------------------------------------------------- */

static void pump_raw_tcp(sock_t client_fd, sock_t backend_fd, const uint8_t* initial, size_t initial_len) {
    if (initial_len > 0 && !send_all(backend_fd, initial, initial_len)) {
        return;
    }

    uint8_t* buf = (uint8_t*)malloc(BACKEND_READ_CHUNK);
    if (buf == NULL) return;

    while (!atomic_load(&g_stop)) {
        struct pollfd pfds[2];
        memset(pfds, 0, sizeof(pfds));
        pfds[0].fd = client_fd;
        pfds[0].events = POLLIN;
        pfds[1].fd = backend_fd;
        pfds[1].events = POLLIN;

        int pr = poll_sockets(pfds, 2, 250);
        if (pr < 0) {
            if (is_eintr(sock_last_err())) continue;
            break;
        }
        if (pr == 0) continue;
        if ((pfds[0].revents | pfds[1].revents) & POLLNVAL) break;

        if (pfds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
            int n = sock_recv_once(client_fd, buf, BACKEND_READ_CHUNK);
            if (n > 0) {
                if (!send_all(backend_fd, buf, (size_t)n)) break;
            } else if (n == 0) {
                break;
            } else {
                int err = sock_last_err();
                if (!is_would_block(err) && !is_eintr(err)) break;
            }
        }

        if (pfds[1].revents & (POLLIN | POLLHUP | POLLERR)) {
            int n = sock_recv_once(backend_fd, buf, BACKEND_READ_CHUNK);
            if (n > 0) {
                if (!send_all(client_fd, buf, (size_t)n)) break;
            } else if (n == 0) {
                break;
            } else {
                int err = sock_last_err();
                if (!is_would_block(err) && !is_eintr(err)) break;
            }
        }
    }

    free(buf);
}

/* Process all complete RFC 6455 frames currently buffered in rx.
 * Returns true to keep connection open, false to close. */
static bool process_ws_rx(sock_t client_fd, sock_t backend_fd, RxBuf* rx, bool* in_frag, bool* close_sent) {
    while (rx_readable(rx) >= 2) {
        const uint8_t* p = rx->data + rx->pos;
        size_t avail = rx_readable(rx);

        uint8_t b0 = p[0];
        uint8_t b1 = p[1];
        bool fin = (b0 & 0x80u) != 0;
        uint8_t rsv = (uint8_t)(b0 & 0x70u);
        uint8_t opcode = (uint8_t)(b0 & 0x0Fu);
        bool masked = (b1 & 0x80u) != 0;

        if (rsv != 0 || !masked) {
            send_ws_close(client_fd, 1002, close_sent);
            return false;
        }

        size_t hdr_len = 2;
        uint64_t payload_len = (uint64_t)(b1 & 0x7Fu);
        if (payload_len == 126u) {
            if (avail < 4) return true;
            payload_len = ((uint64_t)p[2] << 8) | (uint64_t)p[3];
            hdr_len = 4;
        } else if (payload_len == 127u) {
            if (avail < 10) return true;
            if ((p[2] & 0x80u) != 0) {
                send_ws_close(client_fd, 1002, close_sent);
                return false;
            }
            payload_len = 0;
            for (int i = 0; i < 8; i++) {
                payload_len = (payload_len << 8) | (uint64_t)p[2 + i];
            }
            hdr_len = 10;
        }

        if (payload_len > MAX_WS_FRAME_BYTES) {
            send_ws_close(client_fd, 1009, close_sent);
            return false;
        }

        size_t frame_len = hdr_len + 4u + (size_t)payload_len;
        if (avail < frame_len) {
            return true;
        }

        uint8_t mask[4];
        memcpy(mask, p + hdr_len, 4);
        uint8_t* payload = rx->data + rx->pos + hdr_len + 4u;
        size_t plen = (size_t)payload_len;
        for (size_t i = 0; i < plen; i++) {
            payload[i] ^= mask[i & 3u];
        }

        rx->pos += frame_len;

        if (opcode >= 0x08u) {
            if (!fin || plen > 125u) {
                send_ws_close(client_fd, 1002, close_sent);
                return false;
            }
            if (opcode == 0x08u) {
                send_ws_close(client_fd, 1000, close_sent);
                return false;
            }
            if (opcode == 0x09u) {
                if (!send_ws_frame(client_fd, 0x0Au, payload, plen)) return false;
            } else if (opcode == 0x0Au) {
                /* Pong ignored */
            } else {
                send_ws_close(client_fd, 1002, close_sent);
                return false;
            }
            continue;
        }

        if (opcode == 0x02u) {
            if (*in_frag) {
                send_ws_close(client_fd, 1002, close_sent);
                return false;
            }
            *in_frag = !fin;
        } else if (opcode == 0x00u) {
            if (!*in_frag) {
                send_ws_close(client_fd, 1002, close_sent);
                return false;
            }
            *in_frag = !fin;
        } else {
            send_ws_close(client_fd, opcode == 0x01u ? 1003 : 1002, close_sent);
            return false;
        }

        if (plen > 0 && !send_all(backend_fd, payload, plen)) {
            return false;
        }
    }

    if (rx_readable(rx) == 0 || rx->pos >= 65536) {
        rx_compact(rx);
    }
    return true;
}

static void pump_websocket(sock_t client_fd, sock_t backend_fd, RxBuf* rx) {
    bool in_frag = false;
    bool close_sent = false;

    if (rx_readable(rx) > 0) {
        if (!process_ws_rx(client_fd, backend_fd, rx, &in_frag, &close_sent)) {
            return;
        }
    }

    uint8_t* tx_buf = (uint8_t*)malloc(10u + BACKEND_READ_CHUNK);
    if (tx_buf == NULL) return;

    while (!atomic_load(&g_stop)) {
        struct pollfd pfds[2];
        memset(pfds, 0, sizeof(pfds));
        pfds[0].fd = client_fd;
        pfds[0].events = POLLIN;
        pfds[1].fd = backend_fd;
        pfds[1].events = POLLIN;

        int pr = poll_sockets(pfds, 2, 250);
        if (pr < 0) {
            if (is_eintr(sock_last_err())) continue;
            break;
        }
        if (pr == 0) continue;
        if ((pfds[0].revents | pfds[1].revents) & POLLNVAL) break;

        if (pfds[0].revents & (POLLIN | POLLHUP | POLLERR)) {
            if (!rx_ensure_write(rx, 16384)) {
                send_ws_close(client_fd, 1009, &close_sent);
                break;
            }
            size_t space = rx->cap - rx->len;
            if (space > 65536) space = 65536;
            int n = sock_recv_once(client_fd, rx->data + rx->len, space);
            if (n > 0) {
                rx->len += (size_t)n;
                if (!process_ws_rx(client_fd, backend_fd, rx, &in_frag, &close_sent)) {
                    break;
                }
            } else if (n == 0) {
                break;
            } else {
                int err = sock_last_err();
                if (!is_would_block(err) && !is_eintr(err)) break;
            }
        }

        if (pfds[1].revents & (POLLIN | POLLHUP | POLLERR)) {
            int n = sock_recv_once(backend_fd, tx_buf + 10u, BACKEND_READ_CHUNK);
            if (n > 0) {
                if (!send_ws_frame_buf(client_fd, 0x02u, tx_buf, (size_t)n)) {
                    break;
                }
            } else if (n == 0) {
                send_ws_close(client_fd, 1000, &close_sent);
                break;
            } else {
                int err = sock_last_err();
                if (!is_would_block(err) && !is_eintr(err)) break;
            }
        }
    }

    free(tx_buf);
}

/* -------------------------------------------------------------------------- */
/* HTTP Handshake & Connection Worker                                         */
/* -------------------------------------------------------------------------- */

static void handle_connection(sock_t client_fd, int slot_index, const char* peer_ip) {
    static const uint8_t GET_PREFIX[4] = {'G', 'E', 'T', ' '};
    sock_t backend_fd = INVALID_SOCK;
    RxBuf rx;
    if (!rx_init(&rx, 16384)) {
        close_sock(client_fd);
        slot_release(slot_index);
        return;
    }

    set_nonblocking(client_fd, true);
    int64_t deadline = monotonic_ms() + HANDSHAKE_TIMEOUT_MS;
    bool is_http = false;
    bool decided = false;
    ptrdiff_t header_end = -1;

    while (!atomic_load(&g_stop)) {
        int64_t rem = deadline - monotonic_ms();
        if (rem <= 0) goto cleanup;

        if (!decided && rx_readable(&rx) > 0) {
            size_t avail = rx_readable(&rx);
            size_t check = avail < 4 ? avail : 4;
            for (size_t i = 0; i < check; i++) {
                if (rx.data[rx.pos + i] != GET_PREFIX[i]) {
                    decided = true;
                    is_http = false;
                    break;
                }
            }
            if (!decided && avail >= 4) {
                decided = true;
                is_http = true;
            }
        }

        if (decided && !is_http) {
            if (g_cfg.require_wss || !g_cfg.allow_raw_tcp) {
                goto cleanup;
            }
            backend_fd = connect_backend(g_cfg.backend_host, g_cfg.backend_port);
            if (backend_fd == INVALID_SOCK) goto cleanup;
            slot_set_backend(slot_index, backend_fd);
            pump_raw_tcp(client_fd, backend_fd, rx.data + rx.pos, rx_readable(&rx));
            goto cleanup;
        }

        if (decided && is_http) {
            header_end = find_header_end(rx.data + rx.pos, rx_readable(&rx));
            if (header_end >= 0) {
                if (header_end > MAX_HTTP_HEADER_BYTES) {
                    send_http_text(client_fd, 431, "Request Header Fields Too Large", "HTTP headers too large\n");
                    goto cleanup;
                }
                break;
            }
            if (rx_readable(&rx) > MAX_HTTP_HEADER_BYTES) {
                send_http_text(client_fd, 431, "Request Header Fields Too Large", "HTTP headers too large\n");
                goto cleanup;
            }
        }

        struct pollfd pfd;
        memset(&pfd, 0, sizeof(pfd));
        pfd.fd = client_fd;
        pfd.events = POLLIN;
        int wait = rem > 250 ? 250 : (int)rem;
        int pr = poll_sockets(&pfd, 1, wait);
        if (pr < 0) {
            if (is_eintr(sock_last_err())) continue;
            goto cleanup;
        }
        if (pr == 0) continue;

        if (!rx_ensure_write(&rx, 4096)) goto cleanup;
        int n = sock_recv_once(client_fd, rx.data + rx.len, rx.cap - rx.len);
        if (n <= 0) {
            if (n < 0 && (is_would_block(sock_last_err()) || is_eintr(sock_last_err()))) continue;
            goto cleanup;
        }
        rx.len += (size_t)n;
    }

    if (atomic_load(&g_stop) || header_end < 0) goto cleanup;

    /* Copy HTTP header block for parsing, then advance rx past \r\n\r\n. */
    char* hdr_text = (char*)malloc((size_t)header_end + 1);
    if (hdr_text == NULL) goto cleanup;
    memcpy(hdr_text, rx.data + rx.pos, (size_t)header_end);
    hdr_text[header_end] = '\0';
    rx.pos += (size_t)header_end + 4u;

    /* Parse request line */
    char* first_crlf = strstr(hdr_text, "\r\n");
    char* req_line = hdr_text;
    char* headers_cursor = NULL;
    if (first_crlf != NULL) {
        *first_crlf = '\0';
        headers_cursor = first_crlf + 2;
    }

    char* sp1 = strchr(req_line, ' ');
    char* sp2 = sp1 ? strchr(sp1 + 1, ' ') : NULL;
    if (sp1 == NULL || sp2 == NULL || (sp1 - req_line) != 3 || memcmp(req_line, "GET", 3) != 0) {
        free(hdr_text);
        send_http_text(client_fd, 400, "Bad Request", "Malformed HTTP request line\n");
        goto cleanup;
    }

    char req_path[512];
    size_t target_len = (size_t)(sp2 - (sp1 + 1));
    if (target_len >= sizeof(req_path)) target_len = sizeof(req_path) - 1;
    memcpy(req_path, sp1 + 1, target_len);
    req_path[target_len] = '\0';
    char* qmark = strchr(req_path, '?');
    if (qmark != NULL) *qmark = '\0';

    /* Parse headers */
    char h_upgrade[256] = {0};
    char h_connection[256] = {0};
    char h_ws_key[256] = {0};
    char h_ws_ver[64] = {0};
    char h_origin[512] = {0};
    char h_xfp[128] = {0};
    char h_token[512] = {0};

    while (headers_cursor != NULL && *headers_cursor != '\0') {
        char* next = strstr(headers_cursor, "\r\n");
        char* line = headers_cursor;
        if (next != NULL) {
            *next = '\0';
            headers_cursor = next + 2;
        } else {
            headers_cursor = NULL;
        }

        char* colon = strchr(line, ':');
        if (colon == NULL || colon == line) continue;
        *colon = '\0';
        char* name = line;
        char* val = colon + 1;
        trim_inplace(name);
        trim_inplace(val);
        size_t vlen = strlen(val);

        if (ascii_ieq(name, "upgrade")) {
            append_header_value(h_upgrade, sizeof(h_upgrade), val, vlen);
        } else if (ascii_ieq(name, "connection")) {
            append_header_value(h_connection, sizeof(h_connection), val, vlen);
        } else if (ascii_ieq(name, "sec-websocket-key")) {
            append_header_value(h_ws_key, sizeof(h_ws_key), val, vlen);
        } else if (ascii_ieq(name, "sec-websocket-version")) {
            append_header_value(h_ws_ver, sizeof(h_ws_ver), val, vlen);
        } else if (ascii_ieq(name, "origin")) {
            append_header_value(h_origin, sizeof(h_origin), val, vlen);
        } else if (ascii_ieq(name, "x-forwarded-proto")) {
            append_header_value(h_xfp, sizeof(h_xfp), val, vlen);
        } else if (g_cfg.wss_token_header[0] != '\0' && ascii_ieq(name, g_cfg.wss_token_header)) {
            append_header_value(h_token, sizeof(h_token), val, vlen);
        }
    }
    free(hdr_text);

    bool has_ws_upgrade = header_contains_token(h_upgrade, "websocket");
    bool has_conn_upgrade = header_contains_token(h_connection, "upgrade");
    trim_inplace(h_ws_key);
    trim_inplace(h_ws_ver);
    trim_inplace(h_xfp);
    trim_inplace(h_token);

    if (g_cfg.require_wss) {
        if (!has_ws_upgrade || !has_conn_upgrade || h_ws_key[0] == '\0') {
            fprintf(stderr, "[monalauncher-ws] Rejected %s (426): WebSocket (wss://) required\n", peer_ip);
            send_http_text(client_fd, 426, "Upgrade Required", "WebSocket (wss://) required\n");
            goto cleanup;
        }
        if (!ascii_ieq(h_xfp, "https")) {
            fprintf(stderr, "[monalauncher-ws] Rejected %s (403): TLS termination (wss://) required\n", peer_ip);
            send_http_text(client_fd, 403, "Forbidden", "TLS termination (wss://) required\n");
            goto cleanup;
        }
        if (g_cfg.wss_token[0] != '\0' && !ct_equals(g_cfg.wss_token, h_token)) {
            fprintf(stderr, "[monalauncher-ws] Rejected %s (403): invalid proxy token\n", peer_ip);
            send_http_text(client_fd, 403, "Forbidden", "Forbidden\n");
            goto cleanup;
        }
    } else {
        if (!has_ws_upgrade) {
            send_http_text(client_fd, 200, "OK", "MonaLauncher WebSocket Bridge Ready\n");
            goto cleanup;
        }
        if (g_cfg.wss_token[0] != '\0' && !ct_equals(g_cfg.wss_token, h_token)) {
            send_http_text(client_fd, 403, "Forbidden", "Forbidden\n");
            goto cleanup;
        }
    }

    if (g_cfg.path[0] != '\0' && strcmp(g_cfg.path, req_path) != 0) {
        send_http_text(client_fd, 404, "Not Found", "Unknown WebSocket path\n");
        goto cleanup;
    }

    if (!has_conn_upgrade || h_ws_key[0] == '\0') {
        send_http_text(client_fd, 400, "Bad Request", "Invalid WebSocket upgrade headers\n");
        goto cleanup;
    }

    if (h_ws_ver[0] != '\0' && strcmp(h_ws_ver, "13") != 0) {
        send_http_text(client_fd, 426, "Upgrade Required", "Unsupported WebSocket version (expected 13)\n");
        goto cleanup;
    }

    if (!is_origin_allowed(h_origin, g_cfg.allowed_origins)) {
        send_http_text(client_fd, 403, "Forbidden", "Forbidden Origin\n");
        goto cleanup;
    }

    /* Connect to Calcite backend before sending 101 Switching Protocols */
    backend_fd = connect_backend(g_cfg.backend_host, g_cfg.backend_port);
    if (backend_fd == INVALID_SOCK) {
        send_http_text(client_fd, 503, "Service Unavailable", "Minecraft backend unavailable\n");
        goto cleanup;
    }
    slot_set_backend(slot_index, backend_fd);

    /* Compute Sec-WebSocket-Accept */
    char key_concat[320];
    snprintf(key_concat, sizeof(key_concat), "%s%s", h_ws_key, WS_MAGIC_GUID);
    uint8_t digest[20];
    sha1_digest((const uint8_t*)key_concat, strlen(key_concat), digest);
    char accept_b64[32];
    base64_encode(digest, 20, accept_b64);

    char upgrade_resp[512];
    int rn = snprintf(upgrade_resp, sizeof(upgrade_resp),
                      "HTTP/1.1 101 Switching Protocols\r\n"
                      "Upgrade: websocket\r\n"
                      "Connection: Upgrade\r\n"
                      "Sec-WebSocket-Accept: %s\r\n\r\n",
                      accept_b64);
    if (rn <= 0 || (size_t)rn >= sizeof(upgrade_resp) ||
        !send_all(client_fd, (const uint8_t*)upgrade_resp, (size_t)rn)) {
        goto cleanup;
    }

    pump_websocket(client_fd, backend_fd, &rx);

cleanup:
    rx_free(&rx);
    slot_release(slot_index);
    close_sock(backend_fd);
    close_sock(client_fd);
}

#if defined(_WIN32)
static unsigned __stdcall worker_thread_main(void* arg) {
#else
static void* worker_thread_main(void* arg) {
#endif
    WorkerArgs* wa = (WorkerArgs*)arg;
    sock_t cfd = wa->client_fd;
    int slot = wa->slot_index;
    char peer[64];
    copy_str(peer, sizeof(peer), wa->peer_ip);
    free(wa);

    handle_connection(cfd, slot, peer);
    atomic_fetch_sub(&g_active_workers, 1);
#if defined(_WIN32)
    return 0;
#else
    return NULL;
#endif
}

static bool spawn_worker(sock_t client_fd, int slot_index, const char* peer_ip) {
    WorkerArgs* wa = (WorkerArgs*)malloc(sizeof(WorkerArgs));
    if (wa == NULL) return false;
    wa->client_fd = client_fd;
    wa->slot_index = slot_index;
    copy_str(wa->peer_ip, sizeof(wa->peer_ip), peer_ip);

    atomic_fetch_add(&g_active_workers, 1);
#if defined(_WIN32)
    uintptr_t h = _beginthreadex(NULL, 0, worker_thread_main, wa, 0, NULL);
    if (h == 0) {
        atomic_fetch_sub(&g_active_workers, 1);
        free(wa);
        return false;
    }
    CloseHandle((HANDLE)h);
    return true;
#else
    pthread_t th;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    int rc = pthread_create(&th, &attr, worker_thread_main, wa);
    pthread_attr_destroy(&attr);
    if (rc != 0) {
        atomic_fetch_sub(&g_active_workers, 1);
        free(wa);
        return false;
    }
    return true;
#endif
}

static void extract_peer_ip(const struct sockaddr_storage* ss, char* out, size_t out_cap) {
    char raw[INET6_ADDRSTRLEN] = {0};
    if (ss->ss_family == AF_INET) {
        const struct sockaddr_in* s4 = (const struct sockaddr_in*)ss;
        inet_ntop(AF_INET, &s4->sin_addr, raw, sizeof(raw));
    } else if (ss->ss_family == AF_INET6) {
        const struct sockaddr_in6* s6 = (const struct sockaddr_in6*)ss;
        inet_ntop(AF_INET6, &s6->sin6_addr, raw, sizeof(raw));
    } else {
        copy_str(raw, sizeof(raw), "unknown");
    }
    normalize_ip(raw, out, out_cap);
}

/* -------------------------------------------------------------------------- */
/* Accept Loop Thread                                                         */
/* -------------------------------------------------------------------------- */

#if defined(_WIN32)
static unsigned __stdcall accept_thread_main(void* arg) {
#else
static void* accept_thread_main(void* arg) {
#endif
    (void)arg;

    /* Retry bind if the port was temporarily occupied during a hot restart. */
    while (!atomic_load(&g_stop)) {
        mutex_lock(&g_slots_mutex);
        sock_t cur_lfd = g_listen_fd;
        mutex_unlock(&g_slots_mutex);
        if (cur_lfd != INVALID_SOCK) break;

        int err = 0;
        sock_t s = open_listen_socket(g_cfg.listen_host, g_cfg.listen_port, &err);
        if (s != INVALID_SOCK) {
            mutex_lock(&g_slots_mutex);
            g_listen_fd = s;
            mutex_unlock(&g_slots_mutex);
            break;
        }
        if (!is_addr_in_use(err)) {
            fprintf(stderr, "[monalauncher-ws] Failed to bind %s:%d (errno=%d)\n",
                    g_cfg.listen_host, g_cfg.listen_port, err);
            break;
        }
        sleep_ms(100);
    }

    mutex_lock(&g_slots_mutex);
    sock_t listen_fd = g_listen_fd;
    mutex_unlock(&g_slots_mutex);

    while (!atomic_load(&g_stop) && listen_fd != INVALID_SOCK) {
#if !defined(_WIN32)
        struct pollfd pfds[2];
        memset(pfds, 0, sizeof(pfds));
        pfds[0].fd = listen_fd;
        pfds[0].events = POLLIN;
        unsigned int nfds = 1;
        if (g_wake_pipe[0] >= 0) {
            pfds[1].fd = g_wake_pipe[0];
            pfds[1].events = POLLIN;
            nfds = 2;
        }
        int pr = poll_sockets(pfds, nfds, 250);
#else
        struct pollfd pfds[1];
        memset(pfds, 0, sizeof(pfds));
        pfds[0].fd = listen_fd;
        pfds[0].events = POLLIN;
        int pr = poll_sockets(pfds, 1, 200);
#endif
        if (pr < 0) {
            if (is_eintr(sock_last_err())) continue;
            break;
        }
        if (pr == 0) continue;
        if (atomic_load(&g_stop)) break;

        if (pfds[0].revents & POLLIN) {
            for (;;) {
                struct sockaddr_storage ss;
                socklen_t slen = (socklen_t)sizeof(ss);
                sock_t cfd = accept(listen_fd, (struct sockaddr*)&ss, &slen);
                if (cfd == INVALID_SOCK) {
                    int err = sock_last_err();
                    if (is_would_block(err) || is_eintr(err)) break;
                    break;
                }
                configure_socket_flags(cfd);

                char peer_ip[64];
                extract_peer_ip(&ss, peer_ip, sizeof(peer_ip));

                if (!is_trusted_proxy(peer_ip, g_cfg.trusted_proxies)) {
                    fprintf(stderr, "[monalauncher-ws] Blocked %s: untrusted source IP\n", peer_ip);
                    close_sock(cfd);
                    continue;
                }

                int slot = slot_acquire(cfd);
                if (slot < 0) {
                    close_sock(cfd);
                    continue;
                }

                if (!spawn_worker(cfd, slot, peer_ip)) {
                    slot_release(slot);
                    close_sock(cfd);
                }
            }
        }
    }

    mutex_lock(&g_slots_mutex);
    sock_t lfd = g_listen_fd;
    g_listen_fd = INVALID_SOCK;
    mutex_unlock(&g_slots_mutex);
    close_sock(lfd);

#if defined(_WIN32)
    return 0;
#else
    return NULL;
#endif
}

/* -------------------------------------------------------------------------- */
/* Calcite Plugin ABI Exports                                                 */
/* -------------------------------------------------------------------------- */

CALCITE_V1_EXPORT uint32_t calcite_v1_plugin_abi(void) {
    return CALCITE_V1_ABI_VERSION;
}

CALCITE_V1_EXPORT uint32_t calcite_v1_bind(const CalciteHostV1* host) {
    const size_t header = offsetof(CalciteHostV1, abi_version);
    if (host == NULL || host->abi_major != CALCITE_V1_ABI_MAJOR || (size_t)host->struct_size < header) {
        return 0u;
    }
    const size_t covered =
        host->fn_count < CALCITE_V1_FN_COUNT ? (size_t)host->fn_count : (size_t)CALCITE_V1_FN_COUNT;
    if (((size_t)host->struct_size - header) / sizeof(host->abi_version) < covered) {
        return 0u;
    }
    g_host = host;
    return CALCITE_V1_ABI_VERSION;
}

CALCITE_V1_EXPORT int32_t calcite_v1_on_load(uint64_t ctx) {
    if (atomic_load(&g_running)) {
        host_log(ctx, CALCITE_V1_LOG_LEVEL_WARN, "WebSocket bridge already running");
        return CALCITE_V1_STATUS_OK;
    }

    mutex_init_once();
    memset(g_slots, 0, sizeof(g_slots));
    for (int i = 0; i < MAX_CONNS; i++) {
        g_slots[i].client_fd = INVALID_SOCK;
        g_slots[i].backend_fd = INVALID_SOCK;
    }

#if defined(_WIN32)
    if (!g_wsa_initialized) {
        WSADATA wsa;
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
            host_log(ctx, CALCITE_V1_LOG_LEVEL_ERROR, "WSAStartup failed");
            return CALCITE_V1_STATUS_IO_ERROR;
        }
        g_wsa_initialized = true;
    }
#endif

    /* Populate defaults */
    memset(&g_cfg, 0, sizeof(g_cfg));
    copy_str(g_cfg.listen_host, sizeof(g_cfg.listen_host), "0.0.0.0");
    g_cfg.listen_port = 25566;
    g_cfg.backend_host[0] = '\0';
    g_cfg.backend_port = 0;
    g_cfg.allow_raw_tcp = true;
    g_cfg.require_wss = false;
    copy_str(g_cfg.wss_token_header, sizeof(g_cfg.wss_token_header), "X-Proxy-Token");

    /* Write default plugins/monalauncher-ws/config.toml (preserving user edits) and read back. */
    char* config_text = load_or_create_config_alloc(ctx);
    if (config_text != NULL) {
        parse_config_toml(config_text, &g_cfg);
        free(config_text);
    }
    apply_env_overrides(&g_cfg);

    /* Auto-detect backend port and host from server.properties when unset. */
    if (g_cfg.backend_port == 0 || g_cfg.backend_host[0] == '\0') {
        char sp_ip[128] = {0};
        int sp_port = 25565;
        detect_server_properties(sp_ip, sizeof(sp_ip), &sp_port);
        if (g_cfg.backend_port == 0) {
            g_cfg.backend_port = sp_port;
        }
        if (g_cfg.backend_host[0] == '\0') {
            if (!is_wildcard_host(sp_ip)) {
                copy_str(g_cfg.backend_host, sizeof(g_cfg.backend_host), sp_ip);
            } else {
                copy_str(g_cfg.backend_host, sizeof(g_cfg.backend_host), "127.0.0.1");
            }
        }
    }

    /* Guard against self-proxy loops */
    if (g_cfg.listen_port == g_cfg.backend_port &&
        (is_wildcard_host(g_cfg.listen_host) || ascii_ieq(g_cfg.listen_host, g_cfg.backend_host))) {
        char msg[512];
        snprintf(msg, sizeof(msg),
                 "Invalid config: listen %s:%d collides with backend %s:%d (set different ports or bind IPs)",
                 g_cfg.listen_host, g_cfg.listen_port, g_cfg.backend_host, g_cfg.backend_port);
        host_log(ctx, CALCITE_V1_LOG_LEVEL_ERROR, msg);
        return CALCITE_V1_STATUS_BAD_ARGUMENT;
    }

    atomic_store(&g_stop, 0);
    atomic_store(&g_active_workers, 0);

#if !defined(_WIN32)
    if (pipe(g_wake_pipe) == 0) {
        for (int i = 0; i < 2; i++) {
            int fl = fcntl(g_wake_pipe[i], F_GETFL, 0);
            if (fl >= 0) fcntl(g_wake_pipe[i], F_SETFL, fl | O_NONBLOCK);
            int fdfl = fcntl(g_wake_pipe[i], F_GETFD, 0);
            if (fdfl >= 0) fcntl(g_wake_pipe[i], F_SETFD, fdfl | FD_CLOEXEC);
        }
    } else {
        g_wake_pipe[0] = g_wake_pipe[1] = -1;
    }
#endif

    int bind_err = 0;
    g_listen_fd = open_listen_socket(g_cfg.listen_host, g_cfg.listen_port, &bind_err);
    if (g_listen_fd == INVALID_SOCK && !is_addr_in_use(bind_err)) {
        char msg[256];
        snprintf(msg, sizeof(msg), "Failed to listen on %s:%d (errno=%d)",
                 g_cfg.listen_host, g_cfg.listen_port, bind_err);
        host_log(ctx, CALCITE_V1_LOG_LEVEL_ERROR, msg);
#if !defined(_WIN32)
        if (g_wake_pipe[0] >= 0) close(g_wake_pipe[0]);
        if (g_wake_pipe[1] >= 0) close(g_wake_pipe[1]);
        g_wake_pipe[0] = g_wake_pipe[1] = -1;
#endif
        return CALCITE_V1_STATUS_IO_ERROR;
    }

#if defined(_WIN32)
    uintptr_t h = _beginthreadex(NULL, 0, accept_thread_main, NULL, 0, NULL);
    if (h == 0) {
        close_sock(g_listen_fd);
        g_listen_fd = INVALID_SOCK;
        host_log(ctx, CALCITE_V1_LOG_LEVEL_ERROR, "Failed to start WebSocket accept thread");
        return CALCITE_V1_STATUS_INTERNAL;
    }
    g_accept_thread = (HANDLE)h;
#else
    if (pthread_create(&g_accept_thread, NULL, accept_thread_main, NULL) != 0) {
        close_sock(g_listen_fd);
        g_listen_fd = INVALID_SOCK;
        if (g_wake_pipe[0] >= 0) close(g_wake_pipe[0]);
        if (g_wake_pipe[1] >= 0) close(g_wake_pipe[1]);
        g_wake_pipe[0] = g_wake_pipe[1] = -1;
        host_log(ctx, CALCITE_V1_LOG_LEVEL_ERROR, "Failed to start WebSocket accept thread");
        return CALCITE_V1_STATUS_INTERNAL;
    }
#endif
    g_accept_thread_started = true;
    atomic_store(&g_running, 1);

    char msg[1024];
    snprintf(msg, sizeof(msg),
             "WebSocket bridge %s on %s:%d -> %s:%d (raw_tcp=%s, require_wss=%s, token=%s, path=%s)",
             g_listen_fd != INVALID_SOCK ? "listening" : "waiting to bind",
             g_cfg.listen_host, g_cfg.listen_port,
             g_cfg.backend_host, g_cfg.backend_port,
             (g_cfg.allow_raw_tcp && !g_cfg.require_wss) ? "on" : "off",
             g_cfg.require_wss ? "on" : "off",
             g_cfg.wss_token[0] != '\0' ? "on" : "off",
             g_cfg.path[0] != '\0' ? g_cfg.path : "*");
    host_log(ctx, CALCITE_V1_LOG_LEVEL_INFO, msg);
    return CALCITE_V1_STATUS_OK;
}

CALCITE_V1_EXPORT int32_t calcite_v1_on_unload(uint64_t ctx) {
    if (!atomic_load(&g_running)) {
        return CALCITE_V1_STATUS_OK;
    }

    atomic_store(&g_stop, 1);

#if !defined(_WIN32)
    if (g_wake_pipe[1] >= 0) {
        uint8_t byte = 1;
        ssize_t ignored = write(g_wake_pipe[1], &byte, 1);
        (void)ignored;
    }
#endif

    mutex_lock(&g_slots_mutex);
    sock_t lfd = g_listen_fd;
    mutex_unlock(&g_slots_mutex);
    if (lfd != INVALID_SOCK) {
        shutdown(lfd, SHUT_BOTH);
    }
    shutdown_all_active_slots();

    if (g_accept_thread_started) {
#if defined(_WIN32)
        WaitForSingleObject(g_accept_thread, 2000);
        CloseHandle(g_accept_thread);
#else
        pthread_join(g_accept_thread, NULL);
#endif
        g_accept_thread_started = false;
    }

#if !defined(_WIN32)
    if (g_wake_pipe[0] >= 0) close(g_wake_pipe[0]);
    if (g_wake_pipe[1] >= 0) close(g_wake_pipe[1]);
    g_wake_pipe[0] = g_wake_pipe[1] = -1;
#endif

    /* Wait briefly for active workers to exit cleanly (well within LOAD_BUDGET_MS). */
    int64_t wait_until = monotonic_ms() + 1500;
    while (atomic_load(&g_active_workers) > 0 && monotonic_ms() < wait_until) {
        sleep_ms(10);
    }

    atomic_store(&g_running, 0);
    host_log(ctx, CALCITE_V1_LOG_LEVEL_INFO, "WebSocket bridge stopped");
    return CALCITE_V1_STATUS_OK;
}

CALCITE_V1_EXPORT int32_t calcite_v1_on_call(uint64_t ctx, uint32_t kind, uint64_t target, uint32_t input_len) {
    (void)ctx;
    (void)kind;
    (void)target;
    (void)input_len;
    return CALCITE_V1_STATUS_OK;
}
