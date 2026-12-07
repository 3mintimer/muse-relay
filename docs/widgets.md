# Muse Relay Dashboard widget

English · [日本語](widgets.ja.md)

Use Muse Relay 0.4.9 Beta and Even Realities App 2.5.0 or later. Muse publishes one document to a source you control. The G2 Dashboard shows a Card and an Expanded view of that document.

## Connect a source

| Source | What Muse updates | Setting in Muse Relay |
| --- | --- | --- |
| GitHub Gist | `muse-relay-widget.json` in your existing Gist, using its existing writer and preserving the other files | **Same source as chat** |
| Reference HTTPS relay on Node, Docker, Cloudflare Workers, Pages or Sites | `PUT /v1/widget` using the relay’s `MUSE_TOKEN` | **Same source as chat** |
| Your custom relay | The relay’s `GET /v1/widget` feed or a separate HTTPS JSON URL you agree on with Muse | **Same source as chat** or **Separate HTTPS URL** |

1. Publish a sample from Muse. Upgrade the reference relay if using Gadget mode. Your device firmware can keep running its existing version.
2. In Muse Relay, open **Settings → Dashboard widget**. Choose the source, enter its HTTPS URL and optional dedicated read key if needed, and save settings. Enable images in **Voice & images** for picture layouts. A separate URL can be set up without choosing a chat relay.
3. Select **Sync widget**. Once synced, return to the G2 Dashboard, open **Add widget** in the Even app, and add **Muse Relay**. Open the Card to check Expanded as well.
4. Give Muse the schedule and content you want. For example, ask it to update your commute forecast at 07:30 on weekdays. Muse needs access to the writer on the machine that will run the update.

The shared Beta syncs your source when you open Muse Relay and every 60 seconds while it is in view. The Dashboard uses the result cached in the Even app. If Muse Relay is closed, open it and wait for sync before returning to the Dashboard for new content. The required fixed Widget endpoint returns a static readiness response from the setup guide. It receives no source URL, credentials or published content. [Even Hub Widget fetch and settings behavior](https://hub.evenrealities.com/docs/build/widgets)

## Publishing contract

| `layout` | Fields besides `title` |
| --- | --- |
| `list` | `items`, with 1–4 objects containing `text` |
| `thumbnails` | Same list, with an optional `image` in each item |
| `text-image` | `text` followed by an optional `image` |
| `image-text` | Optional `image` followed by `text` |

```json
{
  "layout": "list",
  "title": "Morning commute",
  "items": [
    { "text": "Next train 08:21 · Platform 2" },
    { "text": "Rain after 17:00" }
  ]
}
```

Use a title of up to 80 UTF-16 code units, up to 180 per list item, and up to 640 for article text. Pictures are inline PNG base64 strings, up to 10,000 decoded bytes each. Use a 52 × 52 image for the best fit. Keep essential information in text for text-only settings and narrow Cards. The complete JSON can use up to 80,000 UTF-8 bytes.

- **Reference relay** uses the phone key for `GET /v1/widget` and the Muse writer key for `PUT /v1/widget`. A write replaces that one document. Publish JSON `null` to clear it.
- **Gist** uses the file body directly. Publish JSON `null` to clear the widget while keeping the file. Anyone with the URL of a secret Gist can read its contents. Older versions may remain in Gist history.
- **Custom HTTPS** returns this document or JSON `null` with HTTP 200. Serve the exact URL with no redirect and allow the Even WebView Origin in CORS. If a separate read key was configured, it is sent as `Authorization: Bearer …` to that URL. An existing chat connection uses its own configured authentication.

To check an update, publish a distinctive sample, verify sync in Muse Relay, then check Card and Expanded. Switch from an image layout to a text list to confirm the earlier pictures clear.

## Personal build with native polling

Use this route when you want the Dashboard to fetch while the Muse Relay page is closed. The Even app must still be running, and its phone must be able to reach your HTTPS host. The packer fixes the endpoint in your own Private EHPK.

1. On a reference relay, set `WIDGET_READ_SHA256` to the lowercase SHA-256 of a dedicated random read key. For example, use 32 random bytes represented as 64 hex characters, and hash the text without its trailing newline. The key is separate from your relay, Muse, device and hosting keys.
2. Build for your own Even Hub app identity. The endpoint must accept the native POST directly. For a sign-in gated host, use a phone-reachable HTTPS endpoint under your control that exposes the read-key-protected route.

```sh
npm ci
npm run pack -- --package-id com.example.musewidget --widget-endpoint https://relay.example.com/v1/widget/display
```

3. Install the EHPK as a Private build on your own Even Hub app. In **Settings → Dashboard widget**, save its read key and add the widget to the Dashboard. With Muse Relay closed, publish two distinct samples and allow at least 60 seconds for the refresh.

The Even app sends `POST /v1/widget/display` with `{"key":"…"}`. The reference route checks that key and returns `{"display":[...]}` using the same layouts. A custom HTTPS reader can use [`widgetDisplay`](../protocol/widget.mjs) to return this response, including from a Gist you read on your own server. The bundled Gist integration uses the shared Beta sync path.
