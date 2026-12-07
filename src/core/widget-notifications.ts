import type { Locale } from './types';

export const WIDGET_NOTIFICATION_BINDING_KEY = 'muse-relay-widget-notification-binding';
const setupStorageKey = 'muse-relay-widget-notification-setup';
const endpoint = 'https://muse-relay-guide.spicy-cup-4319.chatgpt.site/api/widget-notification';
const keyPattern = /^[a-f0-9]{64}$/;

interface Storage {
  readStorage(key: string): Promise<string>;
  writeStorage(key: string, value: string): Promise<void>;
}

export class WidgetNotifications {
  private setup = { admin: '', writer: '' };
  private readonly storage: Storage;

  constructor(storage: Storage) { this.storage = storage; }

  get key() { return this.setup.writer; }
  get hasSetup() { return !!this.setup.admin; }

  async restore() {
    const stored = await this.storage.readStorage(setupStorageKey);
    const value = stored ? JSON.parse(stored) : null;
    this.setup = typeof value?.admin === 'string' && keyPattern.test(value.admin)
      ? { admin: value.admin, writer: typeof value.writer === 'string' && keyPattern.test(value.writer) ? value.writer : '' }
      : { admin: '', writer: '' };
  }

  async enable(language: Locale) {
    if (!this.setup.admin) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      const admin = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      await this.save({ admin, writer: '' });
    }
    const result = await this.request('POST', this.setup.admin, { language });
    if (typeof result.binding !== 'string' || !keyPattern.test(result.binding)
      || typeof result.writer !== 'string' || !keyPattern.test(result.writer)) throw new Error('Invalid Widget alert credentials');
    await this.save({ ...this.setup, writer: result.writer });
    await this.storage.writeStorage(WIDGET_NOTIFICATION_BINDING_KEY, result.binding);
    return result.paired === true;
  }

  async test() {
    await this.request('PUT', this.setup.writer, { updatedAt: Date.now() });
  }

  async disable() {
    if (this.setup.admin) await this.request('DELETE', this.setup.admin);
    await this.storage.writeStorage(WIDGET_NOTIFICATION_BINDING_KEY, '');
    await this.storage.writeStorage(setupStorageKey, '');
    this.setup = { admin: '', writer: '' };
  }

  private async save(setup: typeof this.setup) {
    await this.storage.writeStorage(setupStorageKey, JSON.stringify(setup));
    this.setup = setup;
  }

  private async request(method: string, key: string, value?: object): Promise<Record<string, unknown>> {
    const response = await fetch(endpoint, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(value ? { 'Content-Type': 'application/json' } : {}) },
      body: value ? JSON.stringify(value) : undefined,
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error('Widget notification setup failed');
    return response.json();
  }
}
