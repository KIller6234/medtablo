import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetryingTransport } from './queue.js';
import { MailDeliveryError, type MailMessage, type MailTransport } from './transport.js';

const temporary = () => new MailDeliveryError('EENVELOPE', 451);
const permanent = () => new MailDeliveryError('EENVELOPE', 550);
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const mail = (key: string | null = 'k', extra: Partial<MailMessage> = {}): MailMessage => ({
  to: 'olena@example.org',
  subject: 's',
  text: 'token=SECRET',
  kind: 'password_reset',
  ...(key === null ? {} : { retry: { key } }),
  ...extra,
});
/** Fails with each error of the list in turn, then delivers. */
function scripted(...errors: Error[]) {
  const sent: MailMessage[] = [];
  const attempts: MailMessage[] = [];
  const transport: MailTransport = {
    async send(m) {
      attempts.push(m);
      const err = errors.shift();
      if (err) throw err;
      sent.push(m);
    },
  };
  return { transport, sent, attempts };
}
const DELAYS = [1000, 5000];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mail retries', () => {
  it('reports the first failure to the caller and delivers later with backoff', async () => {
    const inner = scripted(temporary(), temporary());
    const queue = createRetryingTransport(inner.transport, { log: log(), delaysMs: DELAYS });
    await expect(queue.send(mail())).rejects.toBeInstanceOf(MailDeliveryError);
    await vi.advanceTimersByTimeAsync(999);
    expect(inner.attempts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(inner.attempts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(inner.sent).toHaveLength(1);
    expect(queue.pendingCount()).toBe(0);
  });

  it('gives up after the last attempt and logs neither address nor text', async () => {
    const l = log();
    const inner = scripted(temporary(), temporary(), temporary(), temporary());
    const queue = createRetryingTransport(inner.transport, { log: l, delaysMs: DELAYS });
    await expect(queue.send(mail())).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inner.attempts).toHaveLength(3);
    expect(l.error).toHaveBeenCalledTimes(1);
    const printed = JSON.stringify([l.info.mock.calls, l.warn.mock.calls, l.error.mock.calls]);
    expect(printed).not.toContain('olena');
    expect(printed).not.toContain('SECRET');
  });

  it.each([
    ['a permanent refusal', permanent(), mail()],
    ['a mail without a retry key', temporary(), mail(null)],
  ])('does not retry %s', async (_name, error, message) => {
    const inner = scripted(error);
    const queue = createRetryingTransport(inner.transport, { log: log(), delaysMs: DELAYS });
    await expect(queue.send(message)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inner.attempts).toHaveLength(1);
  });

  it('drops a mail that is no longer wanted', async () => {
    const inner = scripted(temporary());
    const queue = createRetryingTransport(inner.transport, { log: log(), delaysMs: DELAYS });
    const stillWanted = vi.fn().mockResolvedValue(false);
    await expect(queue.send(mail('k', { retry: { key: 'k', stillWanted } }))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stillWanted).toHaveBeenCalledTimes(1);
    expect(inner.attempts).toHaveLength(1);
    expect(queue.pendingCount()).toBe(0);
  });

  it('a newer mail with the same key replaces the waiting one', async () => {
    const inner = scripted(temporary());
    const queue = createRetryingTransport(inner.transport, { log: log(), delaysMs: DELAYS });
    await expect(queue.send(mail('k', { subject: 'old' }))).rejects.toThrow();
    await queue.send(mail('k', { subject: 'new' }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inner.sent.map((m) => m.subject)).toEqual(['new']);
  });

  it('keeps a bounded queue', async () => {
    const inner = scripted(temporary(), temporary(), temporary());
    const queue = createRetryingTransport(inner.transport, {
      log: log(),
      delaysMs: DELAYS,
      maxPending: 2,
    });
    for (const key of ['a', 'b', 'c']) await expect(queue.send(mail(key))).rejects.toThrow();
    expect(queue.pendingCount()).toBe(2);
  });

  it('stop() forgets what waits and schedules nothing more', async () => {
    const l = log();
    const inner = scripted(temporary(), temporary());
    const queue = createRetryingTransport(inner.transport, { log: l, delaysMs: DELAYS });
    await expect(queue.send(mail('a'))).rejects.toThrow();
    await queue.stop();
    expect(l.warn).toHaveBeenCalledWith({ lost: 1 }, expect.any(String));
    await expect(queue.send(mail('b'))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(inner.attempts).toHaveLength(2);
    expect(queue.pendingCount()).toBe(0);
  });
});

describe('limits of the queue', () => {
  it('repeats one key at most 6 times a day', async () => {
    const send = vi.fn().mockRejectedValue(temporary());
    const queue = createRetryingTransport({ send }, { log: log(), delaysMs: [10, 10, 10] });
    for (let i = 0; i < 4; i += 1) {
      await expect(queue.send(mail())).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(send).toHaveBeenCalledTimes(4 + 6);
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    await expect(queue.send(mail())).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(10 + 4);
  });

  it('keeps places for password resets when other mails fill the queue', async () => {
    const send = vi.fn().mockRejectedValue(temporary());
    const queue = createRetryingTransport(
      { send },
      { log: log(), delaysMs: DELAYS, maxPending: 4 },
    );
    for (const key of ['a', 'b', 'c', 'd', 'e']) {
      await expect(queue.send(mail(key, { kind: 'invitation' }))).rejects.toThrow();
    }
    expect(queue.pendingCount()).toBe(3);
    await expect(queue.send(mail('reset', { kind: 'password_reset' }))).rejects.toThrow();
    expect(queue.pendingCount()).toBe(4);
  });

  it('stop() does not wait for a hung attempt for ever', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(temporary())
      .mockReturnValue(new Promise(() => undefined));
    const queue = createRetryingTransport({ send }, { log: log(), delaysMs: [10] });
    await expect(queue.send(mail())).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    let done = false;
    void queue.stop().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2000);
    expect(done).toBe(true);
  });
});
