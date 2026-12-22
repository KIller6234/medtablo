// СА-12 (ADR 0048): who reads the settings, and in which order: the superadmin first, then the
// environment. With nothing set in the superadmin everything is as it was.
import type { SettingKey } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tokenClientSource } from '../../alerts/index.js';
import { startFakeUpstream, type FakeUpstream } from '../../alerts/fake-upstream.js';
import { createAlertsService } from '../../alerts/service.js';
import { createPrisma } from '../../db.js';
import type { SmtpConfig } from '../../config.js';
import { resolveAlertsToken, resolveSmtp } from './consumers.js';

const reader = (values: Partial<Record<SettingKey, string>>) => ({
  peek: (key: SettingKey) => values[key],
});
const ENV_SMTP: SmtpConfig = {
  host: 'env.example.org',
  port: 465,
  user: 'env-user',
  pass: 'env-pass',
  from: 'env@example.org',
};

describe('resolveSmtp', () => {
  it('uses the environment when the superadmin has nothing', () => {
    expect(resolveSmtp(reader({}), ENV_SMTP)).toBe(ENV_SMTP);
    expect(resolveSmtp(reader({}), undefined)).toBeUndefined();
  });

  it('prefers the superadmin and takes its group as a whole (no password of the environment)', () => {
    const got = resolveSmtp(
      reader({ 'mail.host': 'smtp.example.org', 'mail.from': 'a@example.org' }),
      ENV_SMTP,
    );
    expect(got).toEqual({
      host: 'smtp.example.org',
      port: 587,
      user: undefined,
      pass: undefined,
      from: 'a@example.org',
    });
  });

  it('needs the host AND the sender, like the environment does', () => {
    expect(resolveSmtp(reader({ 'mail.host': 'smtp.example.org' }), ENV_SMTP)).toBe(ENV_SMTP);
    expect(resolveSmtp(reader({ 'mail.from': 'a@example.org' }), undefined)).toBeUndefined();
  });

  it('takes the port, the user and the password of the superadmin', () => {
    const got = resolveSmtp(
      reader({
        'mail.host': 'h.example.org',
        'mail.from': 'a@example.org',
        'mail.port': '2525',
        'mail.user': 'u',
        'mail.password': 'p',
      }),
      undefined,
    );
    expect(got).toMatchObject({ port: 2525, user: 'u', pass: 'p' });
  });
});

describe('resolveSmtp with a password that does not open', () => {
  it('falls back to the environment and names the key, never uses the host without its password', () => {
    const values: Partial<Record<SettingKey, string>> = {
      'mail.host': 'smtp.example.org',
      'mail.from': 'a@example.org',
    };
    const told: string[] = [];
    const settings = {
      peek: (k: SettingKey) => values[k],
      rows: () => new Map([['mail.password', { unreadable: true, value: undefined }]]) as never,
    };
    expect(resolveSmtp(settings, ENV_SMTP, (k) => told.push(k))).toBe(ENV_SMTP);
    expect(told).toEqual(['mail.password']);
    expect(resolveSmtp(settings, undefined)).toBeUndefined();
  });
});

describe('resolveAlertsToken', () => {
  it('the superadmin wins, else the environment, else nothing', () => {
    expect(resolveAlertsToken(reader({ 'alerts.token': 'from-ui-0123456789' }), 'from-env')).toBe(
      'from-ui-0123456789',
    );
    expect(resolveAlertsToken(reader({}), 'from-env')).toBe('from-env');
    expect(resolveAlertsToken(reader({}), undefined)).toBeUndefined();
  });
});

describe('the Ukraine Alarm client follows the setting while the app runs', () => {
  let up: FakeUpstream;
  beforeAll(async () => {
    up = await startFakeUpstream();
  });
  afterAll(async () => {
    await up.close();
  });

  it('sends the key of the moment, builds a client once per key, and none without a key', async () => {
    const values: Partial<Record<SettingKey, string>> = {};
    const source = tokenClientSource(
      { alertsToken: 'env-token-0123456789', alertsApiBase: up.url },
      {
        peek: (k) => values[k],
      },
    );
    const first = source()!;
    expect(source()).toBe(first);
    up.state.token = 'env-token-0123456789';
    expect((await first.alerts()).kind).toBe('ok');
    values['alerts.token'] = 'ui-token-0123456789';
    up.state.token = 'ui-token-0123456789';
    const second = source()!;
    expect(second).not.toBe(first);
    expect((await second.alerts()).kind).toBe('ok');
    expect(up.requests.at(-1)?.authorization).toBe('ui-token-0123456789');
    delete values['alerts.token'];
    expect(source()).not.toBe(second);
    const none = tokenClientSource({ alertsToken: undefined, alertsApiBase: up.url }, reader({}));
    expect(none()).toBeNull();
  });

  it('the service runs its loop without a key, says no_token, and follows a key that appears', async () => {
    const values: Partial<Record<SettingKey, string>> = {};
    const db = createPrisma();
    const make = (client: Parameters<typeof createAlertsService>[0]['client']) =>
      createAlertsService({
        db,
        client,
        changes: { touch: () => undefined },
        audit: { write: () => undefined } as never,
        stateStore: null,
      });
    const dynamic = make(
      tokenClientSource(
        { alertsToken: undefined, alertsApiBase: up.url },
        { peek: (k) => values[k] },
      ),
    );
    const fixed = make(null);
    try {
      await dynamic.start({ firstDelayMs: 600_000 });
      await fixed.start({ firstDelayMs: 600_000 });
      // A fixed "no key" never polls (as before); a source may get its key later.
      expect(fixed.loopRunning()).toBe(false);
      expect(dynamic.loopRunning()).toBe(true);
      expect(dynamic.health().status).toBe('no_token');
      expect(dynamic.health().hasData).toBe(false);
      values['alerts.token'] = 'late-token-0123456789';
      expect(dynamic.health().status).toBe('starting');
      delete values['alerts.token'];
      expect(dynamic.health().status).toBe('no_token');
    } finally {
      await dynamic.stop();
      await fixed.stop();
      await db.$disconnect();
    }
  });
});
