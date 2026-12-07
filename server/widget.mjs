import { WIDGET_KEY_PATTERN, WIDGET_MAX_BYTES, parseWidget, widgetDisplay } from '../protocol/widget.mjs';
import { equal, fail } from './core.mjs';

export const isWidgetRoute = path => path === '/v1/widget' || path === '/v1/widget/display';

async function authorizeDisplay(key, config) {
  const digest = config.widgetReadSha256;
  if (!/^[0-9a-f]{64}$/.test(digest || '') || digest === config.recoveryAdminSha256 ||
      digest === config.replySuggestionsWriterSha256) fail(404, 'widget_display_disabled');
  if (typeof key !== 'string' || !WIDGET_KEY_PATTERN.test(key) ||
      [config.relayToken, config.museToken, config.deviceToken].some(token => equal(token, key))) fail(401, 'unauthorized');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  if (!equal(hash, digest)) fail(401, 'unauthorized');
}

export async function handleWidget({ method, path, authorization, readJson, read, save }, config) {
  if (path === '/v1/widget/display') {
    if (method !== 'POST') fail(405, 'method_not_allowed');
    await authorizeDisplay((await readJson(512))?.key, config);
    return { display: widgetDisplay(await read()) };
  }
  if (method !== 'GET' && method !== 'PUT') fail(405, 'method_not_allowed');
  const token = method === 'PUT' ? config.museToken : config.relayToken;
  if (!equal(authorization, `Bearer ${token}`)) fail(401, 'unauthorized');
  if (method === 'GET') return read();
  const value = await readJson(WIDGET_MAX_BYTES);
  let widget = null;
  if (value !== null) {
    try { widget = parseWidget(value); }
    catch { fail(400, 'invalid_widget'); }
  }
  await save(widget);
  return { ok: true };
}
