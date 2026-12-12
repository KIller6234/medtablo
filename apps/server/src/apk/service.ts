// Release logic of the Android OTA (СА-6, ADR 0025): publish, list, revoke, change rollout and the
// choice of the release a screen is offered.
import { createHash, randomBytes } from 'node:crypto';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';
import { AppError } from '../http-errors.js';
import { writePlatformAudit } from '../platform/audit.js';
import type { PlatformActor } from '../platform/roles.js';
import { inspectApk } from './zip-inspect.js';
import type { ApkFileStore, ReceivedFile } from './store.js';

/** The only application this platform updates (applicationId in apps/android/app/build.gradle.kts). */
export const ANDROID_PACKAGE = 'ua.medtablo.player';

export interface ReleaseMeta {
  versionName: string;
  versionCode: number;
  mandatory: boolean;
  rolloutPercent: number;
  notes: string;
  reason: string;
}

export interface Change {
  actor: PlatformActor;
  ip: string;
}

export interface ReleaseView {
  id: string;
  versionName: string;
  versionCode: number;
  sha256: string;
  sizeBytes: number;
  mandatory: boolean;
  rolloutPercent: number;
  notes: string;
  publishedAt: string;
  revokedAt: string | null;
}

type Row = Prisma.ApkReleaseGetPayload<object>;

export const toView = (r: Row): ReleaseView => ({
  id: r.id,
  versionName: r.versionName,
  versionCode: r.versionCode,
  sha256: r.sha256,
  sizeBytes: r.sizeBytes,
  mandatory: r.mandatory,
  rolloutPercent: r.rolloutPercent,
  notes: r.notes,
  publishedAt: r.publishedAt.toISOString(),
  revokedAt: r.revokedAt?.toISOString() ?? null,
});

/** Only the facts that matter for the journal; never the file. */
const auditShape = (r: Row) => ({
  versionName: r.versionName,
  versionCode: r.versionCode,
  sha256: r.sha256,
  sizeBytes: r.sizeBytes,
  mandatory: r.mandatory,
  rolloutPercent: r.rolloutPercent,
  revoked: r.revokedAt !== null,
});

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const versionExists = () =>
  new AppError(409, 'apk_version_exists', 'Версія з таким versionCode уже опублікована');

export async function publishRelease(
  db: PrismaClient,
  store: ApkFileStore,
  change: Change,
  meta: ReleaseMeta,
  file: ReceivedFile,
  now: Date,
): Promise<ReleaseView> {
  let committed = false;
  const fileKey = `${randomBytes(16).toString('hex')}.apk`;
  try {
    if (file.sizeBytes === 0) throw new AppError(400, 'apk_invalid', 'Файл порожній');
    const checked = await inspectApk(file.path);
    if (!checked.ok) {
      throw new AppError(400, 'apk_invalid', 'Файл не схожий на APK (немає AndroidManifest.xml)', {
        reason: checked.reason,
      });
    }
    if (checked.packageName !== ANDROID_PACKAGE) {
      throw new AppError(400, 'apk_invalid', 'Це не застосунок МедТабло (інший package)', {
        reason: 'wrong_package',
      });
    }
    if (checked.versionCode !== meta.versionCode) {
      throw new AppError(
        400,
        'apk_invalid',
        `versionCode у файлі (${checked.versionCode}) не збігається з указаним (${meta.versionCode})`,
        { reason: 'version_mismatch' },
      );
    }
    if (await db.apkRelease.findUnique({ where: { versionCode: meta.versionCode } })) {
      throw versionExists();
    }
    await store.commit(file, fileKey);
    committed = true;
    const created = await db.$transaction(async (tx) => {
      const row = await tx.apkRelease.create({
        data: {
          versionName: meta.versionName,
          versionCode: meta.versionCode,
          sha256: file.sha256,
          sizeBytes: file.sizeBytes,
          fileKey,
          mandatory: meta.mandatory,
          rolloutPercent: meta.rolloutPercent,
          notes: meta.notes,
          publishedAt: now,
          createdById: change.actor.id || null,
        },
      });
      await writePlatformAudit(tx, {
        actor: change.actor,
        ip: change.ip,
        action: 'apk.upload',
        entity: 'apk_release',
        entityId: row.id,
        after: auditShape(row),
        reason: meta.reason,
      });
      return row;
    });
    return toView(created);
  } catch (err) {
    if (committed) await store.remove(fileKey);
    else await store.discard(file);
    if (isUniqueViolation(err)) throw versionExists();
    throw err;
  }
}

export async function listReleases(db: PrismaClient): Promise<ReleaseView[]> {
  const rows = await db.apkRelease.findMany({ orderBy: { versionCode: 'desc' }, take: 200 });
  return rows.map(toView);
}

const notFound = () => new AppError(404, 'not_found', 'Версію не знайдено');

export async function revokeRelease(
  db: PrismaClient,
  change: Change,
  id: string,
  reason: string,
  now: Date,
): Promise<ReleaseView> {
  return db.$transaction(async (tx) => {
    const before = await tx.apkRelease.findUnique({ where: { id } });
    if (!before) throw notFound();
    if (before.revokedAt) return toView(before);
    const row = await tx.apkRelease.update({
      where: { id },
      data: { revokedAt: now, revokedById: change.actor.id || null },
    });
    await writePlatformAudit(tx, {
      actor: change.actor,
      ip: change.ip,
      action: 'apk.revoke',
      entity: 'apk_release',
      entityId: id,
      before: auditShape(before),
      after: auditShape(row),
      reason,
    });
    return toView(row);
  });
}

export async function updateRelease(
  db: PrismaClient,
  change: Change,
  id: string,
  patch: { mandatory?: boolean; rolloutPercent?: number; reason: string },
): Promise<ReleaseView> {
  return db.$transaction(async (tx) => {
    const before = await tx.apkRelease.findUnique({ where: { id } });
    if (!before) throw notFound();
    if (before.revokedAt) {
      throw new AppError(409, 'apk_revoked', 'Відкликану версію не можна змінити');
    }
    const row = await tx.apkRelease.update({
      where: { id },
      data: {
        ...(patch.mandatory === undefined ? {} : { mandatory: patch.mandatory }),
        ...(patch.rolloutPercent === undefined ? {} : { rolloutPercent: patch.rolloutPercent }),
      },
    });
    await writePlatformAudit(tx, {
      actor: change.actor,
      ip: change.ip,
      action: 'apk.update',
      entity: 'apk_release',
      entityId: id,
      before: auditShape(before),
      after: auditShape(row),
      reason: patch.reason,
    });
    return toView(row);
  });
}

/** Stable 0-99 bucket of a screen for one release: the same screens stay in as the percent grows. */
export function rolloutBucket(screenId: string, versionCode: number): number {
  const h = createHash('sha256').update(`${screenId}:${versionCode}`).digest();
  return h.readUInt32BE(0) % 100;
}

export const inRollout = (screenId: string, r: { versionCode: number; rolloutPercent: number }) =>
  rolloutBucket(screenId, r.versionCode) < r.rolloutPercent;

/** The newest non-revoked release above `current` that this screen is part of, or null. */
export async function findUpdateFor(
  db: PrismaClient,
  screenId: string,
  current: number,
  /** Extra check per candidate, e.g. "the file is really on disk". */
  usable: (r: Row) => Promise<boolean> = async () => true,
): Promise<Row | null> {
  const rows = await db.apkRelease.findMany({
    where: { revokedAt: null, versionCode: { gt: current }, rolloutPercent: { gt: 0 } },
    orderBy: { versionCode: 'desc' },
    take: 20,
  });
  for (const r of rows) {
    if (inRollout(screenId, r) && (await usable(r))) return r;
  }
  return null;
}
