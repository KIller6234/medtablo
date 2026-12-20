import { randomBytes } from 'node:crypto';
import {
  SCREEN_LIMITS,
  type ClientKind,
  type PairStatusResponse,
  type ScreenPairPreview,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { AppError, PublicAppError } from '../http-errors.js';
import { lockLiveClient } from '../platform/clients/context.js';
import { assertCanCreate, type Entitlements } from '../platform/entitlements/index.js';
import { forOrganization, type WriteHooks } from '../tenant.js';
import { withConflictRetry } from '../tx-errors.js';
import { floorGone } from '../floors/lookup.js';
import type { BranchScope } from '../switcher/active-branch.js';
import { assertScreenFloor } from './screen-service.js';
import { unscopedAuthRepo } from '../auth/unscoped.js';
import type { Actor, Attempts } from './attempts.js';
import { hashScreenToken } from './guards.js';
import type { KnownTokens } from './known-tokens.js';
import type { PairingStore } from './pairing-store.js';
import { SCREEN_SELECT } from './present.js';

export const invalidCode = () =>
  new AppError(404, 'pair_code_invalid', 'Код не знайдено або застарів. Перевірте код на екрані.');
const busy = () =>
  new PublicAppError(503, 'pair_busy', 'Підключення нових екранів тимчасово недоступне', {
    retryAfterSec: 60,
  });

export interface PairDeps {
  db: PrismaClient;
  store: PairingStore;
  attempts: Attempts;
  known: KnownTokens;
  clock: () => number;
  entitlements: Entitlements;
}

export interface PairInput {
  code: string;
  name: string;
  floorId: string | null;
}

export function createPairService(deps: PairDeps) {
  const { db, store, attempts, known, clock, entitlements } = deps;
  const repo = unscopedAuthRepo(db);

  return {
    /** Public. The raw token leaves the process exactly once, in this return value. */
    requestPair(hints: { client: ClientKind; v: string }, ipKey: string) {
      const token = `st_${randomBytes(32).toString('base64url')}`;
      const res = store.add({ tokenHash: hashScreenToken(token), ipKey, ...hints });
      if (!res.ok) {
        throw res.reason === 'ip_cap'
          ? new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
              retryAfterSec: 60,
            })
          : busy();
      }
      return { code: res.entry.code, token, expiresAt: new Date(res.entry.expiresAt) };
    },

    /** Is the token hash a pending code or a screen this process has already seen? Memory only. */
    knows(hash: string): boolean {
      return store.byToken(hash) !== undefined || known.has(hash);
    },

    async status(token: string): Promise<PairStatusResponse> {
      const hash = hashScreenToken(token);
      const pending = store.byToken(hash);
      if (pending) {
        return {
          status: 'pending',
          code: pending.code,
          expiresAt: new Date(pending.expiresAt).toISOString(),
        };
      }
      const row = await repo.findScreenByTokenHash(hash);
      if (!row || row.organization.deletedAt) {
        known.delete(hash);
        return { status: 'unknown' };
      }
      known.add(hash);
      return { status: 'paired', screen: { id: row.id, name: row.name, floorId: row.floorId } };
    },

    /** Read-only: the code stays valid. Failed lookups count against the actor. */
    preview(actor: Actor, code: string, ipKey: string): ScreenPairPreview {
      attempts.assertAllowed(actor);
      const e = store.byCode(code);
      if (!e) {
        attempts.recordFailure(actor);
        throw invalidCode();
      }
      return {
        ageSec: Math.floor((clock() - e.createdAt) / 1000),
        expiresAt: new Date(e.expiresAt).toISOString(),
        client: e.client,
        playerVersion: e.v,
        // Advisory only (ADR 0005 Amendments 12): behind Cloudflare both sides are edge addresses.
        sameNetwork: e.ipKey === ipKey,
      };
    },

    /**
     * Claim (synchronous, so two admins cannot both get the code), then insert, then retire the
     * code. Any failure releases the claim: the code stays usable until it expires.
     */
    async pair(
      actor: Actor,
      input: PairInput,
      hooks: WriteHooks,
      scope: BranchScope | null = null,
    ) {
      attempts.assertAllowed(actor);
      const entry = store.claim(input.code);
      if (!entry) {
        attempts.recordFailure(actor);
        throw invalidCode();
      }
      try {
        const { organizationId } = actor;
        await entitlements.preload(organizationId);
        const scoped = forOrganization(db, organizationId, hooks);
        // Serializable: parallel pairs at a limit cannot both pass the count; the one that lost
        // runs again and gets the limit answer.
        const screen = await withConflictRetry(() =>
          scoped.$transaction(
            async (tx) => {
              if (!(await lockLiveClient(tx, organizationId))) {
                throw new AppError(404, 'not_found', 'Заклад не знайдено');
              }
              await assertScreenFloor(tx, input.floorId, scope);
              // Unpaired rows (no token) hold no device: they do not use the limits.
              const paired = () => tx.screen.count({ where: { tokenHash: { not: null } } });
              await assertCanCreate(entitlements, organizationId, 'screens', {
                screen: { count: paired },
                user: tx.user,
                branch: tx.branch,
              });
              if ((await paired()) >= SCREEN_LIMITS.perOrganization) {
                throw new AppError(
                  409,
                  'screen_limit',
                  'Досягнуто ліміт кількості екранів закладу',
                );
              }
              return tx.screen.create({
                data: {
                  organizationId: '',
                  name: input.name,
                  floorId: input.floorId,
                  tokenHash: entry.tokenHash,
                },
                select: SCREEN_SELECT,
              });
            },
            { isolationLevel: 'Serializable' },
          ),
        );
        store.complete(entry.tokenHash);
        known.add(entry.tokenHash);
        return screen;
      } catch (e) {
        store.unclaim(entry.tokenHash);
        return floorGone(e);
      }
    },
  };
}
export type PairService = ReturnType<typeof createPairService>;
