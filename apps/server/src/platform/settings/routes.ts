// /api/platform/settings (СА-12, ADR 0048). Reading: the owner and the manager; the manager sees the
// open values and which secrets are set. Changing: the owner only, always with a fresh step-up
// (ADR 0038) and a reason. A secret is never in an answer, a log line or a journal row: the list
// says only "set / not set".
import {
  settingDef,
  settingDeleteSchema,
  settingPutSchema,
  settingsPatchSchema,
  validateSettingValue,
  type SettingKey,
} from '@medtablo/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ipBucketKey } from '../../client-ip.js';
import type { Config } from '../../config.js';
import { AppError, validate } from '../../http-errors.js';
import {
  isConsoleTransport,
  MailDeliveryError,
  platformSettingsChangedMail,
} from '../../mail/index.js';
import { settleWithin } from '../../settle.js';
import { writePlatformAudit } from '../audit.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import {
  applySettings,
  listSettings,
  secretsKeyMissing,
  type Applied,
  type EnvPresence,
} from './service.js';

const BODY_LIMIT = 8 * 1024;
const WRITE_DEFAULT = { max: 10, timeWindowMs: 60_000 };
const MAIL_DEFAULT = { max: 3, timeWindowMs: 60_000 };

const keyParams = z.object({ key: z.string().max(40) });

/** What the environment already provides: shown as "задано в середовищі сервера", never the value. */
export function envPresence(config: Config): EnvPresence {
  return {
    'mail.host': config.smtp !== undefined,
    'mail.port': config.smtp !== undefined,
    'mail.user': Boolean(config.smtp?.user),
    'mail.from': config.smtp !== undefined,
    'mail.password': Boolean(config.smtp?.pass),
    'alerts.token': config.alertsToken !== undefined,
    'telegram.botToken': config.telegram !== undefined,
  };
}

const noStore = async (_req: unknown, reply: FastifyReply, payload: unknown) => {
  void reply.header('Cache-Control', 'no-store');
  return payload;
};

export const settingsModule: PlatformModule = (
  scope,
  { config, db, clientIp, settings, bulkRateLimit },
) => {
  const read = { onRequest: platformGuard('owner', 'manager'), onSend: noStore };
  const window = bulkRateLimit ?? WRITE_DEFAULT;
  const spec = { max: window.max, timeWindow: window.timeWindowMs };
  const perIp = scope.createRateLimit(spec);
  const perUser = scope.createRateLimit({
    ...spec,
    keyGenerator: (req) => req.platform?.user.id ?? ipBucketKey(clientIp(req)),
  });
  const mailSpec = { max: MAIL_DEFAULT.max, timeWindow: MAIL_DEFAULT.timeWindowMs };
  const mailPerUser = scope.createRateLimit({
    ...mailSpec,
    keyGenerator: (req) => req.platform?.user.id ?? ipBucketKey(clientIp(req)),
  });
  const limit = (check: typeof perIp) => async (req: FastifyRequest) => {
    const result = await check(req);
    if (!result.isAllowed && result.isExceeded) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
  const change = {
    onRequest: [limit(perIp), platformGuard('owner'), limit(perUser), requireStepUp],
    bodyLimit: BODY_LIMIT,
    onSend: noStore,
  };
  const who = (req: FastifyRequest) => ({
    actor: req.platform!.user,
    ip: clientIp(req),
  });
  /** After the commit: the owners of the platform are told which keys of the seller or the payment group changed. */
  async function tellOwners(req: FastifyRequest, applied: Applied): Promise<void> {
    if (applied.notify.length === 0) return;
    try {
      const owners = await db.platformUser.findMany({
        where: { role: 'owner', disabledAt: null },
        select: { email: true },
      });
      const sends = owners.flatMap((o) =>
        applied.notify.map((n) =>
          scope.mailTransport
            .send({
              to: o.email,
              ...platformSettingsChangedMail({
                actor: req.platform!.user.email,
                group: n.group,
                keys: n.keys,
              }),
            })
            .catch((err: unknown) =>
              req.log.warn(
                { code: err instanceof MailDeliveryError ? err.code : 'EUNKNOWN' },
                'settings notice not sent',
              ),
            ),
        ),
      );
      await settleWithin(Promise.all(sends), 8_000);
    } catch (err) {
      req.log.warn({ err: (err as Error).name }, 'settings notice failed');
    }
  }
  const mailReady = () => !isConsoleTransport(scope.mailTransport);
  const answer = (req: FastifyRequest) =>
    listSettings(settings, envPresence(config), {
      canEdit: req.platform!.user.role === 'owner',
      mailReady: mailReady(),
    });

  /** The key of the path: unknown names are 404 (nothing about the registry is guessable). */
  const keyOf = (req: FastifyRequest): SettingKey => {
    const { key } = validate(req).params(keyParams);
    if (!settingDef(key)) throw new AppError(404, 'not_found', 'Невідомий параметр');
    return key as SettingKey;
  };
  const invalid = (message: string) => new AppError(400, 'invalid_value', message);

  scope.get('/settings', read, async (req) => {
    // The cache is the truth; a read refreshes it when the database is reachable.
    await settings.refresh().catch(() => undefined);
    return answer(req);
  });

  // The open keys of one group at once; a null or empty value clears the key.
  scope.patch('/settings', change, async (req) => {
    const body = validate(req).body(settingsPatchSchema);
    const values = new Map<SettingKey, string | null>();
    for (const [key, raw] of Object.entries(body.values)) {
      const check = raw === null || raw.trim() === '' ? null : validateSettingValue(key, raw);
      values.set(key as SettingKey, check && check.ok ? check.value : null);
    }
    const applied = await applySettings(db, settings, { ...who(req), reason: body.reason }, values);
    await settings.changed();
    await tellOwners(req, applied);
    return answer(req);
  });

  scope.put('/settings/:key', change, async (req) => {
    const key = keyOf(req);
    const body = validate(req).body(settingPutSchema);
    const check = validateSettingValue(key, body.value);
    if (!check.ok) throw invalid(check.error);
    if (settingDef(key)!.secret && !settings.secretsAvailable) throw secretsKeyMissing();
    const applied = await applySettings(
      db,
      settings,
      { ...who(req), reason: body.reason },
      new Map([[key, check.value]]),
    );
    await settings.changed();
    await tellOwners(req, applied);
    return answer(req);
  });

  scope.delete('/settings/:key', change, async (req) => {
    const key = keyOf(req);
    const body = validate(req).body(settingDeleteSchema);
    const applied = await applySettings(
      db,
      settings,
      { ...who(req), reason: body.reason },
      new Map([[key, null]]),
    );
    await settings.changed();
    await tellOwners(req, applied);
    return answer(req);
  });

  // A letter to the address of the signed-in owner through the mail as it is now configured. Nothing
  // is saved; the journal gets the fact and the outcome class, not the address.
  scope.post(
    '/settings/test-mail',
    {
      onRequest: [limit(perIp), platformGuard('owner'), limit(mailPerUser)],
      bodyLimit: 1024,
      onSend: noStore,
    },
    async (req) => {
      const user = req.platform!.user;
      let delivery: 'sent' | 'failed' | 'not_configured' = 'sent';
      let code: string | undefined;
      if (!mailReady()) {
        delivery = 'not_configured';
      } else {
        try {
          await scope.mailTransport.send({
            to: user.email,
            subject: 'МедТабло: тестовий лист',
            text: 'Це тестовий лист суперадмінки МедТабло. Якщо ви його отримали, відправлення пошти працює.',
            kind: 'platform_setup',
          });
        } catch (err) {
          delivery = 'failed';
          // Only the delivery code (EAUTH, ECONNREFUSED ...): the text of a server answer may quote the address.
          code = err instanceof MailDeliveryError ? err.code : 'EUNKNOWN';
          req.log.warn({ code }, 'platform test mail failed');
        }
      }
      await db.$transaction((tx) =>
        writePlatformAudit(tx, {
          ...who(req),
          action: 'setting.test_mail',
          entity: 'platform_setting',
          after: { result: delivery },
          reason: 'Тестовий лист налаштувань пошти',
        }),
      );
      return { delivery, ...(code ? { code } : {}) };
    },
  );
};
