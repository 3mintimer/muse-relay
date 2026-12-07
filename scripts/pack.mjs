import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { WIDGET_READ_KEY } from '../protocol/widget.mjs';

const manifest = JSON.parse(readFileSync('app.json', 'utf8'));
const sdk = JSON.parse(readFileSync('node_modules/@evenrealities/even_hub_sdk/package.json', 'utf8'));
const { values: { 'widget-endpoint': widgetEndpoint, 'package-id': packageId } } = parseArgs({
  options: { 'widget-endpoint': { type: 'string' }, 'package-id': { type: 'string' } },
});
const personal = widgetEndpoint !== undefined || packageId !== undefined;
if (personal) {
  if (!packageId || !/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){2,}$/.test(packageId) || packageId === manifest.package_id) {
    throw new Error('Use your own Even Hub package ID with --package-id.');
  }
  let url;
  try { url = new URL(widgetEndpoint); } catch { throw new Error('Provide an HTTPS URL with --widget-endpoint.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('The widget endpoint must be HTTPS and omit credentials, query and fragment.');
  }
  manifest.package_id = packageId;
}

// Every packaging entry point checks the exact, reviewed labels rendered by the app.
const menus = spawnSync('node_modules/.bin/tsx', ['--test', 'tests/context-menu.test.ts'], {stdio: 'inherit'});
if (menus.status !== 0) process.exit(menus.status ?? 1);

// Package the source just checked, even when an older dist directory is present.
const build = spawnSync('npm', ['run', 'build'], {
  stdio: 'inherit', env: { ...process.env, VITE_MUSE_WIDGET_DIRECT: personal ? '1' : '0' },
});
if (build.status !== 0) process.exit(build.status ?? 1);

let manifestPath = 'app.json', temporary;
const artifact = `artifacts/${personal ? packageId : 'muse-relay'}-${manifest.version}.ehpk`;
try {
  if (personal) {
    temporary = mkdtempSync(join(tmpdir(), 'muse-relay-widget-'));
    manifestPath = join(temporary, 'app.json');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const widgetPath = 'dist/widget/manifest.json';
    const widget = JSON.parse(readFileSync(widgetPath, 'utf8'));
    const preview = widget.defaultData.config.display;
    const endpoint = new URL(widgetEndpoint).href;
    const interval = 60;
    widget.config = { key: { type: 'string', source: { localStorage: WIDGET_READ_KEY }, required: true } };
    widget.interval = { seconds: interval };
    widget.data = { interval, endpoint, request: { method: 'POST', url: endpoint, body: { key: { from: 'config.key' } } },
      responseMap: { display: '$.display' } };
    widget.defaultData = { config: { key: 'preview' }, response: { display: preview } };
    delete widget.notify;
    for (const binding of Object.values(widget.bindings)) binding.from = binding.from.replace(/^config\./, 'data.');
    writeFileSync(widgetPath, JSON.stringify(widget, null, 2) + '\n');
  }
  mkdirSync('artifacts', {recursive: true});
  const result = spawnSync('node_modules/.bin/evenhub', ['pack', manifestPath, 'dist', '--sdk-ver', sdk.version, '-o', artifact, '--json'], {stdio: 'inherit'});
  process.exitCode = result.status ?? 1;
} finally {
  if (temporary) rmSync(temporary, { recursive: true, force: true });
}
