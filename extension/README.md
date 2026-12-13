# MonaLauncher Web Helper (ブラウザ拡張機能)

**MonaLauncher Web Edition** が外部 HTTP リレーサーバーを一切経由せず、ユーザーのブラウザから公式の Mojang / Microsoft / Xbox / Fabric / Modrinth サーバーへ**直接通信**するための必須コンパニオン拡張機能です。

## インストール手順

### Chrome / Edge / Brave (Chromium 系)
- **ストアから導入（推奨）**: [Chrome Web Store](https://chromewebstore.google.com/detail/monalauncher-web-helper/aclbcjokgldldbdimmojcgoknajimeak) から追加してください。
- **手動 ZIP 導入**:
  1. ランチャー画面から `monalauncher-web-helper.zip` をダウンロードし、任意のフォルダへ展開（解凍）します。
  2. ブラウザのアドレスバーに `chrome://extensions`（Edge の場合は `edge://extensions`）を開きます。
  3. 右上の **デベロッパーモード** を ON にします。
  4. **パッケージ化されていない拡張機能を読み込む** をクリックし、展開したフォルダ（`manifest.json` が入っているフォルダ）を選択します。
  5. MonaLauncher Web Edition のタブに戻り、**「導入済み・再確認」** またはページを再読み込みします。

### Firefox（PC / Android）
- **ストアから導入（推奨）**: [Firefox Add-ons](https://addons.mozilla.org/ja/firefox/addon/monalauncher-web-helper/) から追加してください。Android 版 Firefox（142 以降）にも対応しています。
- **手動 ZIP 導入（PC 版）**:
  1. `monalauncher-web-helper-firefox.zip` をダウンロードします。
  2. `about:debugging#/runtime/this-firefox` を開きます。
  3. **「一時的なアドオンを読み込む」** をクリックし、ダウンロードした ZIP（または展開後の `manifest.json`）を選択します。
  4. MonaLauncher Web Edition のタブを再読み込みします。

## セキュリティとプライバシー設計

- **最小権限のホスト制限**: `<all_urls>` は要求しません。通信が許可されているのは以下の公式ドメインのみに厳格制限されています。
  - アセット・ライブラリ取得（DNR による CORS ヘッダ付与）:
    - `resources.download.minecraft.net`
    - `libraries.minecraft.net`
    - `piston-meta.mojang.com`, `piston-data.mojang.com`
    - `meta.fabricmc.net`, `maven.fabricmc.net`
    - `api.modrinth.com`, `cdn.modrinth.com`
  - Microsoft / Xbox / Minecraft 認証・セッション API（バックグラウンド通信）:
    - `login.microsoftonline.com`
    - `user.auth.xboxlive.com`, `xsts.auth.xboxlive.com`
    - `api.minecraftservices.com`
    - `sessionserver.mojang.com`, `api.mojang.com`, `discovery.minecraftservices.com`
- **実行ページの制限**: コンテンツスクリプトおよびバックグラウンド API は、`https://monalauncher-web.lolipop-now.app` およびローカル開発環境 (`localhost`, `127.0.0.1`) からのリクエストのみを受け付けます。
- **データ非保存**: 認証トークン・アセット等を外部サーバーへ送信・保存することはありません。
