import { chatLocation } from '../../protocol/chat-location.mjs';
import { defaults, validateSettings } from './config';
import { parseSnapshot } from '../relay/protocol';
import type { RelayRequest, Settings, Snapshot } from './types';

export const LOCAL_STATE_KEY = 'muse-relay-state-v1';
const LOCAL_CACHE_KEY = 'muse-relay-cache-v1';
export type StorageMode = 'native' | 'local' | 'unavailable';
export type PendingSuggestion = Pick<RelayRequest, 'id' | 'text' | 'created_at'> & {
  kind: 'suggestion_reply'; suggestion_for: string; suggestion_mode: 'auto' | 'always';
};
export interface PendingChat {
  source: 'composer' | 'preset';
  text: string;
  imageDigest?: string;
  id: string;
  created_at: number;
  suggestion_mode?: RelayRequest['suggestion_mode'];
  location?: RelayRequest['location'];
}
function decodePendingChat(entry: Partial<PendingChat> | undefined): PendingChat | undefined {
  if (!entry || (entry.source!=='composer' && entry.source!=='preset') ||
    typeof entry.text !== 'string' || entry.text.length > 10000 ||
    typeof entry.id !== 'string' || !/^r_[a-zA-Z0-9_-]{1,76}$/.test(entry.id) ||
    !Number.isSafeInteger(entry.created_at) || !entry.created_at ||
    (entry.imageDigest !== undefined && !/^[0-9a-f]{64}$/.test(entry.imageDigest))) return;
  return {source:entry.source, text:entry.text, id:entry.id, created_at:entry.created_at,
    imageDigest:entry.imageDigest, location:chatLocation({kind:'chat',location:entry.location}),
    suggestion_mode:entry.suggestion_mode==='always'||entry.suggestion_mode==='auto'?entry.suggestion_mode:undefined};
}
export interface SavedState {
  settings: Settings;
  snapshot: Snapshot;
  readIds: string[];
  hiddenIds: string[];
  selectedSpaceIds: string[];
  pendingSuggestion?: PendingSuggestion;
  pendingChat?: PendingChat;
  savedAt?: number;
}
export interface NativeStorage { load(): Promise<string>; save(value: string): Promise<void>; }
type LocalStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** A damaged message cache must not discard otherwise valid connection settings. */
export function decodeSavedState(raw: string): SavedState | undefined {
  if (!raw) return;
  try {
    const value = JSON.parse(raw);
    if (!value?.settings || typeof value.settings !== 'object' || Array.isArray(value.settings)) return;
    // Saves from before speaker selection always captured all audio.
    const settings = validateSettings({ ...defaults, speakerFilter: 'all', ...value.settings }, false);
    if (settings.configured) {
      try { Object.assign(settings, validateSettings(settings)); }
      catch { settings.configured = false; } // Keep entered values available for repair.
    }
    let snapshot: Snapshot = { messages: [], spaces: [] };
    try { if (value.snapshot) snapshot = parseSnapshot(value.snapshot, 'cache'); } catch { /* Cache is optional. */ }
    const attempt = value.pendingSuggestion;
    const pendingSuggestion: PendingSuggestion | undefined = attempt?.kind === 'suggestion_reply' &&
      typeof attempt.id === 'string' && /^r_[a-zA-Z0-9_-]{1,76}$/.test(attempt.id) && typeof attempt.suggestion_for === 'string' &&
      attempt.suggestion_for.length > 0 && attempt.suggestion_for.length <= 128 &&
      typeof attempt.text === 'string' && attempt.text.length > 0 && attempt.text.length <= 96 &&
      Number.isSafeInteger(attempt.created_at) && (attempt.suggestion_mode === 'auto' || attempt.suggestion_mode === 'always')
      ? {kind:'suggestion_reply', id:attempt.id, text:attempt.text, created_at:attempt.created_at,
        suggestion_for:attempt.suggestion_for, suggestion_mode:attempt.suggestion_mode} : undefined;
    const ids = (key: string, limit: number) => Array.isArray(value[key]) ? value[key].filter((id: unknown) => typeof id === 'string').slice(-limit) : [];
    return { settings, snapshot, pendingChat:decodePendingChat(value.pendingChat), pendingSuggestion, readIds: ids('readIds', 300), hiddenIds: ids('hiddenIds', 300), selectedSpaceIds: [...new Set(ids('selectedSpaceIds', 15))],
      savedAt: Number.isSafeInteger(value.savedAt) && value.savedAt > 0 ? value.savedAt : 0 };
  } catch { return; }
}

function sameCacheValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v,i)=>sameCacheValue(v,b[i]));
  if (Array.isArray(b)) return false;
  const left=a as Record<string,unknown>, right=b as Record<string,unknown>;
  const keys=Object.keys(left);
  return keys.length===Object.keys(right).length && keys.every(k=>Object.hasOwn(right,k) && sameCacheValue(left[k],right[k]));
}

export class StateStorage {
  private lastCache?: object;
  private generation = 0;
  private savedAt = 0;
  private writable = false;
  private nativeRead = false;
  private local: LocalStorage;
  private native?: NativeStorage;
  private now: () => number;
  constructor(local: LocalStorage, native?: NativeStorage, now = Date.now) { this.local = local; this.native = native; this.now = now; }
  useNative(native: NativeStorage): void { ++this.generation; this.native = native; this.nativeRead = false; }

  async load(): Promise<{ value?: SavedState; mode: StorageMode; failed: boolean; stale: boolean; writable: boolean }> {
    this.lastCache = undefined;
    const generation = this.generation;
    let localRaw = '', nativeRaw = '', localRead = false, nativeRead = !this.native;
    try { localRaw = this.local.getItem(LOCAL_STATE_KEY) || ''; localRead = true; } catch { /* Storage may be disabled. */ }
    if (this.native) {
      try { nativeRaw = await this.native.load(); nativeRead = true; } catch { /* Try the durable local backup. */ }
    }
    if (generation !== this.generation) return { mode: 'unavailable', failed: false, stale: true, writable: this.writable };
    // Another foreground/headless view may have saved while the native read waited.
    try { localRaw = this.local.getItem(LOCAL_STATE_KEY) || localRaw; } catch { /* Retain the earlier read. */ }
    const local = decodeSavedState(localRaw), native = decodeSavedState(nativeRaw);
    const useLocal = Boolean(local && (!native || (local.savedAt || 0) > (native.savedAt || 0)));
    let value = useLocal ? local : native || local;
    this.nativeRead = nativeRead && (!nativeRaw || Boolean(native));
    this.writable = Boolean(value) || (this.native ? this.nativeRead && !nativeRaw : localRead && !localRaw);
    this.savedAt = value?.savedAt || 0;
    if (value) {
      try {
        const cache = JSON.parse(this.local.getItem(LOCAL_CACHE_KEY) || 'null');
        if (cache?.savedAt === this.savedAt) value = decodeSavedState(JSON.stringify({ ...value, snapshot: cache.snapshot, pendingChat:cache.pendingChat, pendingSuggestion:cache.pendingSuggestion,
          readIds: cache.readIds, hiddenIds: cache.hiddenIds, selectedSpaceIds: value.selectedSpaceIds })) || value;
      } catch { /* A local message cache is optional. */ }
    }
    if (value) { try { this.local.setItem(LOCAL_STATE_KEY, JSON.stringify({ ...value, pendingChat:undefined, snapshot: { messages: [], spaces: [] } })); } catch { /* Native can remain the primary store. */ } }
    const mode: StorageMode = value ? useLocal || !this.native ? 'local' : 'native'
      : this.writable ? this.native ? 'native' : 'local' : 'unavailable';
    return { value, mode, writable: this.writable, stale: false,
      failed: Boolean(this.native && !this.nativeRead) || Boolean(localRaw && !local && !native) };
  }

  private saveCache(value: SavedState): void {
    const cache={savedAt:this.savedAt,snapshot:value.snapshot,pendingChat:value.pendingChat,
      pendingSuggestion:value.pendingSuggestion,readIds:value.readIds,hiddenIds:value.hiddenIds};
    if (sameCacheValue(cache,this.lastCache)) return;
    try {
      this.local.setItem(LOCAL_CACHE_KEY,JSON.stringify(cache));
      // Keep an independent baseline even if a nested read marker or control changes in place.
      this.lastCache=structuredClone(cache);
    } catch { /* A failed optional write can retry on the next save. */ }
  }

  async save(value: SavedState, explicit = false): Promise<StorageMode | null> {
    if (!explicit) {
      if (!this.writable) return null;
      // Polling / closing a WebView must never rewrite connection credentials.
      this.saveCache(value);
      return null;
    }
    ++this.generation; // A late read can never replace a user save or credential removal.
    this.savedAt = Math.max(this.now(), this.savedAt + 1);
    const raw = JSON.stringify({ ...value, pendingChat:undefined, snapshot: { messages: [], spaces: [] }, savedAt: this.savedAt });
    let localSaved = false, nativeSaved = false;
    try { this.local.setItem(LOCAL_STATE_KEY, raw); localSaved = true; } catch { /* Try native storage. */ }
    this.saveCache(value);
    if (this.native) {
      try { await this.native.save(raw); nativeSaved = true; this.nativeRead = true; } catch { /* Report the backup-only result. */ }
    }
    if (!localSaved && !nativeSaved) throw new Error('Settings save failed');
    this.writable = true;
    return nativeSaved ? 'native' : 'local';
  }
}
