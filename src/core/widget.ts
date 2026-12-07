import { widgetDisplay, type WidgetContent } from '../../protocol/widget.mjs';
import { GistRelay } from '../relay/gist';
import { HttpsRelay } from '../relay/gadget';
import { fetchWidget } from '../relay/widget';
import { connectionSignature, gistId, httpsConnection, widgetEndpoint } from './config';
import type { AppState, Settings } from './types';

export const directWidget = import.meta.env?.VITE_MUSE_WIDGET_DIRECT === '1';
const refreshInterval = 60_000;

interface Source {
  location: string;
  signature: string;
  images: boolean;
  read(signal: AbortSignal): Promise<WidgetContent | null>;
}
interface Storage {
  read(): Promise<string>;
  write(value: string): Promise<void>;
}

export function widgetSource(settings: Settings): Source | undefined {
  const images = settings.images;
  if (settings.widgetSource === 'https') {
    let url: string;
    try { url = widgetEndpoint(settings.widgetUrl); } catch { return; }
    const headers: Record<string, string> = settings.widgetToken ? { Authorization: `Bearer ${settings.widgetToken}` } : {};
    const location = JSON.stringify(['https', url, images]);
    return { location, signature: JSON.stringify([location, settings.widgetToken]), images, read: signal => fetchWidget(url, headers, signal) };
  }
  if (settings.widgetSource !== 'relay' || !settings.configured) return;
  const location = JSON.stringify(settings.relay === 'gist'
    ? ['gist', gistId(settings.gistId), images] : [settings.relay, httpsConnection(settings).url, images]);
  const relay = settings.relay === 'gist' ? new GistRelay(settings) : new HttpsRelay(settings);
  return { location, signature: JSON.stringify([location, connectionSignature(settings)]), images, read: signal => relay.widget(signal) };
}

export class WidgetSync {
  private source?: Source;
  private active = false;
  private abort?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private job?: Promise<void>;
  private cached?: string;
  private readonly storage: Storage;
  private readonly report: (status?: AppState['widgetStatus']) => void;

  constructor(storage: Storage, report: (status?: AppState['widgetStatus']) => void) {
    this.storage = storage;
    this.report = report;
  }

  configure(source: Source | undefined, active: boolean) {
    const changed = source?.signature !== this.source?.signature;
    if (changed) {
      this.source = source;
      this.report();
    }
    const resume = active && !this.active;
    this.active = active;
    if (changed || !active) {
      clearTimeout(this.timer);
      this.abort?.abort();
    }
    if (active && (resume || changed)) void this.sync();
  }

  sync(): Promise<void> {
    if (!this.active) return Promise.resolve();
    if (this.job) return this.job;
    clearTimeout(this.timer);
    const abort = new AbortController();
    this.abort = abort;
    this.job = this.refresh(this.source, abort.signal).finally(() => {
      this.job = undefined;
      this.abort = undefined;
      if (this.active && (this.source || abort.signal.aborted)) {
        this.timer = setTimeout(() => void this.sync(), abort.signal.aborted ? 0 : refreshInterval);
      }
    });
    return this.job;
  }

  private async write(value: string) {
    if (this.cached === value) return;
    await this.storage.write(value);
    this.cached = value;
  }

  private async refresh(source: Source | undefined, signal: AbortSignal) {
    if (source) this.report({ status: 'syncing' });
    // Store the source identity beyond the bound slots. It never includes credentials or leaves the phone.
    const location = source?.location ?? '';
    try {
      this.cached ??= await this.storage.read();
      signal.throwIfAborted();
      if (this.cached) {
        let storedLocation: unknown;
        try {
          const stored: unknown = JSON.parse(this.cached);
          if (Array.isArray(stored)) storedLocation = stored.at(-1);
        } catch { /* Discard an invalid cache when a source is enabled. */ }
        if (!source && storedLocation === undefined) return;
        if (storedLocation !== location) await this.write(JSON.stringify([...widgetDisplay(null), location]));
      }
    } catch {
      if (!signal.aborted && (source || this.cached)) this.report({ status: 'storage-error' });
      return;
    }
    if (!source || signal.aborted) return;
    let widget: WidgetContent | null;
    try { widget = await source.read(signal); signal.throwIfAborted(); }
    catch { if (!signal.aborted) this.report({ status: 'error' }); return; }
    try {
      await this.write(JSON.stringify([...widgetDisplay(widget, source.images), location]));
      if (!signal.aborted) this.report(widget ? { status: 'ready', title: widget.title } : { status: 'empty' });
    } catch {
      if (!signal.aborted) this.report({ status: 'storage-error' });
    }
  }
}
