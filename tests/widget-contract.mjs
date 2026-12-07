import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const image = (await readFile(new URL('../assets/branding/muse-relay-24.png', import.meta.url))).toString('base64');

/** Run the same publish and native-read contract against the Node and Worker adapters. */
export async function exerciseWidget(call, { phone, writer, reader, device }) {
  const read = token => call('/v1/widget', 'GET', token);
  const write = (body, token = writer) => call('/v1/widget', 'PUT', token, body);
  const display = key => call('/v1/widget/display', 'POST', undefined, { key });
  assert.equal(await (await read(phone)).json(), null);
  assert.equal((await read(device)).status, 401);
  const list = { layout: 'thumbnails', title: '出発案内', items: [{ text: '次の電車 08:21', image }] };
  assert.equal((await write(list, phone)).status, 401);
  assert.equal((await write(list, reader)).status, 401);
  assert.equal((await write(list)).status, 200);
  assert.equal((await read(writer)).status, 401);
  assert.deepEqual(await (await read(phone)).json(), list);
  assert.equal((await display(writer)).status, 401);
  assert.equal((await display('invalid')).status, 401);
  const lookedUp = await display(reader);
  assert.equal(lookedUp.headers.get('cache-control'), 'no-store');
  const slots = (await lookedUp.json()).display;
  assert.equal(slots[0], list.title);
  assert.equal(slots[1], list.items[0].text);
  assert.equal(slots[5], list.items[0].text);
  assert.equal(slots[9], image);
  assert.equal((await write({ ...list, items: [{ text: 'Invalid', image: 'https://image.example.com/sample.png' }] })).status, 400);
  assert.equal((await write({ ...list, unused: 'a'.repeat(80_000) })).status, 413);
  assert.deepEqual(await (await read(phone)).json(), list);
  for (const layout of ['text-image', 'image-text']) {
    assert.equal((await write({ title: 'Next stop', layout, text: 'Use platform 2.', image })).status, 200);
    const { display: view } = await (await display(reader)).json();
    assert.equal(view[layout === 'image-text' ? 9 : 12], image);
    assert.equal(view[layout === 'image-text' ? 2 : 1], 'Use platform 2.');
  }
  assert.equal((await write({ layout: 'list', title: 'Now', items: [{ text: 'No image' }] })).status, 200);
  assert.deepEqual((await (await display(reader)).json()).display.slice(9), ['', '', '', '']);
  assert.equal((await write(null)).status, 200);
  assert.equal(await (await read(phone)).json(), null);
  assert.deepEqual((await (await display(reader)).json()).display.slice(1), Array(12).fill(''));
}
