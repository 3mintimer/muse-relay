import app from '../../app.json';

export const releaseUpdate = {
  from: '0.4.1',
  to: app.version,
};

// The prerelease tag points to the exact public source of the bundled build.
const source = `https://github.com/3mintimer/muse-relay/blob/v${app.version}-beta.1/docs/`;

export function releaseUpdateRequest(japanese: boolean): string {
  const { from, to } = releaseUpdate;
  const suffix = japanese ? '.ja.md' : '.md';
  const references = ['protocol', 'relay-setup', 'spaces', 'widgets'].map(doc => source + doc + suffix).join('\n');
  const request = japanese ? `現在 Muse Relay ${to} を使っています。一般公開版 ${from} 以降の変更を確認し、今の接続で使う機能を新しい仕様に合わせてください。

1. まず、今動いている経路（Gist、Gadget、カスタム HTTPS など）、処理や配備の担当、実際のバージョンと対応済みの機能を確認してください。不明な点だけ私に聞いてください。会話の再取得、G2 の録音設定とスペース表示の改善はアプリ側で反映されます。

2. 私が現在使っている機能は必要な差分だけ適用してください。未使用の機能は希望を確認してから有効にしてください。
・Gadget のチャット付随情報の分離を使う場合は、回答側が [[Muse Relay G2 <id>]] を認識し、同じ依頼の情報を GET /v1/chat/context?request_id=<id> で取得できるようにしてから MUSE_CHAT_CONTEXT を有効にしてください。情報が取れないときは通常の会話を続けてください。
・Muse のチャット先を切り替える場合、Gadget は対応中継と対応ファームウェアまたは Linux アダプターが必要です。参考 AtomS3 / AtomS3 Lite は 0.1.9 から対応します。Gist は既存のハンドラーで行き先を管理します。カスタム HTTPS は対応時に限ります。
・ダッシュボードのウィジェットを使う場合は、Gist の muse-relay-widget.json、対応中継の PUT /v1/widget、または専用 HTTPS 配信元のうち今の構成に合う経路を使ってください。Even Realities アプリは 2.5.0 以降が必要です。
・私がウィジェットの更新通知を設定したら、知らせたい内容を公開した後に、更新時刻・見出し・本文をウィジェット仕様の更新通知 API に送ってください。通知用の鍵は Muse の秘密設定から使ってください。自分専用ビルドで自動取得する場合はウィジェット仕様の Private ビルド手順を使ってください。
・スペースの表示を組み合わせて使いたい場合は、スペースの作例を参考に、今の書き出し経路でサンプルを1件作ってください。

3. 適用前に既存設定とデータを退避し、同じ URL・認証・履歴・接続先を引き継いでください。鍵の値は会話に出さないでください。権限の範囲で必要な箇所だけ変更し、普通のチャットの往復と実際に変更した機能を確認してください。機器操作や管理者の権限が必要なら、渡せる手順を返してください。

最後に、対応済みだった点、変更・確認した点、私に残っている操作を短く教えてください。` : `I'm using Muse Relay ${to}. Review the changes since public release ${from} and bring the features I use on my current connection up to date.

1. Identify the running connection (Gist, Gadget, custom HTTPS, or another setup), who operates each component, the installed versions, and which features already work. Ask me only about details you cannot verify. Chat recovery, G2 recording settings, and Space display improvements are handled by the app.

2. Apply only the changes needed for features I already use. Ask before enabling any additional feature.
• For optional Gadget chat context, make sure the answering Muse recognizes [[Muse Relay G2 <id>]] and reads the matching turn via GET /v1/chat/context?request_id=<id> before enabling MUSE_CHAT_CONTEXT. Continue the chat normally when context is unavailable.
• Changing the Muse chat destination on Gadget needs a compatible relay and firmware or Linux adapter. The reference AtomS3 and AtomS3 Lite firmware supports it from 0.1.9. With Gist, keep managing the destination in the existing handler. With custom HTTPS, use this only if the relay supports it.
• For the Dashboard widget, use the path that fits my setup: muse-relay-widget.json in Gist, PUT /v1/widget on a compatible relay, or a separate HTTPS feed. The phone needs Even Realities App 2.5.0 or later.
• If I set up widget alerts, send the update timestamp, title and body to the alert API after publishing a change worth notifying me about. Read the alert key from the Muse secret settings. For native polling with a personal build, use the Private build instructions in the widget guide.
• If I want to combine formats in a Space, use the Space examples to make one sample through my existing export path.

3. Back up the current settings and data before changes. Keep the working URL, authentication, history, and chat destination. Keep secret values out of chat. Make the necessary changes within your access and verify a normal chat round trip and each changed feature. If a device step or admin access is needed, tell me what to do or forward.

Reply in the language I normally use. Briefly report what already worked, what you changed and verified, and anything I still need to do.`;
  return `${request}\n\n${references}`;
}
