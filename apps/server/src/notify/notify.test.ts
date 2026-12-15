// Notifications of the monitoring (P1.15, ADR 0024): the Telegram adapter, the dedup centre and the
// rule that the bot token never reaches a log, a message, a config error or a response.
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.js';
import { LOG_REDACT_PATHS } from '../app.js';
import {
  ConsoleNotifier,
  createNotificationCenter,
  createNotifier,
  NotifyError,
  OffNotifier,
  TelegramNotifier,
} from './index.js';

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw_';
const CHAT = '-1001234567890';
const log = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });
const printed = (l: ReturnType<typeof log>) =>
  JSON.stringify([l.info.mock.calls, l.warn.mock.calls, l.error.mock.calls]);
const ok = () => new Response('{"ok":true}', { status: 200 });

describe('Telegram configuration', () => {
  it('is off without the variables, and the notifier is the console one outside production', () => {
    const config = loadConfig({});
    expect(config.telegram).toBeUndefined();
    expect(config.telegramIncomplete).toBe(false);
    expect(createNotifier(config, log())).toBeInstanceOf(ConsoleNotifier);
  });

  it('is off (not a console one) in production without the variables', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
      SESSION_SECRET: 'session-secret-session-secret-session-123',
      PUBLIC_URL: 'https://app.example.org',
    });
    expect(createNotifier(config, log())).toBeInstanceOf(OffNotifier);
  });

  it('is on only with BOTH the token and the chat', () => {
    expect(loadConfig({ TELEGRAM_BOT_TOKEN: TOKEN }).telegram).toBeUndefined();
    expect(loadConfig({ TELEGRAM_BOT_TOKEN: TOKEN }).telegramIncomplete).toBe(true);
    expect(loadConfig({ TELEGRAM_CHAT_ID: CHAT }).telegramIncomplete).toBe(true);
    const config = loadConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: CHAT });
    expect(config.telegram).toEqual({ botToken: TOKEN, chatId: CHAT });
    expect(createNotifier(config, log())).toBeInstanceOf(TelegramNotifier);
  });

  it('refuses a malformed token or chat without echoing the value', () => {
    const bad = 'not-a-token-but-a-secret-looking-value';
    let message = '';
    try {
      loadConfig({ TELEGRAM_BOT_TOKEN: bad, TELEGRAM_CHAT_ID: CHAT });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/TELEGRAM_BOT_TOKEN/);
    expect(message).not.toContain(bad);
    expect(() => loadConfig({ TELEGRAM_CHAT_ID: 'abc def' })).toThrow(/TELEGRAM_CHAT_ID/);
    expect(
      loadConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '@my_channel' }).telegram,
    ).toBeDefined();
  });

  it('the dedup window is 60 min by default and bounded', () => {
    expect(loadConfig({}).notifyDedupMs).toBe(3_600_000);
    expect(loadConfig({ NOTIFY_DEDUP_MIN: '5' }).notifyDedupMs).toBe(300_000);
    expect(() => loadConfig({ NOTIFY_DEDUP_MIN: '0' })).toThrow(/NOTIFY_DEDUP_MIN/);
    expect(() => loadConfig({ NOTIFY_DEDUP_MIN: '5000' })).toThrow(/NOTIFY_DEDUP_MIN/);
  });

  it('the token field names are redacted in the logs', () => {
    expect(LOG_REDACT_PATHS).toContain('["botToken"]');
    expect(LOG_REDACT_PATHS).toContain('["TELEGRAM_BOT_TOKEN"]');
  });
});

describe('TelegramNotifier', () => {
  it('posts to the fixed Telegram host with the chat and the text, JSON, no preview', async () => {
    const fetchFn = vi.fn(async () => ok());
    const notifier = new TelegramNotifier({ botToken: TOKEN, chatId: CHAT, fetch: fetchFn });
    await notifier.send('Тест');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      chat_id: CHAT,
      text: 'Тест',
      disable_web_page_preview: true,
    });
    expect(init.redirect).toBe('error');
  });

  it('a non-2xx answer rejects with the status only, never the URL or the answer', async () => {
    const fetchFn = vi.fn(async () => new Response(`bad ${TOKEN}`, { status: 401 }));
    const notifier = new TelegramNotifier({ botToken: TOKEN, chatId: CHAT, fetch: fetchFn });
    const err = await notifier.send('x').then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotifyError);
    expect((err as NotifyError).message).toBe('telegram answered HTTP 401');
    expect((err as NotifyError).message).not.toContain(TOKEN);
  });

  it('a network error that carries the URL is rewritten without it', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError(`fetch failed: https://api.telegram.org/bot${TOKEN}/sendMessage`);
    });
    const notifier = new TelegramNotifier({ botToken: TOKEN, chatId: CHAT, fetch: fetchFn });
    const err = (await notifier.send('x').catch((e: unknown) => e)) as NotifyError;
    expect(err).toBeInstanceOf(NotifyError);
    expect(`${err.message} ${err.stack ?? ''} ${String(err.cause ?? '')}`).not.toContain(TOKEN);
  });

  it('gives up after the timeout and passes an abort signal', async () => {
    const fetchFn = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
        }),
    );
    const notifier = new TelegramNotifier({
      botToken: TOKEN,
      chatId: CHAT,
      fetch: fetchFn as unknown as typeof fetch,
      timeoutMs: 20,
    });
    await expect(notifier.send('x')).rejects.toThrow('telegram request timed out');
  });
});

describe('notification centre', () => {
  const make = (send: (text: string) => Promise<void>, dedupMs = 60_000) => {
    let now = 1_000_000;
    const l = log();
    const notifier = { kind: 'console' as const, send: vi.fn(send) };
    const center = createNotificationCenter({ notifier, log: l, clock: () => now, dedupMs });
    return { center, notifier, l, advance: (ms: number) => void (now += ms) };
  };

  it('sends once per type inside the window, again after it, and types are independent', async () => {
    const { center, notifier, advance } = make(async () => {});
    expect(await center.raise('db_down', 'a')).toBe('sent');
    expect(await center.raise('db_down', 'a')).toBe('deduped');
    expect(await center.raise('alerts_poller', 'b')).toBe('sent');
    advance(59_999);
    expect(await center.raise('db_down', 'a')).toBe('deduped');
    advance(2);
    expect(await center.raise('db_down', 'a')).toBe('sent');
    expect(notifier.send).toHaveBeenCalledTimes(3);
  });

  it('a failing transport never throws, is logged without the text, and retries sooner than the window', async () => {
    const { center, notifier, l, advance } = make(async () => {
      throw new NotifyError('telegram answered HTTP 500');
    }, 3_600_000);
    expect(await center.raise('db_down', `secret ${TOKEN}`)).toBe('failed');
    expect(l.warn).toHaveBeenCalled();
    expect(printed(l)).not.toContain(TOKEN);
    expect(await center.raise('db_down', 'x')).toBe('deduped');
    advance(5 * 60_000 + 1);
    expect(await center.raise('db_down', 'x')).toBe('failed');
    expect(notifier.send).toHaveBeenCalledTimes(2);
  });

  it('does not run two sends of one type at once', async () => {
    let release: () => void = () => {};
    const { center, notifier } = make(
      () => new Promise<void>((resolve) => void (release = resolve)),
    );
    const first = center.raise('db_down', 'a');
    expect(await center.raise('db_down', 'a')).toBe('deduped');
    release();
    expect(await first).toBe('sent');
    expect(notifier.send).toHaveBeenCalledTimes(1);
  });

  it('the off notifier sends nothing and reports it', async () => {
    const l = log();
    const center = createNotificationCenter({
      notifier: new OffNotifier(),
      log: l,
      clock: Date.now,
      dedupMs: 1000,
    });
    expect(await center.raise('db_down', 'a')).toBe('off');
  });

  it('end to end: the token is in no log line of a failed Telegram send', async () => {
    const l = log();
    const fetchFn = vi.fn(async () => {
      throw new Error(`getaddrinfo ENOTFOUND api.telegram.org /bot${TOKEN}/sendMessage`);
    });
    const notifier = new TelegramNotifier({ botToken: TOKEN, chatId: CHAT, fetch: fetchFn });
    const center = createNotificationCenter({ notifier, log: l, clock: Date.now, dedupMs: 1000 });
    expect(await center.raise('db_down', 'База даних недоступна')).toBe('failed');
    expect(printed(l)).not.toContain(TOKEN);
    expect(printed(l)).not.toContain('AAHdqTcv');
  });
});

describe('notification centre: recovery (R1.8a)', () => {
  function make(fail = false) {
    let t = 1_000_000;
    const sent: string[] = [];
    const notifier = {
      kind: 'console' as const,
      send: vi.fn(async (x: string) => {
        if (fail) throw new Error('boom');
        sent.push(x);
      }),
    };
    const center = createNotificationCenter({
      notifier,
      log: log(),
      clock: () => t,
      dedupMs: 60_000,
    });
    return { center, sent, tick: (ms: number) => (t += ms), notifier };
  }

  it('says nothing about recovery when no alert was delivered', async () => {
    const { center, sent } = make();
    expect(await center.resolve('disk_low', 'ok again')).toBe('none');
    expect(sent).toEqual([]);
  });

  it('sends the recovery once, then lets a new problem through at once', async () => {
    const { center, sent, tick } = make();
    await center.raise('disk_low', 'low');
    tick(1000);
    expect(await center.raise('disk_low', 'low')).toBe('deduped');
    expect(await center.resolve('disk_low', 'fine')).toBe('sent');
    expect(await center.resolve('disk_low', 'fine')).toBe('none');
    tick(1000);
    expect(await center.raise('disk_low', 'low again')).toBe('sent');
    expect(sent).toEqual(['low', 'fine', 'low again']);
  });

  it('a failed recovery is retried and never throws', async () => {
    const { center, notifier } = make();
    await center.raise('backup_stale', 'x');
    notifier.send.mockRejectedValueOnce(new Error('down'));
    expect(await center.resolve('backup_stale', 'y')).toBe('failed');
    expect(await center.resolve('backup_stale', 'y')).toBe('sent');
  });
});

describe('host monitoring configuration (R1.8a)', () => {
  it('has defaults: 15 %, 5 GB, 26 h, no backup dir', () => {
    const c = loadConfig({});
    expect(c.hostMonitor).toMatchObject({
      minFreePercent: 15,
      minFreeGb: 5,
      backupMaxAgeHours: 26,
      backupDir: undefined,
    });
  });

  it('reads the variables and validates ranges', () => {
    const c = loadConfig({
      MONITOR_DISK_MIN_PERCENT: '10',
      MONITOR_DISK_MIN_GB: '2',
      MONITOR_BACKUP_MAX_AGE_HOURS: '30',
      BACKUP_DIR: '/var/backups/medtablo',
      MONITOR_DISK_PATH: '/srv',
    });
    expect(c.hostMonitor).toMatchObject({
      minFreePercent: 10,
      minFreeGb: 2,
      backupMaxAgeHours: 30,
      backupDir: '/var/backups/medtablo',
      diskPath: '/srv',
    });
    expect(() => loadConfig({ BACKUP_DIR: 'relative/dir' })).toThrow(/BACKUP_DIR/);
    expect(() => loadConfig({ MONITOR_DISK_PATH: '../x' })).toThrow(/MONITOR_DISK_PATH/);
    expect(loadConfig({ BACKUP_DIR: '' }).hostMonitor.backupDir).toBeUndefined();
    expect(() => loadConfig({ MONITOR_DISK_MIN_PERCENT: '0' })).toThrow(/MONITOR_DISK_MIN_PERCENT/);
    expect(() => loadConfig({ MONITOR_DISK_MIN_PERCENT: '95' })).toThrow(
      /MONITOR_DISK_MIN_PERCENT/,
    );
    expect(() => loadConfig({ MONITOR_DISK_MIN_GB: '-1' })).toThrow(/MONITOR_DISK_MIN_GB/);
    expect(() => loadConfig({ MONITOR_BACKUP_MAX_AGE_HOURS: '0' })).toThrow(
      /MONITOR_BACKUP_MAX_AGE_HOURS/,
    );
  });
});
