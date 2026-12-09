// Wiring of the queue integration into the app (tasks 7.1-7.3, ADR 0014).
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config.js';
import { optionEnabled } from '../access-mode-options.js';
import type { PrismaClient } from '../db.js';
import { createEntitlements } from '../platform/entitlements/index.js';
import { registerQueueDevMock } from './dev-mock.js';
import type { QueueFetcher } from './fetcher.js';
import { createQueueService, type QueueService } from './service.js';
import { DEV_POLICY, STRICT_POLICY, type SsrfPolicy } from './ssrf.js';
import { createKeyVault, type KeyVault } from './vault.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** Queue system poller and checker (7.x). */
    queue: QueueService;
    /** Encryption of the stored API keys; `available=false` without QUEUE_KEY_SECRET. */
    queueVault: KeyVault;
    /** Address policy of the queue URL (strict in production). */
    queuePolicy: SsrfPolicy;
  }
}

export interface QueueOptions {
  /** Start the scheduler on `ready`. Default: everywhere except NODE_ENV=test. */
  autoStart?: boolean;
  /** Test seam: replaces the network. */
  fetcher?: QueueFetcher;
  /** Test seam: default is strict; QUEUE_ALLOW_LOCAL=true gives the local mode. */
  policy?: SsrfPolicy;
  maxPerMinute?: number;
  onlyOrganizations?: string[];
  timeoutMs?: number;
  now?: () => number;
}

export function registerQueue(
  app: FastifyInstance,
  deps: { config: Config; db: PrismaClient; options?: QueueOptions },
): QueueService {
  const { config, db } = deps;
  const o = deps.options ?? {};
  const vault = createKeyVault(config.queueKeySecret, config.queueKeySecretPrevious);
  // STRICT unless the operator explicitly asked for the local mode (QUEUE_ALLOW_LOCAL=true).
  const strict = { ...STRICT_POLICY, allowedPorts: config.queueAllowedPorts };
  const policy = o.policy ?? (config.queueAllowLocal ? DEV_POLICY : strict);
  if (config.queueAllowLocal && config.nodeEnv !== 'test') {
    app.log.warn(
      'QUEUE_ALLOW_LOCAL is on: queue URLs may be http/loopback and the dev mock is served',
    );
    if (config.publicUrl?.startsWith('https://')) {
      app.log.warn(
        'QUEUE_ALLOW_LOCAL is on although PUBLIC_URL is https: turn it off on a real deployment',
      );
    }
  }
  if (!config.isProduction && config.publicUrl?.startsWith('https://')) {
    app.log.warn('NODE_ENV is not production but PUBLIC_URL is https: is this a real deployment?');
  }
  const entitlements = createEntitlements({ db, ...(o.now ? { clock: o.now } : {}) });
  const service = createQueueService({
    db,
    allowed: (id) => optionEnabled(entitlements, id, 'queue'),
    changes: app.changes,
    vault,
    policy,
    log: app.log,
    ...(o.fetcher ? { fetcher: o.fetcher } : {}),
    ...(o.maxPerMinute ? { maxPerMinute: o.maxPerMinute } : {}),
    ...(o.onlyOrganizations ? { onlyOrganizations: o.onlyOrganizations } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    ...(o.now ? { now: o.now } : {}),
  });
  app.decorate('queue', service);
  app.decorate('queueVault', vault);
  app.decorate('queuePolicy', policy);
  if (config.queueAllowLocal && !config.isProduction)
    registerQueueDevMock(app, config.queueMockKey);
  if (o.autoStart ?? config.nodeEnv !== 'test') {
    app.addHook('onReady', async () => service.start());
  }
  app.addHook('onClose', async () => service.stop());
  return service;
}
