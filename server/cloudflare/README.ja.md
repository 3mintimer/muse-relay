# Cloudflare Worker リレー参考実装

[English](README.md) · [日本語](README.ja.md)

公開する EvenHub アプリは全員共通です。このフォルダーは、各ユーザーが自分の HTTPS リレーを用意するための任意の参考実装です。個人の URL・鍵・Site ID は含みません。

```mermaid
flowchart LR
  G2["Even G2"] <--> Phone["共通 EvenHub アプリ"]
  Phone -->|"HTTPS / RELAY_TOKEN"| Worker["個人の Worker"]
  ATOM["自宅 ATOM S3"] -->|"外向き HTTPS / DEVICE_TOKEN"| Worker
  ATOM <--> SDK["Muse Gadget SDK"]
  Muse["本人の Muse"] -->|"画像・Spaces / MUSE_TOKEN"| Worker
  Worker <--> D1["D1: キュー・応答・受信途中データ"]
  Worker <--> R2["R2: 音声・画像"]
```

アプリが使う入口・出口は [protocol.md](../../docs/protocol.ja.md)、設定手順は [relay-setup.md](../../docs/relay-setup.ja.md) を参照してください。Worker と Node 版は `server/core.mjs` の検証・キュー・Muse 応答照合を共有します。位置共有に対応する [0.3.30 のソース](https://github.com/3mintimer/muse-relay/tree/v0.3.30-beta.1) からビルドしてください。配備専用リポジトリでビルドする場合は、同じ版の `server/` と `protocol/` を、ルート直下の兄弟ディレクトリとして配置します。これには `protocol/chat-location.mjs` と `protocol/space-controls.mjs` が含まれます。 別リポジトリでも下記のテストを実行する場合は、`tests/maintenance-contract.mjs` も同じ位置にコピーします。

## ビルド

プロジェクトルートで実行します。Node.js 22 以降が必要です。添付を含む検証には `node:sqlite` がある Node.js を使用します。

```sh
npm ci --prefix server/cloudflare
node server/cloudflare/build.mjs
node --test server/cloudflare/worker.test.mjs
```

| 出力 | 用途 |
|---|---|
| `server/cloudflare/dist/server/index.js` | 外部ランタイム依存のない Worker ESM。default export の `fetch` |
| `server/cloudflare/dist/.openai/drizzle/` | スキーマ変更 SQL・journal・snapshot |
| `server/cloudflare/drizzle/` | スキーマ変更の原本。適用後は編集せず次の migration を追加 |

別のデプロイ作業ディレクトリへ出力する場合:

```sh
node server/cloudflare/build.mjs --outdir /path/to/hosting-project/dist
```

この操作はビルドのみです。Site 作成、鍵登録、デプロイ、公開範囲の変更は行いません。ルートの EvenHub 用 `dist` は既定では使いません。

既存の Worker では、同じ D1・R2・ロール別キーを使って更新版を配備します。位置対応では新しいバインディングやシークレットを追加しません。確認には配備後に新しく送ったチャットを使います。更新前のキューにある依頼は、受け付けたときの形式で処理されます。[送信と位置の確認](../../docs/relay-setup.ja.md#relay-upgrade)

## ホスト側の設定

| 種別 | 名前 | 値 |
|---|---|---|
| D1 binding | `DB` | このリレー専用の D1 |
| R2 binding | `BUCKET` | このリレー専用の R2 |
| Secret | `RELAY_TOKEN` | スマートフォン用。32 文字以上のランダムな base64url 文字列 |
| Secret | `DEVICE_TOKEN` | ATOM 用。上記と別の値 |
| Secret | `MUSE_TOKEN` | Muse の出力用。上記と別の値 |
| Secret・任意 | `SONIOX_API_KEY` | Soniox の長期キー。端末には渡さない |
| Variable・任意 | `SONIOX_RELAY_LIVE` | WebSocket 対応ホストで中継側のリアルタイム文字起こしを使う場合に `true` |
| Variable | `ALLOWED_ORIGINS` | 許可 Origin のカンマ区切り。例: `https://app.example,http://127.0.0.1:*` |
| Variable・任意 | `PUBLIC_URL` | 自分の HTTPS URL。設定した場合は HTTPS であることを検証 |
| Variable・任意 | `GADGET_IMAGES_ENABLED` | 検証済みの機器で画像入力を使う場合だけ `true` |
| Variable・任意 | `MUSE_CHAT_CONTEXT` | [Muse VM の設定](../../docs/relay-setup.ja.md#gadget-chat-context)が済んだら `true` |
| Secret・任意 | `WIDGET_READ_SHA256` | [自分専用のウィジェット](../../docs/widgets.ja.md#自分専用-private-ビルドで自動取得する)で使う読み取りキーのハッシュ |

Origin は完全一致で照合します。Even iPhone のポートが起動ごとに変わる場合だけ、予約値 `http://127.0.0.1:*` を追加します。正規の `http://127.0.0.1` とその有効なポートに限定され、HTTPS・別ホスト・userinfo・パス・query・fragment は許可しません。応答の `Access-Control-Allow-Origin` は要求元の値をそのまま返します。一般の `*` は使えません。

`null` Origin は使用する EvenHub WebView がそれを送る場合だけ別途追加します。Origin の許可や OPTIONS の通過は認証を置き換えません。Origin がない ATOM/Muse クライアントを含め、データ用の HTTP API で役割別 Bearer 認証が必要です。

### ChatGPT Sites

サーバー機能付き Site としてデプロイします。作業ディレクトリの `.openai/hosting.json` に Site ID と `hosting.example.json` と同じ `"d1":"DB","r2":"BUCKET"` を設定します。Sites の packaging helper 用に `server/cloudflare/drizzle/` を作業ディレクトリの `drizzle/` にコピーしてください。Sites が migration を適用してから Worker をアップロードします。

Sites の所有者限定ゲートウェイを使う場合:

```text
Authorization: Bearer <役割別トークン>
OAI-Sites-Authorization: Bearer <本人のゲートウェイキー>
```

2 つのヘッダーを併用します。後者はホスト側で検証され、Worker の役割別認証を置き換えません。アプリ・ATOM・Muse に設定する値は各ユーザーのローカル設定です。CORS preflight は両ヘッダーを許可しますが、ホスト側の preflight 通過も確認が必要です。

### Cloudflare Workers

1. 自分の Cloudflare アカウントで D1 データベースと R2 バケットを作ります。プロジェクトルートの Wrangler 設定に Worker 名と `compatibility_date` を指定し、`main` を `server/cloudflare/dist/server/index.js` にします。D1 を `DB`、R2 を `BUCKET` に割り当て、D1 の `migrations_dir` は `server/cloudflare/drizzle` にします。[Wrangler の設定項目](https://developers.cloudflare.com/workers/wrangler/configuration/)
2. 対象の D1 に `npx wrangler d1 migrations apply DATABASE_NAME --remote` を実行します。`DATABASE_NAME` は自分のデータベース名に置き換えます。上の表の変数を設定し、`npx wrangler deploy` で配備します。用途別キーは Cloudflare ダッシュボードまたは `wrangler secret put` でシークレットに登録します。[D1 マイグレーション](https://developers.cloudflare.com/d1/reference/migrations/) · [Workers のシークレット](https://developers.cloudflare.com/workers/configuration/secrets/)

### Cloudflare Pages Functions

1. [Advanced mode](https://developers.cloudflare.com/pages/functions/advanced-mode/) を使い、`server/cloudflare/dist/server/index.js` のコピーを Pages の出力ディレクトリ直下に `_worker.js` として置きます。中継専用の Pages プロジェクトなら、このファイルが API の入口です。
2. Pages のデプロイ先環境に `DB` と `BUCKET` のバインディング、用途別シークレット、`ALLOWED_ORIGINS` を設定します。同じ D1 マイグレーションを先に適用し、Git 連携または `wrangler pages deploy` で配備します。[Pages のバインディング](https://developers.cloudflare.com/pages/functions/bindings/) · [Wrangler でのアップロード](https://developers.cloudflare.com/pages/get-started/direct-upload/#wrangler-cli)

デプロイ後は自分の HTTPS URL の `/health` で起動を確認し、アプリの「接続を確認」で認証付き `/v1/snapshot` の読み取りも確認します。アプリと ATOM には同じ中継 URL を設定し、用途別のキーを入力します。

## 中継側のリアルタイム文字起こし

Muse Relay 0.3.12 以降の「中継先で文字起こし」は、中継が `capabilities.live_transcription` を返す場合に録音中の字幕を表示します。Worker は `/v1/voice/live` で話者フィルター適用後の16 kHzモノラルPCMを受け取ります。サーバー側のキーで Soniox に接続して途中結果と確定文をアプリへ返し、アプリが通常の依頼経路で確定文を Muse に送ります。この機能を通知しない中継には送信時に WAV が届きます。

`SONIOX_API_KEY` をシークレットとして保存し、D1のマイグレーションを適用して `SONIOX_RELAY_LIVE=true` でデプロイします。ホストは WebSocket アップグレードを転送し、アプリの Origin を許可する必要があります。ブラウザーは WebSocket のサブプロトコル候補にスマートフォン用トークンを添えて Worker に接続します。`OAI-Sites-Authorization` ヘッダーを必須とする所有者限定ゲートウェイでは、ブラウザーの WebSocket 接続にそのヘッダーを付けられません。

ライブ接続と一時キー発行は合計で直近1分に5回までです。ライブ音声は転送中だけ保持し、D1やR2に書き込みません。短く話して指を離す前に字幕が届き、Muse側で入力が確定文として表示されることを確認します。

## 保存と同時実行

```mermaid
sequenceDiagram
  participant A as ATOM ポーリング A
  participant B as 同時ポーリング B
  participant D as D1
  A->>D: 現在 revision を読む
  B->>D: 同じ revision を読む
  A->>D: CAS + リース状態 + chunks を一括確定
  D-->>A: job
  B->>D: 旧 revision からの CAS
  D-->>B: 更新なし
  B->>D: 最新状態を再読込
  D-->>B: active lease あり → job:null
```

| 状態 | 保存方法・制限 |
|---|---|
| キュー・応答・event ID・部分 NDJSON・ACK 前イベント | D1。Worker をまたいで復元 |
| メタデータ | UTF-8 128 KiB ごとに base64 化した行。合計 8 MiB 上限 |
| 同時更新 | D1 `batch` で revision CAS と全 chunk 置換を原子的に実行。競合は最大 8 回再読込 |
| 音声・画像 | R2。リクエストごとに新しい不透明キー。D1 には参照とサイズのみ |
| 初回 request body 取得後のタイムアウト | 自動再配送しない。Muse が受信した可能性を表示 |
| 応答 | ACK の message ID と照合したイベントのみ表示 |

この構成は単独ユーザー・単独 ATOM 向けです。状態全体の CAS は小規模な利用を想定しており、多人数用の高スループットキューではありません。D1 の [batch transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch) と [行サイズ制限](https://developers.cloudflare.com/d1/platform/limits/) に合わせています。

## 添付と削除

| 対象 | 上限・削除条件 |
|---|---|
| HTTP JSON body | 2,000,000 bytes |
| WAV 音声 | デコード後 1,100,000 bytes。長い録音は8 kHz・8 bitモノラルPCMで最大120秒 |
| 画像 | 1 枚 250,000 bytes。PNG / JPEG / WebP |
| Spaces の画像 | 保存済みのスペース全体で合計 8 枚まで。書き込みごとに HTTP body 上限も適用 |
| キュー / 履歴 | 未完了 20 件、ジョブ記録は約 200 件、表示メッセージ 100 件 |
| 参照中の添付 | メッセージまたは Spaces が参照する間は保持 |
| 参照がなくなった添付・失敗したアップロード | 作成から 24 時間後に GC 対象 |
| 自動 GC | メディアを書いたリクエストの `waitUntil`。最大 80 件を確認し、最大 5 件削除 |
| 明示 GC | `POST /admin/gc` + `MUSE_TOKEN`。最大 80 件を確認し、最大 20 件削除 |

```json
{"ok":true,"deleted":5,"scanned":80,"grace_hours":24}
```

保持中の先頭オブジェクトだけを繰り返し調べないよう、確認済みの行を巡回します。1 回の GC で全件を消す保証はありません。24 時間の猶予、複数回の呼び出し、ホスト側の実行・容量制限により孤立した添付が残ることがあります。定期処理は自動登録しません。必要なら本人または Muse が `POST /admin/gc` を定期実行してください。利用しなくなったリレーの D1/R2 の削除、バックアップと保存期間は所有者が管理します。

画像出力と画像入力は別です。`POST /v1/messages` による Muse の画像出力、Spaces の画像表示は利用できます。Gadget を通す画像入力は実機未検証のため既定で無効です。Spaces は Muse が作成する読み取り用の構造化エクスポートです。直接の Muse Spaces API は仮定していません。

## 確認した範囲

SQLite/R2 代替による結合テストでは、同時リース競合、新しい Worker への引継ぎ、ACK 前イベント、分割された日本語、重複イベント、画像と Spaces、孤立添付の削除、ライブ字幕の認証・フレーム・回数制限を確認します。Node 参考実装は別途テストします。配備先でホスティングゲートウェイ、Soniox、Muse の接続を確認してください。

スキーマを変更するときだけ:

```sh
npm --prefix server/cloudflare run db:generate
```

生成された SQL がスキーマ変更だけであることを確認し、SQL と `drizzle/meta/` を一緒に保存してください。

## ATOM の診断と更新

管理者トークンを設定すると、自分の中継の `/maintenance` で端末の状態確認・復旧指示ができます。機種別 FW の配信も設定できます。[設定と操作手順](../../docs/atoms3.ja.md).
