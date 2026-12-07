import type { Settings } from './types';
import { validLanguage } from './i18n';

export const defaults: Settings = {
  savedPrompts: ['', '', ''],
  relay: 'gist', gistId: '', githubToken: '', relayUrl: '', relayToken: '', gatewayToken: '',
  customRelayUrl: '', customRelayToken: '', customGatewayToken: '',
  sonioxAuth: 'auto', sonioxApiKey: '', sonioxTokenUrl: '', sonioxTokenAuth: '', sonioxGatewayToken: '', voice: 'muse', mic: 'glasses', speakerFilter: 'self-plus',
  theme: 'system', language: 'system', suggestionMode: 'off',
  headWake: false, headWakeMic: false, headWakeAngle: 30, neutralPitch: 0,
  pollSeconds: 15, autoHideSeconds: 0, returnToChatAfterSend: true, chatLayout: 'exchange', shareLocation: false, locationIntervalMinutes: 1, images: false, configured: false,
  homeAvatar: 'animation', waitingAvatar: 'animation',
  widgetSource: 'off', widgetUrl: '', widgetToken: '',
};

export function gistId(value: string): string {
  const trimmed = value.trim();
  const match = trimmed.match(/^(?:https:\/\/gist\.github\.com\/(?:[^/]+\/)?)?([a-f\d]{20,40})\/?(?:[#?].*)?$/i);
  if (!match) throw new Error('Gist ID / URL');
  return match[1]!;
}

export function endpoint(value: string): string {
  const url = new URL(value);
  if (url.username || url.password || url.hash || url.search) throw new Error('URL');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('HTTPS URL');
  }
  return url.toString().replace(/\/$/, '');
}

export function httpsConnection(settings: Settings) {
  if (settings.relay === 'custom') {
    return { url: settings.customRelayUrl, token: settings.customRelayToken.trim(), gatewayToken: settings.customGatewayToken.trim() };
  }
  return { url: settings.relayUrl, token: settings.relayToken.trim(), gatewayToken: settings.gatewayToken.trim() };
}

export function widgetEndpoint(value: string): string {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Widget HTTPS URL');
  return url.href;
}

// Used in memory to match reads and checks to the active connection. Never log it.
export function connectionSignature(settings: Settings): string {
  return JSON.stringify(settings.relay === 'gist'
    ? ['gist', settings.gistId, settings.githubToken]
    : [settings.relay, httpsConnection(settings)]);
}

// Preserve existing server setups; a new Gist setup needs only the owner's API key.
export function sonioxAuthMode(settings: Settings): 'api-key' | 'token-server' {
  if (settings.sonioxAuth === 'api-key' || settings.sonioxAuth === 'token-server') return settings.sonioxAuth;
  return settings.sonioxTokenUrl.trim() || settings.relay !== 'gist' ? 'token-server' : 'api-key';
}
export type SonioxConnection = { mode: 'api-key'; apiKey: string } |
  { mode: 'token-server'; url: string; token: string; gatewayToken: string; usesRelay: boolean };
export function resolveSonioxConnection(settings: Settings): SonioxConnection {
  if (sonioxAuthMode(settings) === 'api-key') {
    const apiKey = settings.sonioxApiKey.trim();
    // WebSocket protocol entries must be tokens; never expose a constructor error containing a key.
    if (!apiKey || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(apiKey)) throw new Error('Soniox API key');
    return { mode: 'api-key', apiKey };
  }
  if (settings.sonioxTokenUrl.trim()) {
    return { mode: 'token-server', url: endpoint(settings.sonioxTokenUrl), token: settings.sonioxTokenAuth.trim(), gatewayToken: settings.sonioxGatewayToken.trim(), usesRelay: false };
  }
  if (settings.relay === 'gist') throw new Error('Soniox endpoint');
  // Only the relay's fixed token route inherits its credentials. Custom URLs never do.
  const relay = httpsConnection(settings);
  return { ...relay, mode: 'token-server', url: `${endpoint(relay.url)}/v1/soniox-token`, usesRelay: true };
}

export function validateSettings(input: Settings, requireConnection=true): Settings {
  const result = { ...defaults, ...input };
  result.savedPrompts = defaults.savedPrompts.map((_, index) => {
    const value = Array.isArray(input.savedPrompts) && input.savedPrompts[index];
    return typeof value === 'string' && value.trim() ? value.slice(0, 10000) : '';
  });
  // A stale locale must not make otherwise valid connection settings unreadable.
  if(!validLanguage(result.language))result.language='system';
  if (!['self-plus','self','classified','all'].includes(result.speakerFilter)) result.speakerFilter = defaults.speakerFilter;
  if (!['auto','api-key','token-server'].includes(result.sonioxAuth)) result.sonioxAuth = 'auto';
  if (typeof result.sonioxApiKey !== 'string') result.sonioxApiKey = '';
  result.sonioxApiKey = result.sonioxApiKey.trim();
  if (!['gist','gadget','custom'].includes(result.relay) || !['muse','soniox'].includes(result.voice)
    || !['glasses','phone'].includes(result.mic)
    || !['system','light','dark'].includes(result.theme)) throw new Error('Settings');
  result.pollSeconds = Math.max(5, Math.min(300, Math.round(Number(result.pollSeconds) || 15)));
  if (![0,5,10,15,20,25,30].includes(result.autoHideSeconds)) result.autoHideSeconds = 0;
  result.shareLocation = input.shareLocation === true;
  if (![1, 3, 5].includes(result.locationIntervalMinutes)) result.locationIntervalMinutes = defaults.locationIntervalMinutes;
  result.headWake = result.headWake === true && result.autoHideSeconds > 0;
  result.headWakeMic = result.headWakeMic === true;
  if (!Number.isInteger(result.headWakeAngle) || result.headWakeAngle < 10 || result.headWakeAngle > 60) result.headWakeAngle = defaults.headWakeAngle;
  if (!Number.isFinite(result.neutralPitch) || Math.abs(result.neutralPitch) > 90) result.neutralPitch = 0;
  if (typeof result.returnToChatAfterSend !== 'boolean') result.returnToChatAfterSend = defaults.returnToChatAfterSend;
  if (!['exchange','single'].includes(result.chatLayout)) result.chatLayout = defaults.chatLayout;
  if (!['off','auto','always'].includes(result.suggestionMode)) result.suggestionMode = defaults.suggestionMode;
  if (!['animation','still','off'].includes(result.homeAvatar)) result.homeAvatar = defaults.homeAvatar;
  if (!['animation','off'].includes(result.waitingAvatar)) result.waitingAvatar = defaults.waitingAvatar;
  if (!['off', 'relay', 'https'].includes(result.widgetSource)) result.widgetSource = 'off';
  if (typeof result.widgetUrl !== 'string') result.widgetUrl = '';
  if (typeof result.widgetToken !== 'string' || /[\r\n]/.test(result.widgetToken)) result.widgetToken = '';
  result.widgetUrl = result.widgetUrl.trim();
  result.widgetToken = result.widgetToken.trim();
  for (const key of ['gatewayToken','sonioxGatewayToken','customGatewayToken','customRelayToken'] as const) {
    if (typeof result[key] !== 'string' || /[\r\n]/.test(result[key])) throw new Error('Settings');
    result[key] = result[key].trim();
  }
  if (!requireConnection) return result;
  if (result.relay === 'gist') {
    result.gistId = gistId(result.gistId);
    result.githubToken = result.githubToken.trim();
    if (!result.githubToken) throw new Error('GitHub token');
  } else if (result.relay === 'custom') {
    result.customRelayUrl = endpoint(result.customRelayUrl);
  } else {
    result.relayUrl = endpoint(result.relayUrl);
    if (!result.relayToken.trim()) throw new Error('Relay token');
  }
  if (result.voice === 'soniox') {
    resolveSonioxConnection(result);
    if (sonioxAuthMode(result) === 'token-server' && result.sonioxTokenUrl.trim()) result.sonioxTokenUrl = endpoint(result.sonioxTokenUrl);
  }
  return result;
}
