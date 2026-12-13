# MonaLauncher Web Edition WebSocket 接続仕様書

MonaLauncher Web Edition は中央サーバー（Cloudflare Workers 等）によるプロキシを行わず、ブラウザ標準の WebSocket から **WebSocket 対応 Minecraft サーバーへ直接接続**、または **ユーザー自身が起動した WS↔TCP プロキシ経由で既存サーバーへ接続** するアーキテクチャを採用しています。

---

## 1. クライアント側の接続 URL 決定ルール（直接 WebSocket モード）

`設定 → マルチプレイ → マルチプレイ接続方式` が **「直接 WebSocket 接続（デフォルト）」** の場合、[net.ts](file:///Users/aobahibino/Documents/ChatGPT/mineweb/src/natives/net.ts) は宛先 `(host, port)` に応じて以下の順で WebSocket 接続を試行します。

1. **ランチャー設定の「ダイレクト接続サーバー」に `ws://...` または `wss://...` URL が直接入力されている場合**:
   - その URL（パス・ポート・クエリを含む）へそのまま接続します（例: `wss://play.example.com/mc-ws` → `--quickPlayMultiplayer` には `play.example.com:443` が渡り、実際のソケットは `wss://play.example.com/mc-ws` に接続）。
2. **`localhost` または `127.0.0.1` の場合**:
   - `ws://<host>:<port>/` へ接続します（HTTPS ページ上でも Chrome / Firefox はループバックへの `ws://` 接続を許可します）。
3. **通常のリモートサーバー（`host` または `host:port`）の場合**:
   - `port === 443`: `wss://<host>/`
   - `port === 25565`: まず `wss://<host>/`（443 番リバースプロキシ経由）を試し、接続拒否・失敗した場合は自動的に `wss://<host>:25565/` へフォールバックします。
   - その他のポート: `wss://<host>:<port>/`

---

## 2. ワイヤープロトコル仕様（サーバー側 Mod / プラグイン開発者向け）

MonaLauncher Web Edition は標準 **RFC 6455 WebSocket** の **Binary フレーム（Opcode `0x2` / 継続フレーム `0x0`）** をそのまま TCP バイトストリームの輸送層として使用します。

| 項目 | 仕様 |
| :--- | :--- |
| トランスポート | RFC 6455 WebSocket（HTTPS 環境からのリモート接続は `wss://` 必須） |
| フレーム種別 | **Binary (`0x2`)** ＋ **Continuation (`0x0`)** のみ（1 フレーム＝任意の TCP チャンク長。1 つの Minecraft パケットと 1:1 対応する必要はありません） |
| ペイロード内容 | Minecraft Java Edition 26.4 の通常 TCP ストリーム生バイト列（Handshake / Status / Login / Configuration / Play、zlib 圧縮・AES 暗号化を含む完全な通常プロトコル） |
| コントロールフレーム | `Ping (0x9)` 受信時は `Pong (0xA)` を返信、`Close (0x8)` で切断 |
| Text フレーム (`0x1`) | 非対応（サーバー側・クライアント側ともに `1003 Unsupported Data` で切断推奨） |
| Java Edition 認証 | Microsoft ログインはランチャー側拡張機能経由で Minecraft `accessToken` を取得済み。ゲーム内サーバー認証 (`sessionserver.mojang.com`) もクライアント側 CheerpJ JVM から拡張機能経由で直接通信するため、`online-mode=true` の正規サーバーにそのまま参加できます。 |

### Fabric 26.4 / Calcite / Paper / Velocity での実装ガイド

1. **Fabric 26.4（バンドル済みサーバー Mod）**:
   - [server-mod/fabric-26.4/](file:///Users/aobahibino/Documents/ChatGPT/mineweb/server-mod/fabric-26.4) に含まれる `monalauncher-ws-server-fabric-26.4.jar` をサーバーの `mods/` に配置するだけで利用できます。
2. **Calcite（バンドル済みネイティブプラグイン）**:
   - [server-mod/calcite/](file:///Users/aobahibino/Documents/ChatGPT/mineweb/server-mod/calcite) からビルドされる `monalauncher-ws-calcite.calcite`（Linux / macOS / Windows の x64・ARM64 全 6 ターゲット収録）を Calcite の `plugins/monalauncher-ws.calcite` へ配置し、`calcite.properties` に `trusted-plugins=monalauncher-ws` を追記します。
   - 初回起動時に `plugins/monalauncher-ws/config.toml` が生成され、デフォルトでポート `25566` で WebSocket（および通常 TCP）を受け付けて Calcite へ中継します。Calcite を `127.0.0.1:25566`・プラグインを `25565` に設定すれば単一ポート運用や `require_wss = true` による厳格なリバースプロキシ専用運用も可能です。
3. **Paper / Spigot / Velocity プラグインとして独自実装する場合**:
   - Netty の `ChannelPipeline`（Minecraft の接続初期化処理、`timeout` ハンドラの直後・`legacy_query` の前）に `ChannelDuplexHandler` を先頭挿入します。
   - 受信最初の 1〜4 バイトが ASCII `"GET "` と一致しない場合は蓄積バイトを `ctx.fireChannelRead(...)` して即座に自身をパイプラインから `remove(this)` します（通常の Java 版クライアントに一切影響しません）。
   - `"GET "` で始まる HTTP リクエストを受信したら `Upgrade: websocket` / `Sec-WebSocket-Key` を検証して `101 Switching Protocols`（または Netty の WebSocket ハンドシェイカ/コーデック）へ切り替え、以降の WebSocket Binary フレームのアンマスク済みバイト列を下流パイプラインへ流し、下流から返る `ByteBuf` を Binary フレームで包んでクライアントへ送信します。

---

## 3. HTTPS (`wss://`) リバースプロキシ設定例

ブラウザの Mixed Content ポリシーにより、`https://` で配信される Web ランチャーから外部 IP / ドメインへ接続する際は TLS (`wss://`) が必須です。Minecraft サーバー自体は平文 WebSocket (`WebSocketBridgeHandler` やローカル WS プロキシ) のままで構いません。

### Caddy（推奨・証明書自動取得）
```caddyfile
play.example.com {
    reverse_proxy 127.0.0.1:25565
}
```

### Nginx
```nginx
server {
    listen 443 ssl http2;
    server_name play.example.com;

    ssl_certificate     /etc/letsencrypt/live/play.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/play.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:25565;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
```

---

## 4. 自前 WS↔TCP プロキシで通常サーバーへ接続する方法（ワンコマンド起動）

WebSocket Mod が入っていない既存の Minecraft サーバー（Hypixel や通常のバニラ / Paper サーバー等）に接続したい場合、Node.js 18 以上があれば **ワンコマンド** でスタンドアロン WS↔TCP プロキシを起動できます（DNS `_minecraft._tcp` SRV レコード解決・サーバーリソースパックの `/http-proxy` 中継・ブラウザ `Origin` 制限に対応）。

### 自分の PC で起動する（`wss://` 証明書不要）

#### macOS / Linux
```bash
curl -fsSL https://monalauncher-web.lolipop-now.app/proxy.sh | sh
```

#### Windows (PowerShell)
```powershell
irm https://monalauncher-web.lolipop-now.app/proxy.ps1 | iex
```

#### npx (`monalauncher-proxy`)
```bash
npx -y monalauncher-proxy
```

起動すると `ws://127.0.0.1:25566/mc-tcp` で待ち受け、クリックするだけでランチャーのカスタムプロキシ設定を自動入力する URL もコンソールに表示されます。
ランチャーの `設定 → マルチプレイ → 接続方式: カスタムプロキシ (WS↔TCP)` を選ぶと、トークン込みのワンコマンドコピーと接続確認・自動検出も利用できます。

（※同一マシン上の `ws://127.0.0.1` は HTTPS サイトからもブラウザでそのまま接続可能です。）

### 外部公開モード（`--tunnel` で自動 `wss://`・別端末やフレンド共有向け）

Cloudflare Quick Tunnel (`cloudflared`) を使い、ドメインや証明書なしで即座に `wss://*.trycloudflare.com/mc-tcp` を発行します。ランダムな認証トークンが自動生成され、`cloudflared` が未導入の場合は自動的にダウンロードされます。

```bash
# macOS / Linux
curl -fsSL https://monalauncher-web.lolipop-now.app/proxy.sh | sh -s -- --tunnel

# Windows (PowerShell)
& ([scriptblock]::Create((irm https://monalauncher-web.lolipop-now.app/proxy.ps1))) --tunnel

# npx
npx -y monalauncher-proxy --tunnel
```

起動後に表示される `https://monalauncher-web.lolipop-now.app/?proxy=wss%3A%2F%2F...&token=...` を開くと、`wss://` URL とトークンが自動設定されます。

### 接続先を制限する例（`--allow` / `--target`）

```bash
# 特定サーバーのみ固定転送
npx -y monalauncher-proxy play.example.com:25565

# 許可ドメインを絞って起動（リポジトリ内スクリプトで直接実行する場合）
node scripts/ws-tcp-proxy.mjs --allow "hypixel.net:25565,*.hypixel.net:25565" --token auto --port 25566
```

### 主なオプション

| オプション | 説明 |
| :--- | :--- |
| `--allow <list>` | 許可サーバー一覧（デフォルト: `*`） |
| `--target <host:port>` | 固定宛先モード（指定した Minecraft サーバーのみへ転送） |
| `--port <port>` | 待ち受けポート（デフォルト: `25566`） |
| `--host <bindHost>` | バインドアドレス（デフォルト: `127.0.0.1`） |
| `--token <secret>` | 認証トークン（`auto` でランダム生成、`--tunnel` や非ループバック時は自動有効） |
| `--no-token` | トークン認証を明示的に無効化 |
| `--origin <list>` | 許可するブラウザ `Origin`（デフォルト: MonaLauncher Web + `localhost`、`*` で全許可） |
| `--tunnel` | Cloudflare Quick Tunnel で `wss://` を自動発行 |
| `--open` | 起動後に接続設定済み URL をブラウザで自動オープン |
