export const WIDGET_FILE = 'muse-relay-widget.json';
export const WIDGET_DISPLAY_KEY = 'muse-relay-widget-display';
export const WIDGET_READ_KEY = 'muse-relay-widget-read-key';
export const WIDGET_MAX_BYTES = 80_000;
export const WIDGET_KEY_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
export const widgetLayouts = ['list', 'thumbnails', 'text-image', 'image-text'];

const rows = 4;
const encoder = new TextEncoder();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function invalid() { throw new Error('invalid_widget'); }

function text(value, maximum, allowLines = false) {
  if (typeof value !== 'string' || value.length > maximum) invalid();
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  return allowLines ? clean : clean.replace(/\s+/gu, ' ');
}

function image(value) {
  // Inline PNGs only. Small dimensions and a byte budget keep the SDK cache bounded.
  if (typeof value !== 'string' || value.length < 44 || value.length > 13_336 || value.length % 4 !== 0 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) invalid();
  const header = atob(value.slice(0, 44));
  const bytes = Uint8Array.from(header, character => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const width = view.getUint32(16), height = view.getUint32(20);
  if (header.slice(0, 8) !== '\x89PNG\r\n\x1a\n' || view.getUint32(8) !== 13 || header.slice(12, 16) !== 'IHDR' ||
      width < 1 || width > 100 || height < 1 || height > 100 || atob(value).length > 10_000) invalid();
  return value;
}

/** The writer contract is shared by HTTPS relays, Gist and the phone WebView. */
export function parseWidget(value) {
  if (!object(value) || !widgetLayouts.includes(value.layout)) invalid();
  const title = text(value.title, 80);
  if (!title) invalid();
  if (value.layout === 'list' || value.layout === 'thumbnails') {
    if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > rows) invalid();
    const items = value.items.map(item => {
      if (!object(item)) invalid();
      const label = text(item.text, 180);
      if (!label) invalid();
      return { text: label, ...(value.layout === 'thumbnails' && item.image !== undefined ? { image: image(item.image) } : {}) };
    });
    return { layout: value.layout, title, items };
  }
  const body = text(value.text, 640, true);
  if (!body) invalid();
  return { layout: value.layout, title, text: body, ...(value.image === undefined ? {} : { image: image(value.image) }) };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function displayWidth(character) {
  if (/^[ .,'!:;|ilI]$/.test(character)) return 9;
  if (/^[A-Za-z0-9\x20-\x7e]$/.test(character) && !/^[MW@%]$/.test(character)) return 13;
  return 20;
}

function wrap(value, width, limit) {
  const characters = Array.from(graphemes.segment(value), entry => entry.segment);
  const lines = [];
  let start = 0;
  while (start < characters.length && lines.length < limit) {
    let end = start, used = 0, lastSpace = -1;
    while (end < characters.length && characters[end] !== '\n') {
      const advance = displayWidth(characters[end]);
      if (used + advance > width) break;
      if (characters[end] === ' ') lastSpace = end;
      used += advance;
      end++;
    }
    if (characters[end] && characters[end] !== '\n' && lastSpace > start && end - lastSpace < 10) end = lastSpace;
    const line = characters.slice(start, end);
    start = end + (characters[end] === '\n' ? 1 : 0);
    while (characters[start] === ' ') start++;
    let output = line.join('').trimEnd();
    if (lines.length + 1 === limit && start < characters.length) {
      while (line.length && line.reduce((total, character) => total + displayWidth(character), 20) > width) line.pop();
      output = line.join('').trimEnd() + '…';
    }
    while (line.length && encoder.encode(output).byteLength > 250) {
      line.pop();
      output = line.join('').trimEnd() + '…';
    }
    lines.push(output);
  }
  return lines;
}

/** Order is defined by the bindings in public/widget/manifest.json. */
export function widgetDisplay(widget, images = true) {
  const title = widget?.title || 'Muse Relay';
  const art = Array(rows).fill('');
  if (images && widget?.layout === 'thumbnails') widget.items.forEach((item, i) => { art[i] = item.image || ''; });
  if (images && widget?.image) art[widget.layout === 'image-text' ? 0 : rows - 1] = widget.image;
  const views = [254, 462].flatMap(width => {
    const slots = Array(rows).fill('');
    if (!widget) return slots;
    if (widget.items) {
      widget.items.forEach((item, index) => {
        const label = widget.layout === 'list' ? `• ${item.text}` : item.text;
        slots[index] = wrap(label, width, 2).join('\n');
      });
    } else {
      const available = slots.flatMap((_, index) => art[index] ? [] : [index]);
      const lines = wrap(widget.text, width, available.length * 2);
      available.forEach((index, position) => { slots[index] = lines.slice(position * 2, position * 2 + 2).join('\n'); });
    }
    return slots;
  });
  return [wrap(title, 320, 1)[0] || '', ...views, ...art];
}
