import type { Message } from './types';

const FAST_MS = 1000;
const READ_RETRIES_MS = [2000, 4000, 8000];
const QUIET_MS = 5000;
const MAX_WAIT_MS = 120000;

// Temporary receive cadence only. Nothing here changes saved settings or resends a request.
export class ReplyPoll {
  private pending = new Map<string, { deadline: number; content?: string; changedAt?: number }>();

  private failedReads = 0;

  sent(id: string, now = Date.now()) {
    this.failedReads = 0;
    this.pending.set(id, { deadline: now + MAX_WAIT_MS });
  }

  observe(messages: Message[], now = Date.now()) {
    this.failedReads = 0;
    for (const [id, wait] of this.pending) {
      const replies = messages.filter(message => message.reply_to === id && message.from !== 'You')
        .sort((a, b) => a.id.localeCompare(b.id));
      if (!replies.length) continue;
      // A first partial reply is not completion. Keep following changes until it goes quiet.
      const content = JSON.stringify(replies.map(m => [m.id, m.type, m.text, m.image_file, m.audio_file, m.ts]));
      if (wait.content !== content) { wait.content = content; wait.changedAt = now; }
    }
  }

  private waiting(now: number): boolean {
    for (const [id, wait] of this.pending) {
      if (now >= wait.deadline || (wait.changedAt !== undefined && now - wait.changedAt >= QUIET_MS)) this.pending.delete(id);
    }
    return this.pending.size > 0;
  }

  delay(normalMs: number, now = Date.now()): number {
    return this.waiting(now) ? Math.min(normalMs, FAST_MS) : normalMs;
  }

  afterReadError(error: unknown, fallbackMs: number, now = Date.now()): number {
    const transient = error instanceof TypeError || (error instanceof Error &&
      (error.name === 'TimeoutError' || /^HTTP (408|5\d\d)$/.test(error.message)));
    if (transient && this.waiting(now) && this.failedReads < READ_RETRIES_MS.length) {
      return READ_RETRIES_MS[this.failedReads++]!;
    }
    this.clear();
    return fallbackMs;
  }

  clear() { this.pending.clear(); this.failedReads = 0; }
}
