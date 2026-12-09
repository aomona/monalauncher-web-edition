# MonaLauncher WebSocket Bridge (Fabric 26.4 Server Mod)

Minecraft 26.4 Fabric サーバーにそのまま `mods/` へ導入するだけで、**従来の Java Edition (TCP) クライアントと MonaLauncher Web Edition (WebSocket) クライアントの両方を同じサーバーポート (例: 25565) で受け付けられる**軽量 Mod です。

## 特徴
- **追加ポート・中央プロキシ不要**: `ServerConnectionListener` の Netty パイプライン先頭で通信を自動判別します。
  - 通常クライアント（先頭が `GET ` 以外）の場合は即座にパイプラインから離脱し、完全に透過の TCP 処理に戻ります。
  - ブラウザ（HTTP WebSocket Upgrade）の場合は RFC 6455 バイナリフレームで Minecraft パケットストリームをそのまま中継します。
- **HTTPS (`wss://`) 対応**: Caddy / Nginx などのリバースプロキシを前段に置くだけで、`https://monalauncher-web.lolipop-now.app` から追加設定なしで接続できます。

## 導入手順
1. [ランチャー設定] → [マルチプレイ] またはビルド済み `public/monalauncher-ws-server-fabric-26.4.jar` から JAR を取得します。
2. Fabric Loader (`>=0.16.0`) を導入した **Minecraft 26.4** サーバーの `mods/` フォルダへコピーします。
3. サーバーを起動します（クライアント側の WebGPU 等は不要で、サーバー専用で動作します）。

## HTTPS (`wss://`) 公開設定例（Caddy）
ランチャー本体の本番サイトは HTTPS のため、リモートサーバーへ接続する際は TLS 終端（`wss://`）が必須です（`localhost` / `127.0.0.1` 除く）。

`/etc/caddy/Caddyfile`:
```caddyfile
play.example.com {
    reverse_proxy 127.0.0.1:25565
}
```
この場合、MonaLauncher Web Edition の「マルチプレイ」画面で `play.example.com` を入力すると自動的に `wss://play.example.com/` へ接続します。

別のパスで公開する場合（例: `https://example.com/mc-ws`）:
```caddyfile
example.com {
    handle_path /mc-ws* {
        reverse_proxy 127.0.0.1:25565
    }
}
```
ユーザーはランチャーのダイレクト接続欄に `wss://example.com/mc-ws` を入力します。

## オプションの JVM プロパティ
- `-Dmonalauncher.ws.allowedOrigins=https://monalauncher-web.lolipop-now.app`: WebSocket Upgrade の `Origin` ヘッダを制限（カンマ区切り・未指定時はすべて許可）。
- `-Dmonalauncher.ws.path=/mc-ws`: 特定の HTTP パスのみ WebSocket 接続を許可（未指定時は任意のパスを許可）。

## ソースからビルド
```bash
pnpm run build:server-mod
```
成果物は `public/monalauncher-ws-server-fabric-26.4.jar` に生成されます（JDK 21 以上が必要）。
