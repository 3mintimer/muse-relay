import { parseWidget, WIDGET_MAX_BYTES } from '../../protocol/widget.mjs';
import { combinedSignal } from './protocol';

export async function fetchWidget(url: string, headers: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
    signal: combinedSignal(signal), redirect: 'error', credentials: 'omit', cache: 'no-store',
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > WIDGET_MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('Widget read failed');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > WIDGET_MAX_BYTES) throw new Error('Widget too large');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel();
    throw error;
  } finally {
    reader.releaseLock();
  }
  const data: unknown = JSON.parse(text + decoder.decode());
  return data === null ? null : parseWidget(data);
}
