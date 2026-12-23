// The platform journal (СА-13, ДП-11). A change is written with writePlatformAudit() on the SAME
// transaction as the change itself: no journal row, no change. The rows are immutable (triggers).
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';
import { SECRET_KEY, REDACTED } from '../audit/redact.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../http-errors.js';
import type { PlatformActor } from './roles.js';

export const REASON_MAX = 500;
/** For the body schema of every changing platform route: without a reason the request is a 400. */
export const reasonSchema = z
  .string()
  .trim()
  .min(1)
  .max(REASON_MAX)
  .refine((v) => !isUnsafeReason(v), UNSAFE_TEXT_ERROR);

/** Line breaks and tabs of a textarea are fine; other control and bidi characters are not. */
function isUnsafeReason(reason: string): boolean {
  return UNSAFE_TEXT_RE.test(reason.replace(/[\r\n\t]/g, ''));
}

export interface PlatformAuditEntry {
  actor: PlatformActor;
  ip: string | null;
  /** `partner` for the acts of a partner login (ADR 0050); the journal of a clinic never shows either. */
  actorType?: 'platform' | 'partner';
  /** e.g. `entitlement.extend`. */
  action: string;
  entity: string;
  entityId?: string;
  /** The client the change is about; absent for platform-wide changes (catalogue, team). */
  organizationId?: string;
  /** PlatformUser id, for the rows that open or close a support session (ADR 0019). */
  impersonatedBy?: string;
  /** The changed values only, never a request body. */
  before?: object;
  after?: object;
  reason: string;
}

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? REDACTED : redact(v)]),
    );
  }
  return value;
}

/** JSON first (dates become strings), then secret-looking keys are replaced. Nothing is cut. */
const snapshot = (value: object): Prisma.InputJsonValue =>
  redact(JSON.parse(JSON.stringify(value))) as Prisma.InputJsonValue;

export async function writePlatformAudit(
  tx: Prisma.TransactionClient,
  entry: PlatformAuditEntry,
): Promise<void> {
  const reason = entry.reason.trim();
  if (!reason || reason.length > REASON_MAX) {
    throw new AppError(400, 'reason_required', 'Вкажіть причину зміни (до 500 символів)');
  }
  if (isUnsafeReason(reason)) throw new AppError(400, 'reason_unsafe', UNSAFE_TEXT_ERROR);
  await tx.auditLog.create({
    data: {
      actorType: entry.actorType ?? 'platform',
      actor: entry.actor.email,
      userId: entry.actor.id || null,
      ip: entry.ip,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      organizationId: entry.organizationId ?? null,
      impersonatedBy: entry.impersonatedBy ?? null,
      ...(entry.before ? { before: snapshot(entry.before) } : {}),
      ...(entry.after ? { after: snapshot(entry.after) } : {}),
      reason,
    },
  });
}

export type SessionAction =
  | 'login'
  | 'logout'
  | 'login_failed'
  | 'login_locked'
  | 'step_up'
  | 'step_up_failed'
  | 'logout_all';

/** Sign-in events: journalled too, but they change no data, so there is no reason to ask for. */
export async function writeSessionEvent(
  db: Prisma.TransactionClient,
  actor: PlatformActor,
  action: SessionAction,
  ip: string,
): Promise<void> {
  const signedIn =
    action !== 'login_failed' && action !== 'login_locked' && action !== 'step_up_failed';
  await db.auditLog.create({
    data: {
      actorType: 'platform',
      actor: actor.email,
      userId: signedIn ? actor.id : null,
      action,
      entity: 'platform_session',
      entityId: actor.id,
      ip,
    },
  });
}
