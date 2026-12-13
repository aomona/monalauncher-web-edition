# monalauncher-proxy

Zero-dependency RFC 6455 WebSocket-to-TCP (and HTTP resource-pack) proxy for **MonaLauncher Web Edition**.

## Quick Start

Requires **Node.js 18+**.

### 1. Local proxy (same PC, no TLS certificate needed)

```bash
npx -y monalauncher-proxy
```

Starts on `ws://127.0.0.1:25566/mc-tcp` and prints a ready-to-open MonaLauncher Web URL that automatically configures the custom proxy.

### 2. Public `wss://` proxy via Cloudflare Quick Tunnel (mobile / other PC / friends)

```bash
npx -y monalauncher-proxy --tunnel
```

Automatically spawns `cloudflared` (downloading it on first use if not installed), generates a random authentication token, and prints a one-click `https://monalauncher-web.lolipop-now.app/?proxy=wss%3A%2F%2F...&token=...` link.

### 3. Fixed target or allowlist

```bash
# Forward only to a specific Minecraft server
npx -y monalauncher-proxy play.example.com:25565

# Restrict connections to specific domains
npx -y monalauncher-proxy --allow "hypixel.net:25565,*.hypixel.net:25565" --token auto
```

## CLI Options

| Option | Description |
| :--- | :--- |
| `--allow <list>` | Comma-separated allowlist (default: `*`), e.g. `hypixel.net:25565,*.hypixel.net:25565` |
| `--target <host:port>` | Fixed upstream Minecraft TCP target (overrides default allowlist) |
| `--port <port>` | Listening port (default: `25566`, or `MINEWEB_PROXY_PORT` / `PORT`) |
| `--host <bindHost>` | Bind address (default: `127.0.0.1`) |
| `--path <wsPath>` | WebSocket path (default: `/mc-tcp`) |
| `--token <secret>` | Require `?token=<secret>` (`auto` generates a random token; auto-enabled on `--tunnel`) |
| `--no-token` | Disable token auth even when `--tunnel` or non-loopback `--host` is used |
| `--origin <list>` | Allowed browser `Origin` patterns (default: MonaLauncher Web + `localhost`) |
| `--tunnel` | Expose as `wss://` via Cloudflare Quick Tunnel |
| `--open` | Automatically open the pre-configured MonaLauncher Web URL in your browser |
| `--max-conns <n>` | Max concurrent WebSocket connections (default: `64`) |
