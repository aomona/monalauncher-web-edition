# MonaLauncher WebSocket Bridge (Calcite Native Plugin)

[Calcite](https://github.com/ellipog/calcite)（Minecraft 26.4 / `calcite_v1` プラグイン ABI）サーバーにそのまま導入するだけで、**MonaLauncher Web Edition からの RFC 6455 WebSocket 接続**を受け付けられるネイティブプラグイン（`.calcite` マルチプラットフォームバンドル）です。

Linux (x64 / ARM64)、macOS (ARM64 / x64)、Windows (x64 / ARM64) の全 6 ターゲットを単一の `.calcite` アーカイブに含んでいます。

## 特徴
- **追加プロセス不要**: Calcite サーバーの起動時にプラグインとして自動的に WebSocket ブリッジを起動し、停止時にクリーンシャットダウンします。
- **2 つの運用モードに対応**:
  1. **WebSocket 専用ポートモード（デフォルト）**: Calcite は通常通り `server-port=25565` で Java クライアントを待ち受け、プラグインは `25566` で WebSocket（および任意で通常 TCP）を中継します。
  2. **単一ポート / リバースプロキシ専用モード**: Calcite を `server-ip=127.0.0.1`・`server-port=25566` で起動し、プラグインを `25565` で待ち受ければ、1 ポートで通常 Java TCP + WebSocket の両対応、または `require_wss = true` による厳格なリバースプロキシ（`wss://`）専用構成が可能です。
- **Calcite バージョン耐性**: プロトコル非依存の `calcite_v1` コア/設定 ABI のみを使用しているため、Calcite 1.x の今後のアップデートでもそのまま動作します。

## 導入手順
1. `public/monalauncher-ws-calcite.calcite` を取得し、Calcite サーバーの `plugins/monalauncher-ws.calcite` として配置します。
2. `calcite.properties` の `trusted-plugins` に `monalauncher-ws` を追加します（プリビルドのネイティブプラグインを読み込むために必要です）:
   ```properties
   trusted-plugins=monalauncher-ws
   ```
3. 複数プレイヤーが同一ローカルループバック経由で同時ログインできるよう、必要に応じて `calcite.properties` で `login-throttle=0` を維持します（デフォルト `0`）。
4. Calcite を起動すると、初回起動時に `plugins/monalauncher-ws/config.toml` が自動生成されます。

## 設定 (`plugins/monalauncher-ws/config.toml`)
```toml
listen_host = "0.0.0.0"
listen_port = 25566

# 空欄 / 0 の場合は server.properties の server-ip / server-port を自動検出
backend_host = ""
backend_port = 0

path = ""
allowed_origins = ""
allow_raw_tcp = true

# リバースプロキシ経由の wss:// のみを許可する場合のオプション
require_wss = false
trusted_proxies = ""
wss_token_header = "X-Proxy-Token"
wss_token = ""
wss_token_env = ""
```

環境変数による上書きにも対応しています:
- `MONA_WS_LISTEN_HOST`, `MONA_WS_LISTEN_PORT`
- `MONA_WS_BACKEND_HOST`, `MONA_WS_BACKEND_PORT`
- `MONA_WS_PATH`, `MONA_WS_ALLOWED_ORIGINS`
- `MONA_WS_ALLOW_RAW_TCP`, `MONA_WS_REQUIRE_WSS`
- `MONA_WS_TRUSTED_PROXIES`, `MONA_WS_TOKEN_HEADER`, `MONA_WS_TOKEN`

## HTTPS (`wss://`) リバースプロキシ設定例（Caddy）
デフォルト設定（Calcite `25565` / プラグイン `25566`）の場合:
```caddyfile
play.example.com {
    reverse_proxy 127.0.0.1:25566
}
```

## ソースからビルド
```bash
pnpm run build:calcite-plugin
```
`zig` がインストールされている環境では全 6 ターゲットをクロスコンパイルし、`public/monalauncher-ws-calcite.calcite` を生成します。
