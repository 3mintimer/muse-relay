// Run against the built phone app in Chrome. All relay traffic stays on the test server.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import app from '../app.json' with { type: 'json' };

async function openPhone(t, snapshot = { messages: [], spaces: [] }, settings = {}, nativeValues) {
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
  t.after(() => server.close());
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 660 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000);
  await page.addInitScript(({ initial, nativeValues }) => {
    const saved = JSON.stringify({ settings: {
      configured: true, language: 'en', relay: 'gadget', relayUrl: location.origin, relayToken: 'test', ...initial
    } });
    if (!localStorage.getItem('muse-relay-state-v1')) {
      localStorage.setItem('muse-relay-state-v1', saved);
    }
    if (nativeValues) {
      const values = { 'muse-relay-v1': saved, ...nativeValues };
      window.flutter_inappwebview = { async callHandler(_name, message) {
        const { method, data } = JSON.parse(message);
        if (method === 'getLocalStorage') return values[data.key] ?? '';
        if (method === 'setLocalStorage') { values[data.key] = data.value; return true; }
        return method === 'createStartUpPageContainer' ? 0 : true;
      } };
    }
  }, { initial: settings, nativeValues });
  await page.route('**/v1/snapshot', async route => {
    if (new URL(route.request().url()).pathname !== '/v1/snapshot') return route.continue();
    await route.fulfill({ json: await snapshot });
  });
  const url = 'http://127.0.0.1:' + server.httpServer.address().port;
  await page.goto(url);
  return { page, touch: await page.context().newCDPSession(page) };
}

async function drag(touch, start, end) {
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  // End with small, slow moves so Chrome's touch velocity tracker sees the
  // finger coming to rest before touchEnd on both Linux and macOS.
  for (const fraction of [0.35, 0.65, 0.85, 0.96, 1]) {
    const x = start.x + (end.x - start.x) * fraction;
    const y = start.y + (end.y - start.y) * fraction;
    await new Promise(resolve => setTimeout(resolve, 40));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
  }
  // Pause with the finger down so lifting it ends the drag without a fling.
  await new Promise(resolve => setTimeout(resolve, 180));
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// Locator.tap() scrolls offscreen elements into view. Require a reachable touch
// point first so the browser cannot rescue a broken WebView layout.
async function swipeToControl(touch, control) {
  const positions = [];
  for (let i = 0; i < 30; i++) {
    const position = await control.evaluate(async el => {
      // Read hit targets after the compositor has finished the preceding swipe.
      let top;
      do {
        top = el.getBoundingClientRect().top;
        await new Promise(requestAnimationFrame);
      } while (el.getBoundingClientRect().top !== top);
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const pane = el.closest('.app-scroll');
      if (!pane) return null; // A refresh replaced the control between frames.
      const area = pane.getBoundingClientRect();
      const upper = Math.max(0, area.top), lower = Math.min(visualViewport.height, area.bottom);
      const hit = document.elementFromPoint(x, y);
      const reachable = r.top >= upper && r.bottom <= lower && el.contains(hit);
      return { x, y, upper, lower, reachable, controlHeight: r.height, scrollTop: pane.scrollTop,
        hit: hit && [hit.tagName, hit.className] };
    });
    if (!position) continue;
    const { x, y, upper, lower, reachable } = position;
    if (reachable) return { x, y };
    positions.push(position);
    // Start in the page gutter. An input or slider under the finger can capture
    // a swipe, especially when the keyboard leaves only a short pane.
    const center = (upper + lower) / 2;
    const distance = Math.min((lower - upper) * 0.7, Math.max(40, Math.abs(center - y)));
    const startY = y > center ? center + distance / 2 : center - distance / 2;
    const endY = 2 * center - startY;
    await drag(touch, { x: 6, y: startY }, { x: 6, y: endY });
  }
  assert.fail(`Vertical swipes could not reach ${control}: ${JSON.stringify(positions.slice(-5))}`);
}

test('phone applies the Muse chat destination after editing and scrolling', { timeout: 45_000 }, async t => {
  const snapshot = { messages: [], spaces: [], chat_destination: { mode: 'default' },
    device: { connected: true, chat_destinations: true } };
  const { page, touch } = await openPhone(t, snapshot, { language: 'ja', theme: 'dark' });
  const writes = [];
  await page.route('**/v1/chat/destination', route => {
    assert.equal(route.request().method(), 'PUT');
    assert.equal(route.request().headers().authorization, 'Bearer test');
    snapshot.chat_destination = route.request().postDataJSON();
    writes.push(snapshot.chat_destination);
    return route.fulfill({ json: snapshot.chat_destination });
  });
  await page.setViewportSize({ width: 320, height: 660 });
  const button = name => page.getByRole('button', { name, exact: true });
  const group = page.locator('[data-group="destination"]');
  await button('設定').tap();
  const connection = page.locator('[data-group="connection"]');
  await connection.locator(':scope > summary').tap();
  await connection.getByRole('radio', { name: /GitHub Gist.*専用の中継機器なし/ }).check();
  assert.equal(await group.count(), 0);
  await connection.getByRole('radio', { name: /Muse Gadget SDK.*対応 ESP32 または Linux/ }).check();
  await connection.locator(':scope > summary').tap();
  await group.locator('summary').getByText('Muse のチャット先', { exact: true }).waitFor();
  await group.getByText('中継専用サイドチャット', { exact: true }).first().waitFor();
  await group.locator('summary').tap();
  const mode = group.getByRole('combobox', { name: 'チャット先' });
  const apply = button('チャット先を適用');
  assert.ok(await apply.isDisabled());
  await mode.selectOption('side');
  const input = group.getByRole('textbox', { name: 'サイドチャット ID' });
  await input.fill('invalid/id');
  assert.ok(await apply.isDisabled());
  await input.fill('work-chat-a');
  await input.focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 320 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await swipeToControl(touch, apply);
  await swipeToControl(touch, input);
  const point = await swipeToControl(touch, apply);
  await page.touchscreen.tap(point.x, point.y);
  await group.getByRole('status').filter({ hasText: '次に送るチャットから適用されます。' }).waitFor();
  assert.deepEqual(writes, [{ mode: 'side', session_id: 'work-chat-a' }]);
  assert.equal(await input.inputValue(), 'work-chat-a');
  assert.ok(await apply.isDisabled());
  await page.reload();
  await page.setViewportSize({ width: 390, height: 710 });
  await button('設定').tap();
  await group.locator('summary').getByText('サイドチャットを指定', { exact: true }).waitFor();
  await group.locator('summary').tap();
  assert.equal(await input.inputValue(), 'work-chat-a');
  await mode.selectOption('main');
  await apply.tap();
  await group.locator('summary').getByText('メインチャット', { exact: true }).waitFor();
  assert.deepEqual(writes, [{ mode: 'side', session_id: 'work-chat-a' }, { mode: 'main' }]);
});

test('a separate widget feed saves through the phone settings and keeps its key scoped to the URL', { timeout: 45_000 }, async t => {
  const { page, touch } = await openPhone(t, { messages: [], spaces: [] }, { language: 'ja', theme: 'dark' });
  await page.setViewportSize({ width: 320, height: 640 });
  const button = name => page.getByRole('button', { name, exact: true });
  const group = page.locator('[data-group="widget"]');
  await button('設定').tap();
  await group.locator('summary').tap();
  await group.getByRole('combobox', { name: '表示元' }).selectOption('https');
  const url = group.getByRole('textbox', { name: 'ウィジェットの HTTPS URL' });
  const key = group.locator('#setting-widgetToken');
  await url.fill('https://widget.example.com/feed');
  await key.fill('synthetic-widget-read-key');
  await key.focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 330 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  const sync = button('ウィジェットを同期');
  const alerts = button('更新通知を設定');
  const guide = group.getByRole('link', { name: 'ウィジェットの使い方' });
  await swipeToControl(touch, guide);
  await swipeToControl(touch, url);
  await swipeToControl(touch, guide);
  assert.ok(await sync.isDisabled());
  const save = button('設定を保存');
  assert.ok(await save.evaluate(control => {
    const { left, top, width, height, bottom } = control.getBoundingClientRect();
    return bottom <= visualViewport.height && control.contains(document.elementFromPoint(left + width / 2, top + height / 2));
  }), 'the fixed save button must be reachable above the keyboard');
  await save.tap();
  await page.getByRole('status').filter({ hasText: 'このブラウザーに設定を保存しました。' }).waitFor();
  await page.reload();
  await button('設定').tap();
  await group.locator('summary').tap();
  assert.equal(await url.inputValue(), 'https://widget.example.com/feed');
  assert.equal(await key.inputValue(), 'synthetic-widget-read-key');
  const alertGroup = page.locator('[data-group="widget-alerts"]');
  assert.ok(await alertGroup.locator('summary').getByText('未設定', { exact: true }).isVisible());
  assert.equal(await alerts.isVisible(), false);
  await alertGroup.locator('summary').tap();
  const alertPoint = await swipeToControl(touch, alerts);
  assert.ok(await alerts.isEnabled());
  await page.touchscreen.tap(alertPoint.x, alertPoint.y);
  await page.getByRole('alert').filter({ hasText: 'Even アプリで Muse Relay を開いてください。' }).waitFor();
  await url.fill('https://widget.example.com/other');
  await page.waitForFunction(() => document.querySelector('#setting-widgetToken')?.value === '');
  assert.equal(await key.inputValue(), '');
  assert.ok(await sync.isDisabled());
});

test('phone separates the glasses link, test alert, and Muse instructions for an existing setup', { timeout: 45_000 }, async t => {
  const admin = 'a'.repeat(64), writer = 'b'.repeat(64);
  const { page, touch } = await openPhone(t, undefined, { language: 'ja', theme: 'light', widgetSource: 'relay' }, {
    'muse-relay-widget-notification-setup': JSON.stringify({ admin, writer }),
    'muse-relay-widget-notification-binding': 'c'.repeat(64),
  });
  const requests = [];
  let paired = false;
  await page.route('**/v1/widget', route => route.fulfill({ json: { layout: 'list', title: '朝のおすすめ', items: [{ text: '8:21の電車' }] } }));
  await page.route('**/api/widget-notification**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST',
      'access-control-allow-headers': 'Authorization, Content-Type' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    assert.equal(request.headers().authorization, 'Bearer ' + admin);
    requests.push([request.method(), path]);
    return route.fulfill({ headers, json: path.endsWith('/test') ? { queued: true } : { enabled: true, paired } });
  });
  await page.setViewportSize({ width: 320, height: 660 });
  await page.evaluate(() => {
    window.copiedAlertText = '';
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) { window.copiedAlertText = value; } } });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const group = page.locator('[data-group="widget-alerts"]');
  const summary = group.locator(':scope > summary');
  const muse = group.locator('[data-group="widget-alert-muse"]');
  await button('設定').tap();
  await summary.tap();
  await summary.getByText('連携待ち', { exact: true }).waitFor();
  assert.equal(await button('テスト通知を送る').count(), 0);
  paired = true;
  await button('連携状態を確認').tap();
  await summary.getByText('連携済み', { exact: true }).waitFor();
  assert.equal(await button('通知用の鍵をコピー').isVisible(), false);
  const testPoint = await swipeToControl(touch, button('テスト通知を送る'));
  await page.touchscreen.tap(testPoint.x, testPoint.y);
  await group.getByRole('status').filter({ hasText: 'テスト通知を予約しました' }).waitFor();
  await muse.locator('summary').tap();
  const copy = button('Museへの依頼文をコピー');
  const copyPoint = await swipeToControl(touch, copy);
  await page.touchscreen.tap(copyPoint.x, copyPoint.y);
  await group.getByRole('status').filter({ hasText: 'Muse に貼り付けてください' }).waitFor();
  const prompt = await page.evaluate(() => window.copiedAlertText);
  assert.match(prompt, /updatedAt.+title.+description/);
  assert.ok(!prompt.includes(writer));
  assert.ok(!prompt.includes(admin));
  assert.deepEqual(requests, [
    ['GET', '/api/widget-notification'], ['GET', '/api/widget-notification'], ['POST', '/api/widget-notification/test'],
  ]);
  await page.setViewportSize({ width: 430, height: 810 });
  assert.ok(await page.locator('.app-scroll').evaluate(el => el.scrollWidth === el.clientWidth));
});

test('a dashboard request combines display formats, survives editing and sends only on user request', { timeout: 45_000 }, async t => {
  const { page, touch } = await openPhone(t);
  const posts = [];
  await page.route('**/v1/requests', route => { posts.push(route.request().method()); return route.fulfill({json:{}}); });
  const button = name => page.getByRole('button', {name, exact:true});
  await button('Spaces').tap();
  await button('Add').tap();
  await button('Ask Muse to create').tap();
  assert.equal(await page.getByLabel('Name', {exact:true}).inputValue(), 'Daily dashboard');
  assert.deepEqual(await page.getByRole('switch').count(), 3);
  for (const name of ['Cards','List','Text','Value or status']) assert.ok(await page.getByLabel(name, {exact:true}).isChecked());
  const formats = page.getByRole('checkbox');
  for (const input of await formats.all()) await input.uncheck();
  const create = button('Create request');
  assert.ok(await create.isDisabled());
  const action = page.getByRole('switch', {name:'Button', exact:true});
  await action.check();
  assert.ok(await create.isEnabled());
  await action.uncheck();
  for (const input of await formats.all()) await input.check();
  await page.getByText('Image display is off. Captions will be shown.').waitFor();
  const purpose = page.getByLabel('Purpose', {exact:true});
  await purpose.fill('Read my next event and remaining tasks.');
  await purpose.focus();
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', {configurable:true, value:320});
    visualViewport.dispatchEvent(new Event('resize'));
  });
  await swipeToControl(touch, create);
  await swipeToControl(touch, purpose);
  const point = await swipeToControl(touch, create);
  await page.touchscreen.tap(point.x, point.y);
  const prompt = page.getByRole('textbox', {name:'Request for Muse'});
  const value = await prompt.inputValue();
  assert.match(value, /Read my next event and remaining tasks/);
  assert.match(value, /layout:"cards".+one line per entry/);
  assert.match(value, /Omit control from every item/);
  assert.match(value, /image:\{mime,data_base64,name\}/);
  await button('Edit').tap();
  assert.equal(await page.locator('.space-format-grid input:checked').count(), 5);
  await create.tap();
  await button('Add to chat draft').tap();
  assert.equal(await page.getByLabel('Message', {exact:true}).inputValue(), value);
  assert.deepEqual(posts, []);
});

test('received dashboard cards show lists, values, text and relay images without sending commands', async t => {
  const snapshot = { messages:[], spaces:[{id:'dashboard', title:'Briefing', layout:'cards', items:[
    {id:'agenda', title:'Agenda', text:'• Meeting\n• Library'},
    {id:'remaining', title:'Remaining tasks', text:'3 tasks'},
    {id:'map', title:'Map', text:'Meet at the north entrance.', image_file:'map.png'}
  ]}] };
  const {page} = await openPhone(t, snapshot, {images:true, theme:'dark'});
  const posts = [];
  await page.route('**/v1/requests', route => { posts.push(route.request().method()); return route.fulfill({json:{}}); });
  await page.route('**/v1/files/map.png', route => route.fulfill({json:{name:'Map', mime:'image/png',
    data_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}}));
  const button = name => page.getByRole('button', {name, exact:true});
  await button('Spaces').tap();
  await button('Add').tap();
  await button('Add an exported space').tap();
  await button('Refresh to receive').tap();
  await button('Add').tap();
  await button('Done').tap();
  await button('Briefing').tap();
  assert.deepEqual(await page.locator('.space-item li').allTextContents(), ['Meeting','Library']);
  assert.equal(await page.locator('.space-item').count(), 3);
  await page.getByText('3 tasks', {exact:true}).waitFor();
  await page.getByText('Meet at the north entrance.', {exact:true}).waitFor();
  await button('Load image').tap();
  const image = page.getByRole('img', {name:'Map'});
  await image.waitFor();
  assert.ok(await image.evaluate(async img => { await img.decode(); return img.naturalWidth > 0; }));
  assert.deepEqual(posts, []);
});

test('chat history scrolls to the oldest message and back to the composer', { timeout: 30_000 }, async t => {
  const messages = Array.from({ length: 8 }, (_, i) => ({
    id: 'test-' + i, from: 'Muse', type: 'text', text: 'Fixture message ' + i, ts: i + 1
  }));
  const first = ['Go ahead','Check the budget','Skip this plan'];
  const second = ['Use that budget','Review transport','Decide later'];
  Object.assign(messages[3], {from:'You'});
  Object.assign(messages[4], {reply_to:messages[3].id, reply_suggestions:first});
  Object.assign(messages[5], {from:'You', text:first[1]});
  Object.assign(messages[6], {reply_to:messages[5].id, reply_suggestions:second});
  Object.assign(messages[7], {from:'You', text:second[0]});
  const { page, touch } = await openPhone(t, { messages, spaces: [], capabilities:{reply_suggestions:true} }, {suggestionMode:'auto'});
  const oldest = page.getByRole('article').filter({ hasText: 'Fixture message 0' });
  const markRead = oldest.getByRole('button', { name: 'Mark read', exact: true });
  await markRead.waitFor();
  for (const chosen of [first[1], second[0]]) assert.equal(await page.getByText(chosen, {exact:true}).count(), 1);
  for (const unused of [first[0], first[2], second[1], second[2]]) assert.equal(await page.getByText(unused, {exact:true}).count(), 0);
  const { x, y } = await swipeToControl(touch, markRead);
  await page.touchscreen.tap(x, y);
  await oldest.getByText('Read', { exact: true }).waitFor();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const entry = await swipeToControl(touch, composer);
  await page.touchscreen.tap(entry.x, entry.y);
  assert.ok(await composer.evaluate(field => field === document.activeElement));
});

for (const [mode, theme] of [['gadget', 'dark'], ['custom', 'light'], ['custom', 'dark']]) {
  test(`${mode} settings scroll with the keyboard open and Save survives a relay refresh (${theme})`, { timeout: 30_000 }, async t => {
    // Hold the first real poll until a finger is on Save.
    const poll = Promise.withResolvers();
    const { page, touch } = await openPhone(t, poll.promise, { relay: mode, customRelayUrl: 'http://127.0.0.1', customRelayToken: 'test' });
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await page.locator('[data-group="display"] > summary').tap();
    await page.getByLabel('Theme', { exact: true }).selectOption(theme);
    await page.locator('[data-group="connection"] > summary').tap();
    const token = page.getByLabel(mode === 'custom' ? 'Phone access token (optional)' : 'Phone access token', { exact: true });
    await token.tap();
    await token.fill('test');

    // Model a WebView where only the visual viewport shrinks for the keyboard
    // and swiping the document itself cannot reveal content below the viewport.
    assert.ok(await token.evaluate(el => document.activeElement === el && el.closest('details').open),
      'the keyboard scenario starts with the connection field open and focused');
    await page.evaluate(() => {
      for (const element of [document.documentElement, document.body]) {
        element.style.height = '100%';
        element.style.overflow = 'hidden';
      }
      Object.defineProperty(visualViewport, 'height', { configurable: true, value: 320 });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    const last = page.getByRole('button', { name: 'Remove saved connection details' });
    await swipeToControl(touch, last);
    assert.ok(await last.isEnabled());
    await swipeToControl(touch, token);

    const save = page.getByRole('button', { name: 'Save settings', exact: true });
    const { x, y, reachable } = await save.evaluate(button => {
      const r = button.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, reachable: r.bottom <= visualViewport.height && button.contains(document.elementFromPoint(x, y)) };
    });
    assert.ok(reachable, 'Save stays above navigation while the keyboard is open');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    const response = page.waitForResponse(res => new URL(res.url()).pathname === '/v1/snapshot');
    poll.resolve({ messages: [], spaces: [] });
    await (await response).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.getByText('Settings saved in this browser.', { exact: true }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await page.locator('[data-group="display"] > summary').tap();
    assert.equal(await page.getByLabel('Theme', { exact: true }).inputValue(), theme);
  });
}

test('recording target follows the G2 microphone and survives a settings save', async t => {
  const {page} = await openPhone(t, undefined, {speakerFilter:'other'});
  const open = async () => {
    await page.getByRole('button', {name:'Settings', exact:true}).tap();
    await page.locator('[data-group="voice"] > summary').tap();
  };
  await open();
  const target = page.getByLabel('Record voices', {exact:true});
  assert.deepEqual(await target.locator('option').allTextContents(), ['Me + unclassified','Only me','Me + others','All voices']);
  assert.equal(await target.inputValue(), 'self-plus');
  await target.selectOption('self');
  const mic = page.getByLabel('Microphone', {exact:true});
  await mic.selectOption('phone');
  assert.equal(await target.count(), 0);
  await mic.selectOption('glasses');
  assert.equal(await target.inputValue(), 'self');
  await page.getByRole('button', {name:'Save settings', exact:true}).tap();
  await page.getByText('Settings saved in this browser.', {exact:true}).waitFor();
  await page.reload();
  await open();
  assert.equal(await target.inputValue(), 'self');
});

test('custom setup checks the snapshot and exchanges chat over an anonymous HTTP subpath', { timeout: 45_000 }, async t => {
  const calls = [];
  const messages = [];
  const relay = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, OAI-Sites-Authorization');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
    calls.push({ path: req.url, auth: req.headers.authorization, hosting: req.headers['oai-sites-authorization'] });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/locked/v1/snapshot') { res.writeHead(401).end('{}'); return; }
    if (req.url === '/invalid/v1/snapshot') { res.end('{}'); return; }
    if (req.url === '/muse/v1/snapshot') { res.end(JSON.stringify({ messages })); return; }
    if (req.url === '/muse/v1/requests' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = JSON.parse(Buffer.concat(chunks));
      messages.push({ id: 'muse_example', from: 'Muse', type: 'text', text: 'Reply to ' + request.text, ts: request.created_at + 1, reply_to: request.id });
      res.writeHead(202).end(JSON.stringify({ accepted: true, id: request.id })); return;
    }
    res.writeHead(404).end('{}');
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  t.after(() => { relay.closeAllConnections(); return new Promise(resolve => relay.close(resolve)); });
  const base = 'http://127.0.0.1:' + relay.address().port;
  const { page } = await openPhone(t, { messages: [] }, { configured: false });
  await page.locator('input[value="custom"]').check();
  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.tap();
  const url = page.getByLabel('Base URL', { exact: true });
  const check = page.getByRole('button', { name: 'Check connection', exact: true });
  const save = page.getByRole('button', { name: 'Save and open', exact: true });
  const back = page.getByRole('button', { name: 'Back', exact: true });
  for (const [path, error] of [['/locked', 'HTTP 401'], ['/invalid', 'Relay messages missing'], ['/muse/', null]]) {
    await url.fill(base + path);
    assert.equal(await page.getByLabel('Phone access token (optional)', { exact: true }).inputValue(), '');
    await next.tap(); await next.tap(); await check.tap();
    if (error) {
      await page.getByRole('alert').filter({ hasText: error }).first().waitFor();
      assert.ok(await save.isDisabled());
      await back.tap(); await back.tap();
    }
  }
  await save.tap();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('custom chat');
  await page.getByRole('button', { name: 'Send', exact: true }).tap();
  await page.getByText('Reply to custom chat', { exact: true }).waitFor();
  assert.equal(calls.filter(call => call.path === '/muse/v1/requests').length, 1);
  assert.ok(calls.every(call => call.auth === undefined && call.hosting === undefined));
  await page.reload();
  await page.getByText('Custom relay server connected', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await page.locator('[data-group="connection"] > summary').tap();
  assert.equal(await url.inputValue(), base + '/muse');
  await page.locator('input[value="gadget"]').check();
  const gadgetUrl = page.getByLabel('Relay server URL', { exact: true });
  assert.equal(await gadgetUrl.inputValue(), new URL(page.url()).origin);
  assert.equal(await page.getByLabel('Phone access token', { exact: true }).inputValue(), 'test');
  await check.tap();
  await page.getByRole('button', { name: 'Save settings', exact: true }).tap();
  await page.getByRole('button', { name: 'Chat', exact: true }).tap();
  await page.getByText('No messages yet', { exact: true }).waitFor();
  assert.equal(await page.getByText('Reply to custom chat', { exact: true }).count(), 0);
});

test('swiping the head-angle chart scrolls the page and dragging the marker adjusts the angle', { timeout: 30_000 }, async t => {
  const { page, touch } = await openPhone(t);
  await page.getByRole('button', { name: 'Settings', exact: true }).tap();
  await page.locator('[data-group="head-wake"] > summary').tap();
  await page.getByLabel('Raise head to wake', { exact: true }).check();
  const chart = page.getByRole('slider', { name: 'Head-up display' });
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  const start = { x: box.x + box.width * 0.4, y: box.y + box.height * 0.7 };
  const angle = await chart.getAttribute('aria-valuenow');
  const before = await page.locator('.app-scroll').evaluate(el => el.scrollTop);
  await drag(touch, start, { x: start.x, y: start.y - 90 });
  await page.waitForFunction(top => document.querySelector('.app-scroll').scrollTop > top + 20, before, { timeout: 5000 });
  assert.equal(await chart.getAttribute('aria-valuenow'), angle);

  const handle = chart.locator('.angle-handle');
  await handle.scrollIntoViewIfNeeded();
  const marker = await handle.boundingBox();
  const center = { x: marker.x + marker.width / 2, y: marker.y + marker.height / 2 };
  await drag(touch, center, { x: center.x - 20, y: center.y - 35 });
  assert.ok(Number(await chart.getAttribute('aria-valuenow')) > Number(angle));
});

test('importing 16 numbered frames preserves playback order after reload and a failed replacement', async t => {
  const {page}=await openPhone(t,undefined,{images:true});
  const settings=async()=>{
    await page.getByRole('button',{name:'Settings',exact:true}).tap();
    await page.locator('[data-group="avatar"] > summary').tap();
  };
  const assets=page.locator('[data-group="avatar-assets"] > summary');
  await settings();
  await assets.tap();
  await page.getByRole('button',{name:'Ask Muse for animations'}).tap();
  const request = await page.getByRole('textbox',{name:'Request for Muse'}).inputValue();
  assert.match(request, /4 fps/);
  assert.match(request, /one slow body movement for the entire four-second loop/);
  assert.match(request, /At 144×144, compare frames 1 and 9/);
  assert.match(request, /hand should move relative to the hip/);
  assert.match(request, /Do not stretch, squash, shear, zoom or slide the source bitmap/);
  const data=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=16;
    const ctx=canvas.getContext('2d');
    return Array.from({length:16},(_,i)=>{
      ctx.fillStyle='rgb('+[i*17,i*17,i*17].join(',')+')';ctx.fillRect(0,0,16,16);
      return canvas.toDataURL().split(',')[1];
    });
  });
  const files=data.map((base64,i)=>({name:(i+1)+'.png',mimeType:'image/png',buffer:Buffer.from(base64,'base64')})).reverse();
  const choose=async files=>{
    const chooser=page.waitForEvent('filechooser');
    await page.getByRole('button',{name:'Choose 16 frames'}).first().tap();
    await (await chooser).setFiles(files);
  };
  await choose(files);
  await page.getByText('Saved on device',{exact:true}).waitFor();
  const stored=await page.evaluate(async()=>{
    const key=Object.keys(localStorage).find(k=>k.startsWith('muse-relay-motion-v1:') && k.endsWith(':idle'));
    const img=new Image();img.src='data:image/png;base64,'+localStorage.getItem(key);await img.decode();
    const canvas=document.createElement('canvas');canvas.width=img.width;canvas.height=img.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
    return {size:[img.width,img.height],levels:Array.from({length:16},(_,i)=>ctx.getImageData(i%4*144,Math.floor(i/4)*144,1,1).data[0])};
  });
  assert.deepEqual(stored,{size:[576,576],levels:Array.from({length:16},(_,i)=>i*17)});
  await choose(files.slice(1));
  await page.getByText(/Could not save. Check that you selected 16/).waitFor();
  await page.getByText('Applied · Idle animation', {exact:true}).waitFor();
  await page.getByRole('button',{name:'Hidden',exact:true}).tap();
  await page.getByText('Applied · Hidden', {exact:true}).waitFor();
  await page.reload();await settings();
  assert.equal(await page.getByRole('button',{name:'Hidden',exact:true}).getAttribute('aria-pressed'),'true');
  await assets.tap();
  await page.getByText('Saved on device',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Use images from Muse'}).tap();
  await page.getByRole('button',{name:'Use images from Muse'}).waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('muse-relay-motion-v1:')).length),0);
});

test('avatar selections apply independently, preserve other drafts and survive reopening', { timeout: 30_000 }, async t => {
  const relay = Promise.withResolvers();
  const { page } = await openPhone(t, relay.promise);
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 576;
    return canvas.toDataURL().split(',')[1];
  });
  const art = { mime: 'image/png', name: 'test.png', data_base64: png };
  relay.resolve({ messages: [], profile: { avatar: art }, spaces: [{
    id: 'muse_relay_avatar_motion_v1', title: 'Muse', items: ['idle','working'].map(id => ({ id, image: art }))
  }] });
  const settings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await page.locator('[data-group="avatar"] > summary').tap();
  };
  const applied = mode => page.getByText('Applied · ' + mode, { exact: true });
  const choose = name => page.getByRole('button', { name, exact: true }).tap();
  await settings();
  await applied('Text only').waitFor();
  await choose('Enable images');
  await applied('Idle animation').waitFor();
  await applied('Working animation').waitFor();
  assert.equal(await page.locator('.avatar-thumbnail img.motion-sheet').count(), 2);
  assert.equal(await page.getByRole('button', { name: 'Choose 16 frames' }).count(), 0);
  await page.locator('[data-group="display"] > summary').tap();
  await page.getByLabel('Theme', { exact: true }).selectOption('dark');
  await choose('Still avatar');
  await applied('Still avatar').waitFor();
  await applied('Working animation').waitFor();
  await choose('Text only');
  await applied('Text only').waitFor();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('muse-relay-state-v1')).settings);
  assert.deepEqual([saved.homeAvatar,saved.waitingAvatar,saved.theme,saved.images], ['still','off','system',true]);
  assert.equal(await page.getByLabel('Theme', { exact: true }).inputValue(), 'dark');
  await page.reload(); await settings();
  await applied('Still avatar').waitFor();
  await applied('Text only').waitFor();
  await choose('Hidden'); await applied('Hidden').waitFor();
  await choose('Working animation'); await applied('Working animation').waitFor();
  await choose('Idle animation'); await applied('Idle animation').waitFor();
});

test('chat and settings share one persisted location switch and preserve a typed draft', async t => {
  const { page } = await openPhone(t, { messages: [], spaces: [], capabilities:{images:true} }, {language:'en',images:true});
  const location = page.getByRole('button', {name:'Location',exact:true});
  await location.waitFor();
  assert.equal(await location.getAttribute('aria-pressed'), 'false');
  await page.getByRole('textbox', {name:'Message',exact:true}).fill('Draft to keep');
  await location.tap();
  await page.locator('.composer [aria-pressed="true"]').waitFor();
  assert.equal(await page.getByRole('textbox', {name:'Message',exact:true}).inputValue(), 'Draft to keep');
  await page.reload();
  await page.locator('.composer [aria-pressed="true"]').waitFor();
  await page.getByRole('button', {name:'Settings',exact:true}).tap();
  await page.locator('[data-group="location"] > summary').tap();
  const setting = page.getByRole('switch', {name:/Share location with relay/});
  assert.equal(await setting.isChecked(), true);
  await setting.uncheck();
  await page.getByRole('button', {name:'Save settings',exact:true}).tap();
  await page.reload();
  await page.locator('.composer').waitFor();
  assert.equal(await location.getAttribute('aria-pressed'), 'false');
});

test('sent pins reveal only their own saved fix after a refresh and reload', async t => {
  const messages = ['First', 'Second', 'No fix'].map((text, i) => ({id: 'sent-' + i, from: 'You', type: 'text', text, ts: 600 + i}));
  const fixes = [{latitude:12.125, longitude:-34.875, captured_at:560, accuracy:18}, {latitude:43.625, longitude:0, captured_at:590}];
  const echo = {id:'reply',reply_to:'sent-0',from:'Muse',type:'text',text:'At 12.125, -34.875.',ts:604};
  const {page} = await openPhone(t, {messages:[...messages,echo], spaces:[]}, {theme:'dark'});
  await page.addInitScript(({messages, fixes}) => {
    if (sessionStorage.getItem('seeded-fixes')) return;
    sessionStorage.setItem('seeded-fixes', '1');
    const state = JSON.parse(localStorage.getItem('muse-relay-state-v1'));
    localStorage.setItem('muse-relay-cache-v1', JSON.stringify({savedAt:state.savedAt || 0, snapshot:{
      messages:messages.map((m, i) => ({...m, sentLocation:fixes[i]})), spaces:[]
    }}));
  }, {messages, fixes});
  await page.reload();
  const pin = (name) => page.getByRole('article').filter({hasText:name}).getByRole('button', {name:'Sent location',exact:true});
  await pin('First').waitFor();
  await page.getByRole('button',{name:'Refresh',exact:true}).tap();
  await page.getByText('At Location.', {exact:true}).waitFor();
  for (const [i, name] of ['First','Second'].entries()) {
    assert.doesNotMatch(await page.locator('body').innerText(), /12\.125|43\.625/);
    assert.equal(await pin(name).innerText(), '');
    await pin(name).tap();
    const dialog = page.getByRole('dialog',{name:'Sent location'});
    await dialog.getByText(String(fixes[i].latitude),{exact:true}).waitFor();
    assert.equal(await dialog.getByText(String(fixes[i].longitude),{exact:true}).count(), 1);
    assert.equal(await dialog.getByText('Location accuracy',{exact:true}).count(), i === 0 ? 1 : 0);
    await dialog.getByRole('button',{name:'Close'}).tap();
    assert.equal(await pin(name).evaluate(el=>el===document.activeElement),true);
  }
  assert.equal(await pin('No fix').count(),0);
  assert.equal(await page.getByRole('button',{name:'Location',exact:true}).innerText(),'');
  await page.reload();
  await pin('First').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /12\.125|43\.625/);
});

test('three saved prompts send from the composer and Usage isolates the matching reply', async t => {
  const snapshot = { messages: [{id:'other',from:'Muse',type:'text',text:'Unrelated conversation',ts:1}], spaces:[] };
  const { page } = await openPhone(t,snapshot);
  const sent = [];
  await page.route('**/v1/requests', async route => {
    const req = route.request().postDataJSON();
    sent.push(req);
    if (req.text === 'Show /subscription-status concisely.') {
      snapshot.messages.push({id:'answer',from:'Muse',type:'text',text:'Demo plan · 20 tokens',ts:2,reply_to:req.id});
    }
    await route.fulfill({json:{}});
  });
  const nav = page.getByRole('navigation');
  await nav.waitFor();
  assert.deepEqual(await nav.getByRole('button').allTextContents(), ['Chat','Spaces','Shortcuts','Settings']);
  await nav.getByRole('button',{name:'Shortcuts'}).tap();
  const values = ['Summarize today','First line\nSecond line','Plan tomorrow'];
  for (const [i,value] of values.entries()) await page.getByLabel('Prompt '+(i+1), {exact:true}).fill(value);
  await page.getByRole('button',{name:'Save prompts',exact:true}).tap();
  await page.getByText('Settings saved in this browser.',{exact:true}).waitFor();
  assert.equal(sent.length,0,'editing prompts must not send a usage request');
  await page.reload();
  const draft = page.getByRole('textbox',{name:'Message',exact:true});
  await draft.fill('Unsent draft');
  const shortcuts = page.locator('.saved-prompt-buttons button');
  assert.equal(await shortcuts.count(),3);
  for (const [i,value] of values.entries()) {
    const accepted = page.waitForResponse(r=>r.url().endsWith('/v1/requests'));
    await shortcuts.nth(i).tap(); await accepted;
    assert.equal(sent.at(-1).text,value);
    assert.equal(await draft.inputValue(),'Unsent draft');
  }
  await nav.getByRole('button',{name:'Shortcuts'}).tap();
  await page.getByRole('button',{name:'Check usage',exact:true}).tap();
  await page.getByText('Demo plan · 20 tokens',{exact:true}).waitFor();
  assert.equal(await page.getByText('Unrelated conversation').count(),0);
  await nav.getByRole('button',{name:'Chat'}).tap();
  await page.getByText('Unrelated conversation',{exact:true}).waitFor();
  assert.equal(await page.getByText('Demo plan · 20 tokens').count(),0);
});

test('Space samples can be browsed offline and reused as an editable unsent request', async t => {
  const {page} = await openPhone(t);
  const posts = [];
  await page.route('**/v1/requests', route => { posts.push(route.request().method()); return route.fulfill({json:{}}); });
  const button = name => page.getByRole('button', {name,exact:true});
  await button('Spaces').tap();
  await button('Add').tap();
  await button('Browse examples').tap();
  const select = page.getByLabel('Start from an example');
  for (const id of ['schedule','focus','map']) {
    await select.selectOption(id);
    await page.locator('.space-sample-row').first().waitFor();
    if (id === 'focus') assert.equal(await page.getByRole('meter').getAttribute('value'), '25');
  }
  await page.locator('.space-sample-row img').evaluate(img => img.decode());
  await button('Use this example').tap();
  assert.equal(await page.getByLabel('Name',{exact:true}).inputValue(), 'Meeting point');
  assert.ok(await page.getByRole('checkbox',{name:'Image',exact:true}).isChecked());
  await page.getByLabel('Name',{exact:true}).fill('Book club');
  await button('Create request').tap();
  const output = await page.getByLabel('Request for Muse').inputValue();
  assert.match(output,/Book club/);
  assert.match(output,/meeting-point.png/);
  assert.ok(output.length < 6000);
  assert.deepEqual(posts, []);
});

test('the update notice can be read, copied and sent as a normal chat draft', { timeout: 45_000 }, async t => {
  const snapshot = { messages: [], spaces: [] };
  const { page, touch } = await openPhone(t, snapshot, { language: 'ja', theme: 'dark' });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 610 });
  const sent = [];
  await page.route('**/v1/requests', async route => {
    const request = route.request().postDataJSON();
    sent.push(request);
    snapshot.messages.push({ id: 'update-reply', from: 'Muse', type: 'text', text: '設定を確認しました。', ts: Date.now() / 1000, reply_to: request.id });
    await route.fulfill({ json: {} });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const draft = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await draft.fill('書きかけ');
  await button('新着のお知らせ').tap();
  await page.getByRole('heading', { name: 'お知らせ' }).waitFor();
  const add = button('チャットの下書きへ');
  assert.ok(await add.isDisabled());
  const preview = page.locator('#update-request');
  const request = await preview.textContent();
  await page.getByRole('heading', { name: `Muse Relay 0.4.1 から ${app.version} へ`, exact: true }).waitFor();
  assert.ok(request.startsWith(`現在 Muse Relay ${app.version} を使っています。一般公開版 0.4.1`));
  assert.match(request, /GET \/v1\/chat\/context/);
  assert.match(request, /更新通知 API/);
  assert.match(request, /docs\/widgets\.ja\.md/);
  const copy = button('依頼文をコピー');
  const pane = page.locator('.app-scroll');
  const bounds = await pane.boundingBox();
  await drag(touch, { x: bounds.x + 6, y: bounds.y + bounds.height * 0.85 }, { x: bounds.x + 6, y: bounds.y + bounds.height * 0.2 });
  await page.waitForFunction(() => document.querySelector('.app-scroll').scrollTop > 0);
  assert.ok(await pane.evaluate(el => el.scrollWidth === el.clientWidth));
  const point = await swipeToControl(touch, copy);
  await page.touchscreen.tap(point.x, point.y);
  await page.getByRole('status').filter({ hasText: 'コピーしました。' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), request);
  await button('戻る').tap();
  assert.equal(await draft.inputValue(), '書きかけ');
  await draft.fill('');
  await button('お知らせ').tap();
  await add.tap();
  assert.equal(await draft.inputValue(), request);
  assert.deepEqual(sent, []);
  await draft.fill(`${request}\nウィジェットの確認をお願いします。`);
  await button('送信').tap();
  await page.getByText('設定を確認しました。', { exact: true }).waitFor();
  assert.deepEqual(sent.map(({ kind, text }) => [kind, text]), [['chat', `${request}\nウィジェットの確認をお願いします。`]]);
  await page.reload();
  await button('お知らせ').waitFor();
  assert.equal(await button('新着のお知らせ').count(), 0);
});

test('the update notice is available before setup when clipboard access is unavailable', async t => {
  const { page } = await openPhone(t, undefined, { configured: false, language: 'de', theme: 'light' });
  await page.setViewportSize({ width: 320, height: 600 });
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
  await page.getByRole('button', { name: 'Neues Update', exact: true }).tap();
  await page.getByRole('heading', { name: 'Updates', exact: true }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Zum Chatentwurf hinzufügen', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Anfrage kopieren', exact: true }).tap();
  await page.getByRole('status').filter({ hasText: 'Wähle den Anfragetext aus' }).waitFor();
  assert.equal(await page.evaluate(() => document.getSelection().toString()), await page.locator('#update-request').textContent());
  assert.ok(await page.locator('.app-scroll').evaluate(el => el.scrollWidth === el.clientWidth));
});
