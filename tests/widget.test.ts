import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { defaults } from '../src/core/config';
import { WidgetSync, widgetSource } from '../src/core/widget';
import { WIDGET_NOTIFICATION_BINDING_KEY, WidgetNotifications } from '../src/core/widget-notifications';
import { GistRelay } from '../src/relay/gist';
import { parseWidget, WIDGET_DISPLAY_KEY, WIDGET_FILE, widgetDisplay } from '../protocol/widget.mjs';

const example = { layout: 'list', title: '出発案内', items: [{ text: '次の電車 08:21' }] };

test('both Widget views bind the display slots and resolve their offline samples', async () => {
  const manifest = JSON.parse(await readFile(new URL('../public/widget/manifest.json', import.meta.url), 'utf8'));
  const layout = JSON.parse(await readFile(new URL('../public/widget/layout.json', import.meta.url), 'utf8'));
  const slots = widgetDisplay(parseWidget(example));
  assert.equal(manifest.config.display.source.localStorage, WIDGET_DISPLAY_KEY);
  assert.equal(manifest.config.notificationBinding.source.localStorage, WIDGET_NOTIFICATION_BINDING_KEY);
  assert.equal(manifest.data.request.query.binding.from, 'config.notificationBinding');
  assert.equal(manifest.notify.interval, 60);
  assert.equal(new URL(manifest.notify.endpoint).pathname, '/widget/notifications');
  const bound = new Set<number>();
  for (const [name, width] of [['card', 352], ['expanded', 576]] as const) {
    const view = layout[name], containers = [...view.textObject, ...view.imageObject];
    assert.equal(containers.length, view.containerTotalNum);
    for (const container of containers) {
      assert.ok(container.xPosition + container.width <= width);
      assert.ok(container.yPosition + container.height <= 288);
      const { from } = manifest.bindings[container.containerName];
      const slot = Number(/^config\.display\[(\d+)\]$/.exec(from)?.[1]);
      assert.equal(typeof slots[slot], 'string');
      assert.equal(typeof manifest.defaultData.config.display[slot], 'string');
      bound.add(slot);
    }
  }
  assert.equal(bound.size, slots.length);
  assert.match(slots[1], /次の電車/);
  assert.match(slots[5], /次の電車/);
});

test('Widget alerts store the binding in Even and reuse the setup key across a failed write', async t => {
  const values = new Map<string, string>();
  const binding = 'f'.repeat(64), writer = 'b'.repeat(64);
  let setupKey = '', failed = false, paired = false;
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    const path = new URL(url).pathname;
    const bearer = new Headers(request.headers).get('Authorization')?.slice('Bearer '.length);
    assert.match(bearer ?? '', /^[a-f0-9]{64}$/);
    if (path === '/api/widget-notification/test') {
      assert.equal(request.method, 'POST');
      assert.equal(bearer, setupKey);
      return Response.json({ queued: true });
    }
    assert.equal(path, '/api/widget-notification');
    if (request.method === 'POST') {
      setupKey ||= bearer!;
      assert.equal(bearer, setupKey);
      assert.deepEqual(JSON.parse(request.body as string), { language: 'ja' });
      return Response.json({ binding, writer, paired: false });
    }
    if (request.method === 'GET') {
      assert.equal(bearer, setupKey);
      return Response.json({ enabled: true, paired });
    }
    if (request.method === 'DELETE') assert.equal(bearer, setupKey);
    return Response.json({ ok: true });
  });
  const storage = {
    readStorage: async (key: string) => values.get(key) ?? '',
    writeStorage: async (key: string, value: string) => {
      if (key === WIDGET_NOTIFICATION_BINDING_KEY && !failed) {
        failed = true;
        throw new Error('Even storage is unavailable');
      }
      values.set(key, value);
    },
  };
  await assert.rejects(new WidgetNotifications(storage).enable('ja'), /Even storage/);
  const alerts = new WidgetNotifications(storage);
  await alerts.restore();
  assert.equal(alerts.key, writer);
  assert.equal(await alerts.status(), 'expired');
  assert.equal(await alerts.enable('ja'), false);
  assert.equal(values.get(WIDGET_NOTIFICATION_BINDING_KEY), binding);
  assert.equal(await alerts.status(), 'waiting');
  paired = true;
  assert.equal(await alerts.status(), 'linked');
  assert.equal(await alerts.test(), true);
  await alerts.disable();
  assert.equal(alerts.hasSetup, false);
  assert.equal(values.get(WIDGET_NOTIFICATION_BINDING_KEY), '');
  assert.equal(await alerts.status(), 'off');
});

test('Gist sync reads just its dedicated file and retains a complete conditional response', async t => {
  const gistId = '0123456789abcdef0123456789abcdef';
  let stage = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    assert.equal(url, 'https://api.github.com/gists/' + gistId);
    const headers = new Headers(request.headers);
    assert.equal(headers.get('Authorization'), 'Bearer synthetic-gist-test');
    assert.equal(request.redirect, 'error');
    if (++stage === 1) return Response.json({ files: { [WIDGET_FILE]: { content: JSON.stringify(example) } } }, { headers: { ETag: 'example' } });
    assert.equal(headers.get('If-None-Match'), 'example');
    if (stage === 2) return new Response(null, { status: 304 });
    if (stage === 3) return Response.json({ files: {}, truncated: true });
    return Response.json({ files: {} });
  });
  const gist = new GistRelay({ ...defaults, gistId, githubToken: 'synthetic-gist-test' });
  const { signal } = new AbortController();
  assert.deepEqual(await gist.widget(signal), example);
  assert.deepEqual(await gist.widget(signal), example);
  await assert.rejects(gist.widget(signal), /Incomplete Gist/);
  assert.equal(await gist.widget(signal), null);
});

test('Widget sync retains its last result on failure and clears it when the source changes', async t => {
  let stored = '', status = '', phase = 'ready';
  const caller = t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    assert.match(url, /^https:\/\/widget\.example\.com\//);
    assert.equal(new Headers(request.headers).get('Authorization'), 'Bearer synthetic-widget-test');
    if (phase === 'ready') return Response.json(example);
    return Response.json({}, { status: 503 });
  });
  const sync = new WidgetSync({
    read: async () => stored,
    write: async value => { stored = value; },
  }, value => { status = value?.status ?? ''; });
  t.after(() => sync.configure(undefined, false));
  const source = { ...defaults, widgetSource: 'https' as const, widgetUrl: 'https://widget.example.com/feed', widgetToken: 'synthetic-widget-test' };
  sync.configure(widgetSource(source), true);
  await sync.sync();
  assert.equal(status, 'ready');
  const good = stored;
  assert.ok(good.includes(example.title));
  assert.ok(!good.includes(source.widgetToken));
  phase = 'error';
  await sync.sync();
  assert.equal(status, 'error');
  assert.equal(stored, good);
  sync.configure(widgetSource({ ...source, widgetUrl: 'https://widget.example.com/new-feed' }), true);
  await sync.sync();
  assert.equal(status, 'error');
  assert.deepEqual(JSON.parse(stored).slice(1, 13), Array(12).fill(''));
  sync.configure(undefined, true);
  await sync.sync();
  assert.equal(caller.mock.callCount(), 3);
});
