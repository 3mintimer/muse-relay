import { dailyActor, readJson, RequestError } from './feedback.mjs';

export const widgetNotificationApi = '/api/widget-notification';
export const widgetNotificationPoll = '/widget/notifications';
export const widgetNotificationTest = '/api/widget-notification/test';

const DAY = 86_400_000;
const SETUP_LIFETIME = 90 * DAY;
const EVENT_LIFETIME = 2 * 60 * 60_000;
const keyPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const messages = {
  en: ['Widget updated', 'Open Muse Relay in Even Hub to sync your Dashboard widget.'],
  ja: ['ウィジェットに更新があります', 'Even HubでMuse Relayを開くと、ダッシュボードのウィジェットが同期されます。'],
  es: ['Widget actualizado', 'Abre Muse Relay en Even Hub para sincronizar tu widget.'],
  fr: ['Widget mis à jour', 'Ouvrez Muse Relay dans Even Hub pour synchroniser votre widget.'],
  de: ['Widget aktualisiert', 'Öffne Muse Relay in Even Hub, um dein Widget zu synchronisieren.'],
  it: ['Widget aggiornato', 'Apri Muse Relay in Even Hub per sincronizzare il widget.'],
  ko: ['위젯 업데이트', 'Even Hub에서 Muse Relay를 열어 대시보드 위젯을 동기화하세요.'],
  'zh-Hans': ['小组件已更新', '在 Even Hub 中打开 Muse Relay，同步仪表板小组件。'],
  'zh-Hant': ['小工具已更新', '在 Even Hub 中開啟 Muse Relay，同步儀表板小工具。'],
};
const empty = { notification: { available: false } };
const apiCors = { 'access-control-allow-origin': '*' };
const clearEvent = `UPDATE widget_notifications
  SET pending_id = NULL, pending_until = 0, pending_title = NULL, pending_description = NULL`;

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function recipientFor(request) {
  const id = request.headers.get('x-evenhub-recipient-id');
  if (id && id.length <= 256 && /^[\x21-\x7e]+$/.test(id)) return digest(`widget-recipient:${id}`);
}

async function enable(request, env, binding, writer, now) {
  const input = await readJson(request, 512);
  if (!input || typeof input.language !== 'string' || !Object.hasOwn(messages, input.language) || Object.keys(input).length !== 1) {
    throw new RequestError(400, 'invalid_language');
  }
  const db = env.DB;
  const renew = await db.prepare(`UPDATE widget_notifications SET language = ?, expires_at = ?
    WHERE binding = ? AND expires_at > ?`).bind(input.language, now + SETUP_LIFETIME, binding, now).run();
  if (Number(renew.meta?.changes) === 1) return;

  const day = Math.floor(now / DAY);
  const secret = env.FEEDBACK_RATE_SECRET;
  if (typeof secret !== 'string' || secret.length < 32) throw new RequestError(503, 'unavailable');
  const actor = await dailyActor(request, secret, day);
  const buckets = [[`widget:actor:${day}:${actor}`, 10], [`widget:total:${day}`, 300]];
  const budget = buckets.map(() => 'COALESCE((SELECT count FROM feedback_limits WHERE bucket = ?), 0) < ?').join(' AND ');
  const result = await db.batch([
    db.prepare('DELETE FROM widget_notifications WHERE binding = ? AND expires_at <= ?').bind(binding, now),
    db.prepare(`INSERT INTO widget_notifications (binding, writer, language, expires_at)
      SELECT ?, ?, ?, ? WHERE ${budget} ON CONFLICT(binding) DO NOTHING`)
      .bind(binding, writer, input.language, now + SETUP_LIFETIME, ...buckets.flat()),
    // SQLite changes() here is the immediately preceding INSERT/UPDATE on the same D1 batch.
    db.prepare(`INSERT INTO feedback_limits (bucket, count, expires_at)
      SELECT ?, 1, ? WHERE changes() = 1 UNION ALL SELECT ?, 1, ? WHERE changes() = 1
      ON CONFLICT(bucket) DO UPDATE SET count = feedback_limits.count + 1, expires_at = excluded.expires_at`)
      .bind(buckets[0][0], (day + 2) * 86_400, buckets[1][0], (day + 2) * 86_400),
    db.prepare(`DELETE FROM widget_notifications WHERE binding IN
      (SELECT binding FROM widget_notifications WHERE expires_at <= ? ORDER BY expires_at LIMIT 100)`).bind(now),
    db.prepare(`DELETE FROM feedback_limits WHERE bucket IN
      (SELECT bucket FROM feedback_limits WHERE expires_at <= ? ORDER BY expires_at LIMIT 200)`).bind(Math.floor(now / 1000)),
  ]);
  if (Number(result[1]?.meta?.changes) === 1) return;
  if (await db.prepare('SELECT 1 AS active FROM widget_notifications WHERE binding = ? AND expires_at > ?')
    .bind(binding, now).first('active')) return;
  throw new RequestError(429, 'rate_limited');
}

function notificationText(value, maximum, allowNewlines) {
  if (value === undefined) return null;
  if (typeof value !== 'string') throw new RequestError(400, 'invalid_notification_text');
  const text = value.replace(/\r\n?/g, '\n').trim();
  const checked = allowNewlines ? text.replaceAll('\n', '') : text;
  if (!text || text.length > maximum || /\p{Cc}/u.test(checked)) throw new RequestError(400, 'invalid_notification_text');
  return text;
}

async function writeEvent(request, db, writer, now) {
  const input = await readJson(request, 8192);
  const revision = input?.updatedAt;
  if (!Number.isSafeInteger(revision) || revision <= 0 || revision > now + 5 * 60_000) {
    throw new RequestError(400, 'invalid_revision');
  }
  if (Object.keys(input).some(field => !['updatedAt', 'title', 'description'].includes(field))) {
    throw new RequestError(400, 'invalid_fields');
  }
  const title = notificationText(input.title, 100, false);
  const description = notificationText(input.description, 1000, true);
  // A changed message gets a new ID so a late acknowledgment cannot clear it.
  const sameEvent = 'pending_id IS NOT NULL AND pending_until > ? AND pending_title IS ? AND pending_description IS ?';
  const expected = [now, title, description];
  const result = await db.prepare(`UPDATE widget_notifications
    SET last_revision = ?, expires_at = ?,
      pending_id = CASE WHEN ${sameEvent} THEN pending_id ELSE ? END,
      pending_until = CASE WHEN ${sameEvent} THEN pending_until ELSE ? END,
      pending_title = ?, pending_description = ?
    WHERE writer = ? AND expires_at > ? AND last_revision < ?`)
    .bind(revision, now + SETUP_LIFETIME, ...expected, `widget-${crypto.randomUUID()}`,
      ...expected, now + EVENT_LIFETIME, title, description, writer, now, revision).run();
  if (Number(result.meta?.changes) === 1) return true;
  if (await db.prepare('SELECT 1 AS active FROM widget_notifications WHERE writer = ? AND expires_at > ?')
    .bind(writer, now).first('active')) return false;
  throw new RequestError(404, 'setup_required');
}

async function queueTest(db, binding, now) {
  const result = await db.prepare(`UPDATE widget_notifications
    SET pending_id = ?, pending_until = ?, pending_title = NULL, pending_description = NULL
    WHERE binding = ? AND expires_at > ? AND recipient IS NOT NULL AND (pending_id IS NULL OR pending_until <= ?)`)
    .bind(`widget-${crypto.randomUUID()}`, now + EVENT_LIFETIME, binding, now, now).run();
  if (Number(result.meta?.changes) === 1) return true;
  if (await db.prepare('SELECT recipient FROM widget_notifications WHERE binding = ? AND expires_at > ?')
    .bind(binding, now).first('recipient')) return false;
  throw new RequestError(409, 'pairing_required');
}

async function api(request, env, now, isTest) {
  const allow = isTest ? 'POST, OPTIONS' : 'GET, POST, PUT, DELETE, OPTIONS';
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
    ...apiCors, 'access-control-allow-methods': allow, 'access-control-allow-headers': 'Authorization, Content-Type',
  } });
  try {
    const key = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!key) throw new RequestError(401, 'unauthorized');
    if (!env?.DB) throw new RequestError(503, 'unavailable');
    const db = env.DB;
    if (isTest) {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { ...apiCors, allow });
      return json({ queued: await queueTest(db, await digest(`widget-binding:${key}`), now) }, 200, apiCors);
    }
    if (request.method === 'PUT') return json({ queued: await writeEvent(request, db, await digest(`widget-writer:${key}`), now) }, 200, apiCors);
    const binding = await digest(`widget-binding:${key}`);
    if (request.method === 'POST') {
      const writer = await digest(`widget-publish:${key}`);
      await enable(request, env, binding, await digest(`widget-writer:${writer}`), now);
      const paired = !!(await db.prepare('SELECT recipient FROM widget_notifications WHERE binding = ?').bind(binding).first('recipient'));
      return json({ binding, writer, paired }, 200, apiCors);
    }
    if (request.method === 'GET') {
      const setup = await db.prepare('SELECT recipient FROM widget_notifications WHERE binding = ? AND expires_at > ?')
        .bind(binding, now).first();
      return json({ enabled: !!setup, paired: !!setup?.recipient }, 200, apiCors);
    }
    if (request.method === 'DELETE') {
      await db.prepare('DELETE FROM widget_notifications WHERE binding = ?').bind(binding).run();
      return json({ ok: true }, 200, apiCors);
    }
    return json({ error: 'method_not_allowed' }, 405, { ...apiCors, allow });
  } catch (error) {
    return json({ error: error instanceof RequestError ? error.message : 'unavailable' },
      error instanceof RequestError ? error.status : 503, apiCors);
  }
}

async function bindRecipient(request, db, binding, now) {
  const recipient = await recipientFor(request);
  if (!keyPattern.test(binding) || !recipient) return json({ ready: true });
  const row = await db.prepare('SELECT recipient FROM widget_notifications WHERE binding = ? AND expires_at > ?')
    .bind(binding, now).first();
  if (row?.recipient === recipient) return json({ ready: true });
  if (row && !row.recipient) {
    // Pair one recipient. Changes to the account, phone or glasses require a fresh setup.
    const result = await db.prepare(`UPDATE OR IGNORE widget_notifications SET recipient = ?
      WHERE binding = ? AND expires_at > ? AND recipient IS NULL`).bind(recipient, binding, now).run();
    if (Number(result.meta?.changes) === 1) return json({ ready: true });
  }
  return json({ error: 'pairing_required' }, 404);
}

async function poll(request, db, now) {
  const recipient = await recipientFor(request);
  if (!recipient) return json(empty);
  const input = await readJson(request, 100_000);
  const ids = input?.receivedIds;
  if (!Array.isArray(ids) || ids.length > 64 || !ids.every(id => typeof id === 'string' && id.length <= 256) || Object.keys(input).length !== 1) {
    throw new RequestError(400, 'invalid_acknowledgments');
  }
  if (ids.length) {
    await db.prepare(`${clearEvent}
      WHERE recipient = ? AND pending_id IN (${ids.map(() => '?').join(',')})`).bind(recipient, ...ids).run();
  }
  const event = await db.prepare(`SELECT language, pending_id, pending_until, pending_title, pending_description
    FROM widget_notifications WHERE recipient = ? AND expires_at > ? AND pending_id IS NOT NULL`)
    .bind(recipient, now).first();
  if (!event) return json(empty);
  if (event.pending_until <= now) {
    await db.prepare(`${clearEvent} WHERE recipient = ? AND pending_id = ?`).bind(recipient, event.pending_id).run();
    return json(empty);
  }
  const [title, description] = messages[event.language] ?? messages.en;
  return json({ notification: { available: true, id: event.pending_id,
    title: event.pending_title ?? title, description: event.pending_description ?? description } });
}

export async function handleWidgetNotification(request, env, url, now = Date.now()) {
  if (url.pathname === widgetNotificationApi || url.pathname === widgetNotificationTest) {
    return api(request, env, now, url.pathname === widgetNotificationTest);
  }
  try {
    if (url.pathname === widgetNotificationPoll) {
      if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, { allow: 'POST' });
      return await poll(request, env.DB, now);
    }
    return await bindRecipient(request, env.DB, url.searchParams.get('binding'), now);
  } catch (error) {
    return json({ error: error instanceof RequestError ? error.message : 'unavailable' },
      error instanceof RequestError ? error.status : 503);
  }
}
