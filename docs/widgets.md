# Muse Relay Dashboard widget

English · [日本語](widgets.ja.md)

Use Even Realities App 2.5.0 or later. Muse publishes one document to a source you control. The G2 Dashboard shows a Card and an Expanded view. The following steps apply to Muse Relay 0.4.13 Beta.

## Connect a source

| Source | What Muse updates | Setting in Muse Relay |
| --- | --- | --- |
| GitHub Gist | `muse-relay-widget.json` in your existing Gist, using its existing writer and preserving the other files | **Same as chat** |
| Reference HTTPS relay on Node, Docker, Cloudflare Workers, Pages or Sites | `PUT /v1/widget` using the relay’s `MUSE_TOKEN` | **Same as chat** |
| Your custom relay | The relay’s `GET /v1/widget` feed or a separate HTTPS JSON URL you agree on with Muse | **Same as chat** or **Separate URL** |

1. Publish a sample from Muse. Upgrade the reference relay if using Gadget mode. Your device firmware can keep running its existing version.
2. In Muse Relay, open **Settings → Dashboard widget**. Choose the source, enter its HTTPS URL and optional dedicated read key if needed, and save settings. Enable images in **Voice & images** for picture layouts. A separate URL can be set up without choosing a chat relay.
3. Select **Sync widget**. Once synced, return to the G2 Dashboard, open **Add widget** in the Even app, and add **Muse Relay**. Open the Card to check Expanded as well.
4. Give Muse the schedule and content you want. For example, ask it to update your commute forecast at 07:30 on weekdays. Muse needs access to the writer on the machine that will run the update.

The shared Beta syncs your source when you open Muse Relay and every 60 seconds while it is in view. The Dashboard uses the result cached in the Even app. Even Hub fixes the Widget data URL at packaging time. The manifest can send saved settings as request parameters, and Muse Relay uses that mapping to pair alerts. Your Gist or HTTPS feed stays on its current host. [Even Hub Widget fetch and settings behavior](https://hub.evenrealities.com/docs/build/widgets)

## Get an alert when Muse publishes an update

1. In the installed Beta, set up the source and sync it once. In **Settings → G2 update alerts**, tap **Set up widget alerts**.
2. In the Even app, allow Muse Relay notifications. If you skipped the prompt, go to **Settings → General → Notifications → Glasses**, enable **Glasses notifications**, then enable **Muse Relay** in **Sources → Plugins**. Enable **Display → Notification pop-ups** for the on-glasses pop-up.
3. Close Muse Relay and leave the Even app running with G2 connected. Reopen **G2 update alerts** to check the link. Tap **Queue a test alert** and close Muse Relay to check G2. If an alert is already waiting, it takes priority over the test.
4. Open **Ask Muse to send alerts**. Copy the alert key into the secret setting `MUSE_WIDGET_NOTIFY_KEY` used by your Muse publisher. Copy the request for Muse and add your preferences for when to notify you and what the title and message should say.
5. After an alert, open Muse Relay in Even Hub. Return to the Dashboard when sync completes. You can receive alerts with the Widget off the Dashboard.

Use **Disconnect alerts** to revoke the key and clear the pending alert. If you change phones, accounts or glasses, disconnect alerts and set up a new key. Update the key in your publisher as well. [Even Hub notification permissions and timing](https://hub.evenrealities.com/docs/build/notifications)

### Alert API for Muse

Have Muse send the alert after it successfully publishes a change worth notifying you about. This is the same step for Gist, reference relays and custom HTTPS. Send `PUT /api/widget-notification` on the setup guide host with `Authorization: Bearer <MUSE_WIDGET_NOTIFY_KEY>` and `Content-Type: application/json`. Use the actual publication time in Unix milliseconds as `updatedAt` and reuse that timestamp if you retry the same update.

```json
{
  "updatedAt": 1796688000000,
  "title": "Train change",
  "description": "Your next train leaves at 8:21 from platform 2."
}
```

The optional `title` is plain text on one line, up to 100 UTF-16 code units. The optional `description` is plain text up to 1,000 UTF-16 code units and can contain line breaks. The service uses standard wording for omitted fields. A request containing just `updatedAt` still works. [Alert endpoint](https://muse-relay-guide.spicy-cup-4319.chatgpt.site/api/widget-notification)

Keep the Widget document, source URL and relay credentials in your existing publication path. The alert service keeps one pending alert per setup for up to two hours. A newer update replaces the pending message when its wording changes. Updates with identical wording share the pending alert. The phone polls about every 60 seconds while the Even app is running and permissions are enabled. The app can defer delivery until you exit an active Plugin experience. Acknowledgment records handoff to the glasses.

HTTP 200 returns `{"queued":true}` for a newer revision or `{"queued":false}` for a retry or older revision. HTTP 404 means the setup is absent or expired. Reuse the same timestamp after a timeout or temporary server error. A setup expires after 90 days without another successful update or setup check. [Privacy notice](../PRIVACY.md)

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

Use this route when you want the Dashboard to fetch while the Muse Relay page is closed. The Widget must be on the Dashboard. Keep the Even app running and the phone able to reach your HTTPS host. The packer fixes the endpoint in your own Private EHPK. The Even app keeps the last successful display if the fetch fails or the app stops. [Even Hub refresh behavior](https://hub.evenrealities.com/docs/build/widgets#data-and-refresh-behavior)

1. On a reference relay, set `WIDGET_READ_SHA256` to the lowercase SHA-256 of a dedicated random read key. For example, use 32 random bytes represented as 64 hex characters, and hash the text without its trailing newline. The key is separate from your relay, Muse, device and hosting keys.
2. Build for your own Even Hub app identity. The endpoint must accept the native POST directly. For a sign-in gated host, use a phone-reachable HTTPS endpoint under your control that exposes the read-key-protected route.

```sh
npm ci
npm run pack -- --package-id com.example.musewidget --widget-endpoint https://relay.example.com/v1/widget/display
```

3. Install the EHPK as a Private build on your own Even Hub app. In **Settings → Dashboard widget**, save its read key and add the widget to the Dashboard. With Muse Relay closed, publish two distinct samples and allow at least 60 seconds for the refresh.

The Even app sends `POST /v1/widget/display` with `{"key":"…"}`. The reference route checks that key and returns `{"display":[...]}` using the same layouts. A custom HTTPS reader can use [`widgetDisplay`](../protocol/widget.mjs) to return this response, including from a Gist you read on your own server. The bundled Gist integration uses the shared Beta sync path.
