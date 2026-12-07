import type { Attachment, Relay, RelayRequest, Settings, Snapshot, ChatDestination } from '../core/types';
import { endpoint, httpsConnection } from '../core/config';
import { combinedSignal, jsonResponse, parseAttachment, parseChatDestination, parseSnapshot } from './protocol';
import { fetchWidget } from './widget';
export class HttpsRelay implements Relay {
  private url: string;
  private headers: Record<string,string>;
  constructor(settings: Settings) {
    const { url, token, gatewayToken } = httpsConnection(settings);
    this.url = endpoint(url);
    this.headers = { 'Content-Type': 'application/json' };
    if (token) this.headers.Authorization = `Bearer ${token}`;
    if(gatewayToken)this.headers['OAI-Sites-Authorization']=`Bearer ${gatewayToken}`;
  }
  private async call(path: string, data?: unknown, signal?: AbortSignal, method = data===undefined?'GET':'POST'): Promise<unknown> {
    return jsonResponse(await fetch(this.url+path,{method,headers:this.headers,
      body:data===undefined?undefined:JSON.stringify(data),signal:combinedSignal(signal),redirect:'error',credentials:'omit'}));
  }
  async read(signal?: AbortSignal): Promise<Snapshot> { return parseSnapshot(await this.call('/v1/snapshot',undefined,signal)); }
  widget(signal: AbortSignal) {
    const { 'Content-Type': _, ...headers } = this.headers;
    return fetchWidget(this.url + '/v1/widget', headers, signal);
  }
  async send(request: RelayRequest, signal?: AbortSignal): Promise<void> { await this.call('/v1/requests',request,signal); }
  async setChatDestination(destination: ChatDestination, signal?: AbortSignal): Promise<ChatDestination> {
    const applied = parseChatDestination(await this.call('/v1/chat/destination', destination, signal, 'PUT'));
    if (!applied || applied.mode !== destination.mode || (applied.mode === 'side' && destination.mode === 'side' && applied.session_id !== destination.session_id)) {
      throw new Error('Invalid relay data');
    }
    return applied;
  }
  async attachment(file: string, _mime: string, signal?: AbortSignal): Promise<Attachment> {
    return parseAttachment(await this.call(`/v1/files/${encodeURIComponent(file)}`,undefined,signal));
  }
}
