import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalDb } from './local-db.mjs';
import { createGuide } from './worker.mjs';
import { widgetNotificationApi, widgetNotificationPoll, widgetNotificationTest } from './widget-notifications.mjs';

function fixture(t) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const DB = createLocalDb();
  t.after(() => DB.close());
  const guide = createGuide();
  const env = { DB, FEEDBACK_RATE_SECRET: randomBytes(32).toString('hex') };
  const fetch = (path, method, headers = {}, value) => guide.fetch(new Request(`https://example.com${path}`, {
    method, headers: { ...headers, ...(value === undefined ? {} : { 'content-type': 'application/json' }) },
    body: value === undefined ? undefined : JSON.stringify(value),
  }), env);
  const api = (method, key, value) => fetch(widgetNotificationApi, method, { authorization: `Bearer ${key}` }, value);
  const bind = (binding, recipient) => fetch(`/widget/status.json?binding=${binding}`, 'GET', { 'x-evenhub-recipient-id': recipient });
  const poll = (recipient, value = { receivedIds: [] }) => fetch(widgetNotificationPoll, 'POST', { 'x-evenhub-recipient-id': recipient }, value);
  return { api, bind, poll, fetch, DB, advance: milliseconds => { now += milliseconds; } };
}

test('Widget alerts pair a single recipient and retain a coalesced event until acknowledgment', async t => {
  const { api, bind, poll, advance, DB } = fixture(t);
  const admin = randomBytes(32).toString('hex');
  const setup = await api('POST', admin, { language: 'ja' });
  assert.equal(setup.status, 200);
  assert.equal(setup.headers.get('access-control-allow-origin'), '*');
  const { writer, binding, paired } = await setup.json();
  assert.equal(paired, false);
  assert.equal(new Set([writer, binding, admin]).size, 3);
  assert.equal((await api('PUT', admin, { updatedAt: Date.now() })).status, 404);
  assert.equal((await api('PUT', writer, { updatedAt: Date.now(), content: 'Rejected' })).status, 400);
  const firstRevision = Date.now();
  assert.deepEqual(await (await api('PUT', writer, { updatedAt: firstRevision })).json(), { queued: true });
  assert.equal((await (await poll('recipient-a')).json()).notification.available, false);
  assert.equal((await bind(binding, 'recipient-a')).status, 200);
  assert.equal((await bind(binding, 'recipient-b')).status, 404);
  assert.deepEqual(await (await api('GET', admin)).json(), { enabled: true, paired: true });
  assert.deepEqual(await (await api('GET', writer)).json(), { enabled: false, paired: false });
  const row = await DB.prepare('SELECT * FROM widget_notifications WHERE binding = ?').bind(binding).first();
  assert.ok(!JSON.stringify(row).includes(writer));
  assert.ok(!JSON.stringify(row).includes('recipient-a'));

  const response = await poll('recipient-a');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const event = (await response.json()).notification;
  assert.equal(event.available, true);
  assert.match(event.description, /Muse Relayを開く/);
  assert.equal((await (await poll('recipient-b', { receivedIds: [event.id] })).json()).notification.available, false);
  advance(1000);
  const secondRevision = Date.now();
  assert.deepEqual(await (await api('PUT', writer, { updatedAt: secondRevision })).json(), { queued: true });
  assert.deepEqual((await (await poll('recipient-a')).json()).notification, event);
  assert.equal((await (await poll('recipient-a', { receivedIds: [event.id] })).json()).notification.available, false);
  assert.deepEqual(await (await api('PUT', writer, { updatedAt: secondRevision })).json(), { queued: false });
  assert.deepEqual(await (await api('PUT', writer, { updatedAt: firstRevision })).json(), { queued: false });
  assert.equal((await (await poll('recipient-a', { receivedIds: [event.id] })).json()).notification.available, false);

  advance(1000);
  await api('PUT', writer, { updatedAt: Date.now() });
  const next = (await (await poll('recipient-a', { receivedIds: [event.id] })).json()).notification;
  assert.equal(next.available, true);
  assert.notEqual(next.id, event.id);
  await api('DELETE', writer);
  assert.equal((await (await poll('recipient-a')).json()).notification.id, next.id);
  advance(2 * 60 * 60_000);
  assert.equal((await (await poll('recipient-a')).json()).notification.available, false);
  await api('PUT', writer, { updatedAt: Date.now() });
  await api('DELETE', admin);
  assert.equal((await api('PUT', writer, { updatedAt: Date.now() })).status, 404);
  assert.equal((await (await poll('recipient-a')).json()).notification.available, false);
  assert.equal((await bind(binding, 'recipient-a')).status, 404);
});

test('new alert setups are rate limited independently of feedback', async t => {
  const { api, advance, poll } = fixture(t);
  for (let count = 0; count < 10; count++) {
    assert.equal((await api('POST', randomBytes(32).toString('hex'), { language: 'en' })).status, 200);
  }
  const admin = randomBytes(32).toString('hex');
  assert.equal((await api('POST', admin, { language: 'en' })).status, 429);
  assert.equal((await poll('recipient-a', { receivedIds: Array(65).fill('id') })).status, 400);
  advance(86_400_000);
  assert.equal((await api('POST', admin, { language: 'en' })).status, 200);
  advance(90 * 86_400_000);
  assert.deepEqual(await (await api('GET', admin)).json(), { enabled: false, paired: false });
});

test('Muse can send custom alert text without losing the newest message to an old acknowledgment or a test alert', async t => {
  const { api, bind, fetch, poll, advance, DB } = fixture(t);
  const admin = randomBytes(32).toString('hex');
  const { binding, writer } = await (await api('POST', admin, { language: 'ja' })).json();
  const test = key => fetch(widgetNotificationTest, 'POST', { authorization: `Bearer ${key}` });
  assert.equal((await test(admin)).status, 409);
  await bind(binding, 'recipient-a');
  assert.deepEqual(await (await test(admin)).json(), { queued: true });
  const initial = (await (await poll('recipient-a')).json()).notification;
  assert.match(initial.description, /Muse Relayを開く/);
  assert.equal((await test(writer)).status, 409);

  const payload = { updatedAt: Date.now(), title: ' 出発前の予定 ', description: '次の電車は8:21です。\r\nウィジェットで確認できます。' };
  assert.equal((await api('PUT', writer, payload)).status, 200);
  const actual = (await (await poll('recipient-a', { receivedIds: [initial.id] })).json()).notification;
  assert.notEqual(actual.id, initial.id);
  assert.equal(actual.title, '出発前の予定');
  assert.equal(actual.description, payload.description.replace('\r\n', '\n'));
  assert.equal((await (await poll('recipient-b')).json()).notification.available, false);
  assert.deepEqual(await (await test(admin)).json(), { queued: false });
  assert.deepEqual((await (await poll('recipient-a')).json()).notification, actual);
  assert.deepEqual(await (await api('PUT', writer, { ...payload, description: 'Different retry' })).json(), { queued: false });
  assert.deepEqual((await (await poll('recipient-a')).json()).notification, actual);

  advance(1000);
  for (const invalid of [{ title: '😀'.repeat(51) }, { title: 'line\nline' }, { title: null },
    { description: 'あ'.repeat(1001) }, { description: '\u0000text' }, { description: ' ' }]) {
    const rejected = await api('PUT', writer, { updatedAt: Date.now(), ...invalid });
    assert.equal(rejected.status, 400);
    assert.equal((await rejected.json()).error, 'invalid_notification_text');
  }
  await api('PUT', writer, { ...payload, updatedAt: Date.now() });
  assert.deepEqual((await (await poll('recipient-a')).json()).notification, actual);
  advance(1000);
  await api('PUT', writer, { updatedAt: Date.now(), description: '雨が降り始めました。' });
  const latest = (await (await poll('recipient-a', { receivedIds: [actual.id] })).json()).notification;
  assert.notEqual(latest.id, actual.id);
  assert.equal(latest.title, initial.title);
  assert.equal(latest.description, '雨が降り始めました。');
  await poll('recipient-a', { receivedIds: [latest.id] });
  assert.deepEqual({ ...await DB.prepare('SELECT pending_id, pending_title, pending_description FROM widget_notifications WHERE binding = ?').bind(binding).first() },
    { pending_id: null, pending_title: null, pending_description: null });

  advance(1000);
  await api('PUT', writer, { updatedAt: Date.now(), title: '期限切れテスト' });
  advance(2 * 60 * 60_000);
  assert.equal((await (await poll('recipient-a')).json()).notification.available, false);
  assert.equal(await DB.prepare('SELECT pending_title FROM widget_notifications WHERE binding = ?').bind(binding).first('pending_title'), null);
});
