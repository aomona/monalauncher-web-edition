# AGENTS.md

MonaLauncher Web Edition (`mineweb`) で作業するエージェント向けのプロジェクト基本情報と運用ルールです。

## プロジェクト概要

- **名称**: MonaLauncher Web Edition (`mineweb`)
- **概要**: ブラウザ上で Minecraft: Java Edition **26.4** を動作させる Web ランチャー / ランタイム。CheerpJ 5.0 (Java 25)、WebGPU / WebGL2 レンダリングバックエンド、Fabric Loader 0.20.1、OPFS / IndexedDB 永続ストレージ、Modrinth Mod マネージャー、WebSocket-TCP マルチプレイ連携を備える。
- **技術スタック**: TypeScript 5.9, Vite 7, pnpm, Node 22+, Java 21+ (`javac --release 21` でシム JAR をビルド)
- **本番環境**: `https://monalauncher-web.lolipop-now.app/`（Lolipop Now プロジェクト ID: `01M96FS9HTTQQXC40K4T7XJEWM`）

## ディレクトリ構成

- `src/`: Web ランチャー・ランタイム本体
  - `src/launcher/`: CheerpJ 5.0 ローダー・ランタイムパッチ (`boot.ts`)、起動制御 (`launch.ts`)
  - `src/natives/`: WebGPU / WebGL2、SDL3、OpenAL、STB、FreeType、Shaderc/Spvc、WS-TCP ネットワーキングの JS ネイティブ実装
  - `src/mods/`: Modrinth v2 API クライアント (`modrinth.ts`)、IndexedDB Mod ストア (`store.ts`)、Fabric ローダー取得 (`fabric.ts`)
  - `src/mojang/`: Mojang マニフェスト・アセット・Microsoft/Mojang 認証・キャッシュ管理
  - `src/ui/`: ランチャー UI、Mod マネージャー (`modManager.ts`)、HUD・タッチ・ゲームパッド操作
  - `src/storage/`: OPFS SyncAccessHandle VFS / ストレージ管理
  - `src/wasm/` / `src/workers/`: Game / Render / Compute / Net Worker、Wasm カーネル
  - `src/i18n/`: 日本語・英語ローカライズ (`L(ja, en)`)
- `java-shim/`: ブラウザ実行用 Java シム（LWJGL 3.4.3 / SDL3 / OpenGL / WebGPU / Fabric・Vanilla 互換パッチ）
- `server-mod/`: サーバー側 WebSocket ブリッジ Mod・Calcite ネイティブプラグイン
- `extension/`: Mojang 認証・通信補助用ブラウザ拡張機能
- `packages/`: スタンドアロン WS-TCP プロキシ CLI (`monalauncher-proxy`)
- `public/`: ビルド済み JAR・プラグイン・拡張パッケージ等の静的配信物
- `scripts/`: ビルドスクリプト (`build-*.mjs`)、テスト (`*.test.mjs`)、署名検証 (`verify_shim_signatures.py`)
- `docs/`: 技術仕様書
  - `docs/cheerpj5-abi.md`: CheerpJ 5.0 (Java 25) ABI・クラスパス・スケジューリング契約
  - `docs/bridge-contracts.md`: JS-Java ネイティブブリッジ契約
  - `docs/websocket-server.md`: WebSocket-TCP サーバー/プロキシ仕様

## 主なコマンド

- 開発サーバー起動: `pnpm run dev`
- 型チェック: `npx tsc --noEmit`
- ユニットテスト実行:
  - `node --test scripts/mods-manager.test.mjs scripts/cheerpj-preempt.test.mjs scripts/texel-uploads.test.mjs scripts/ws-tcp-proxy.test.mjs`
  - 必要に応じ `scripts/java-unpack.test.mjs`, `scripts/section-visibility.test.mjs`
- LWJGL / 互換 JAR シム再ビルド: `pnpm run build:shim`
- フルビルド: `pnpm run build`（フロントエンド単体確認は `npx vite build`）
- 本番デプロイ: `pnpm run deploy`

## 開発・検証の重要な注意点

1. **CheerpJ 5.0 パッチ (`src/launcher/boot.ts`)**
   - `cj3.js` のシンボル名やスタックフレーム仕様を推測で書かないこと。必ず実ファイル (`https://cjrtnc.leaningtech.com/5.0/cj3.js`) を確認し、パッチ適用後に `node --check` で構文検証する。
   - ネイティブ ABI の注意点（例: Java `long` の戻り値は `bigint` ではなく JS `number` を返す等）は `docs/cheerpj5-abi.md` を参照する。
2. **Java シム (`java-shim/`) と `public/` のビルド成果物**
   - `java-shim/` を変更したら `pnpm run build:shim` で JAR を再ビルドし、対応する `public/*.jar` をあわせてコミットする。
   - `pnpm run build` / `pnpm run deploy` は ZIP タイムスタンプ変更だけで `public/` 内の未変更バイナリを汚すことがあるため、意図的に変更していない `public/` ファイルは `git checkout -- public/<file>` で戻してからコミットする。

## Git / コミットルール（必須）

- **変更ごとに必ずコミットすること。** 1 つの作業や修正・機能追加が完了するたびにこまめにコミットを作成する。
- 関連しない複数の変更を 1 コミットにまとめず、機能・修正単位で論理的にコミットを分ける。
- コミットメッセージは Conventional Commits 形式（例: `feat(mods): ...`, `fix(cheerpj): ...`, `fix(shim): ...`, `fix(ui): ...`, `docs: ...`）で簡潔かつ具体的に記述する。
- コミット前に `npx tsc --noEmit` と関連する `node --test` を実行し、ビルド・テストが通る状態であることを確認する。
- リモートへの `push` や本番 `deploy` は、ユーザーから明示的に指示があった場合に行う。
