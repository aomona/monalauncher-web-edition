# MonaLauncher Web Helper — ブラウザウェブストア提出ガイド

このディレクトリには **Chrome Web Store**・**Microsoft Edge Add-ons**・**Firefox Add-ons (AMO)** への公開に必要な ZIP・画像素材・審査提出テキストが一式揃っています。

---

## 1. 同梱ファイル一覧（`store-assets/`）

| ファイル名 | 用途 | 仕様 |
|---|---|---|
| `monalauncher-web-helper-chrome-store.zip` | **Chrome Web Store / Edge Add-ons 提出用 ZIP** | MV3・`localhost` 除外済・`_locales` (en/ja) 込 |
| `monalauncher-web-helper-firefox-amo.zip` | **Firefox Add-ons (AMO) 提出用 ZIP** | MV3 + `background.scripts` + `gecko.id` + `gecko_android`（Android 対応）・`localhost` 除外済 |
| `store-icon-128.png` | ストア用アイコン | 128×128 PNG（96×96 本体＋周囲 16px 透過余白） |
| `promo-tile-440x280.png` | 小プロモーションタイル（推奨） | 440×280 PNG（不透明） |
| `screenshot-1-entry-1280x800.png` | スクリーンショット 1（ランチャー導入・認証画面） | 1280×800 PNG |
| `screenshot-2-launcher-1280x800.png` | スクリーンショット 2（エディション・WebGPU 設定画面） | 1280×800 PNG |
| `screenshot-3-settings-1280x800.png` | スクリーンショット 3（環境設定モーダル） | 1280×800 PNG |

- 公開プライバシーポリシー URL（稼働中）:
  `https://monalauncher-web.lolipop-now.app/privacy.html`

---

## 2. Chrome Web Store 提出手順

### 事前準備（初回のみ）
1. [Chrome Web Store デベロッパー ダッシュボード](https://chrome.google.com/webstore/devconsole) に Google アカウントでログイン
2. 初回登録料 **$5** を支払い、アカウントタブでデベロッパー名・連絡先メールアドレス（確認リンク承認）を設定

### パッケージアップロード
1. **「新しいアイテム」** → `store-assets/monalauncher-web-helper-chrome-store.zip` をアップロード

---

## 3. ストアの掲載情報（Listing）コピペ原稿

### 言語 / タイトル / 概要
- **デフォルトの言語**: `English`（`manifest.json` の `_locales` により英語・日本語の両方が自動認識されます）
- **アイテム名（Name）**:
  `MonaLauncher Web Helper`
- **概要（Summary / 132文字以内）**:
  - 英語: `Companion extension enabling MonaLauncher Web Edition to connect directly to official Mojang, Microsoft, Fabric, and Modrinth APIs.`
  - 日本語: `MonaLauncher Web Edition が公式 API へ直接接続するためのコンパニオン拡張機能です（非公式）。`

### 説明（Description）
> ※Chrome Web Store は英語版と日本語版で項目を切り替えて両方登録しておくと審査・ユーザー双方に親切です。

**英語（English）:**
```text
MonaLauncher Web Helper is a required companion extension for MonaLauncher Web Edition (https://monalauncher-web.lolipop-now.app/).

Because web browsers restrict cross-origin (CORS) access and browser preflight headers on official game, mod, and authentication APIs, this extension enables your browser to connect directly to official endpoints without routing your traffic or credentials through any developer-owned proxy server.

Key Functions:
• Direct CDN Asset Fetching: Adds permissive CORS/CORP headers for official Mojang, Fabric, and Modrinth asset CDNs exclusively when requested by MonaLauncher Web Edition.
• Direct Authentication Relay in Browser: Allows Microsoft Device Code login, Xbox Live authentication, and Mojang profile/session API calls directly between your browser and official Microsoft/Mojang servers.
• Zero Data Collection: No analytics, tracking, cookies, or personal data collection. All tokens and game files remain strictly inside your browser's local storage.
• Strictly Scoped: Runs only on https://monalauncher-web.lolipop-now.app/ and does not read or modify any other websites.

Privacy Policy: https://monalauncher-web.lolipop-now.app/privacy.html

Disclaimer: Unofficial companion extension. NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.
```

**日本語（Japanese）:**
```text
MonaLauncher Web Helper は、ブラウザ上で動作する「MonaLauncher Web Edition」(https://monalauncher-web.lolipop-now.app/) のための必須コンパニオン拡張機能です。

開発者側の中継プロキシサーバーを一切介さず、ユーザーのブラウザから Mojang・Microsoft・Xbox Live・Fabric・Modrinth の公式サーバーへ直接・安全に接続できるようにします。

主な機能：
• 公式アセット CDN への直接アクセス：対象サイトからのリクエストに限り、Mojang / Fabric / Modrinth CDN のクロスオリジン取得を有効化します。
• 公式認証・セッション API との直接通信：Microsoft Device Code ログイン、Xbox Live 認証、Mojang プロファイル・セッション API をブラウザから直接呼び出します。
• データ収集ゼロ：個人情報、アクセス解析、閲覧履歴、Cookie は一切収集・送信しません。認証トークンやダウンロードデータはすべてブラウザ内にローカル保存されます。
• 厳格な動作制限：https://monalauncher-web.lolipop-now.app/ 上でのみ動作し、他のウェブサイトには一切干渉しません。

プライバシーポリシー: https://monalauncher-web.lolipop-now.app/privacy.html

※非公式ツールです。Mojang AB および Microsoft Corporation の公式製品・提携サービスではありません。
```

### カテゴリ・その他項目
- **カテゴリ**: `ツール` / `Tools`（または `ユーティリティ` / `Productivity & Workflow` > `Developer Tools` もしくは `Tools`）
- **公式 URL / Homepage**: `https://monalauncher-web.lolipop-now.app/`
- **アイコン**: `store-assets/store-icon-128.png`
- **プロモーションタイル（小）**: `store-assets/promo-tile-440x280.png`
- **スクリーンショット**: `screenshot-1-entry-1280x800.png` 〜 `screenshot-3-settings-1280x800.png` を登録

---

## 4. プライバシー慣行（Privacy Practices）コピペ原稿

### 単一用途の説明（Single Purpose Description）
```text
Enables MonaLauncher Web Edition (https://monalauncher-web.lolipop-now.app/) to communicate directly from the user's browser with official Mojang, Microsoft, Fabric, and Modrinth endpoints by handling browser CORS and header constraints locally with zero third-party proxy servers.
```

### 権限の理由（Permission Justifications）

#### `declarativeNetRequestWithHostAccess`
```text
Required for two strictly scoped purposes:
1. A static rule (rules.json) attaches CORS/CORP response headers (Access-Control-Allow-Origin, Cross-Origin-Resource-Policy, Access-Control-Expose-Headers) only when the initiator domain is monalauncher-web.lolipop-now.app and the target is an official Mojang, Fabric, or Modrinth CDN host, allowing WebAssembly/SharedArrayBuffer workers inside MonaLauncher Web Edition to load official game and mod files directly.
2. A dynamic session rule removes Chrome's extension Origin and Referer headers exclusively on background fetch requests sent to official Microsoft, Xbox Live, and Mojang authentication/session endpoints so those servers accept requests directly from the user's browser instead of returning HTTP 403/405.
```

#### ホスト権限の理由（Host Permission Justification）
```text
Host permissions are strictly limited to the MonaLauncher web app itself and the official APIs it integrates with (no wildcard or unrelated websites):
- https://monalauncher-web.lolipop-now.app/*: Injects the minimal content bridge and restricts runtime messaging strictly to this trusted HTTPS origin.
- piston-meta.mojang.com, piston-data.mojang.com, libraries.minecraft.net, resources.download.minecraft.net: Direct browser download of official game manifests, JVM libraries, and client assets.
- meta.fabricmc.net, maven.fabricmc.net, api.modrinth.com, cdn.modrinth.com: Direct browser download of Fabric Loader metadata/JARs and open-source optimization mods.
- login.microsoftonline.com, user.auth.xboxlive.com, xsts.auth.xboxlive.com, api.minecraftservices.com, sessionserver.mojang.com, api.mojang.com, discovery.minecraftservices.com: Direct browser execution of Microsoft Device Code login, Xbox Live authentication, and Mojang profile/session lookups without sending user credentials through any developer relay server.
```

#### リモートコードの使用（Are you using remote code?）
- **`No, I am not using remote code`（いいえ、リモートコードは使用していません）** を選択
  - ※拡張機能本体（`background.js`, `content.js`, `rules.json`）に外部 JS 読み込み・`eval()` は一切含まれません。対象サイトのフロントエンドとは独立して、固定オリジンホワイトリストに対する `MONALAUNCHER_PING` / `MONALAUNCHER_FETCH` メッセージのみに応答します。

#### データ使用の開示（Data usage）
- **すべてのチェックボックスを未チェック（データ収集なし）**
- チェック項目「以下の認定を確認します…（販売しない・目的外使用しない 等）」× 3 に同意チェック
- **プライバシーポリシー URL**:
  `https://monalauncher-web.lolipop-now.app/privacy.html`

---

## 5. 審査担当者向けテスト手順（Distribution → Reviewer Notes / Testing Instructions）

> Chrome Web Store / Edge / Firefox の審査担当者が **Microsoft アカウントや有料ライセンス無しで 30 秒以内に動作確認できる手順** です。提出フォームの「テスト手順 / Reviewer Notes」に貼り付けてください。

```text
This extension only operates on https://monalauncher-web.lolipop-now.app/.
Please test without needing a Microsoft or paid game account by using the built-in Demo Mode:

1. Before installing the extension, open https://monalauncher-web.lolipop-now.app/ — notice the login/demo buttons are disabled and the "MonaLauncher Web Helper" gate prompts you to install the extension.
2. Install this extension and return to https://monalauncher-web.lolipop-now.app/ (or click the "Recheck" button).
3. The extension badge immediately displays "v1.0.0" connected and the login/demo buttons become enabled.
4. Click "デモでプレイ" (Play Demo) -> select Fabric or Vanilla -> click the primary Launch button and accept the Mojang EULA modal.
5. Open Chrome DevTools -> Network tab and observe that official manifest, library, and asset requests go directly from the browser to *.mojang.com, *.minecraft.net, *.fabricmc.net, and *.modrinth.com via the extension's DNR/CORS rules with zero third-party proxy servers.
(Optionally, clicking "Microsoftでログイン" demonstrates the direct Microsoft Device Code request to login.microsoftonline.com through the extension.)
```

---

## 6. Microsoft Edge Add-ons & Firefox Add-ons (AMO) への公開メモ

- **Microsoft Edge Add-ons（登録料無料）**:
  - [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/) から申請可能。
  - `store-assets/monalauncher-web-helper-chrome-store.zip` を**そのままアップロード**できます（同じ Chromium MV3 パッケージ）。
  - 掲載情報・プライバシー回答は上記の Chrome Web Store 用原稿をそのまま流用できます。
- **Firefox Add-ons / AMO（登録料無料）**:
  - [addons.mozilla.org/developers](https://addons.mozilla.org/developers/) から **`store-assets/monalauncher-web-helper-firefox-amo.zip`** をアップロードしてください。
  - 一覧公開（Listed）だけでなく、「非公開配布（Self-distributed / Unlisted）」を選べば Mozilla の自動＋軽量審査署名済み `.xpi` を即時発行してサイト上ですぐワンクリックインストール可能にすることもできます。

---

## 7. ストア承認後にランチャー UI のダウンロードリンクを更新する方法（任意）

Chrome Web Store で公開承認されると `https://chromewebstore.google.com/detail/<EXTENSION_ID>` の URL が発行されます。公開後にご希望であれば、`src/ui/launcher.ts` のボタンを「Chrome ウェブストアからインストール」へ切り替える対応も可能です。
