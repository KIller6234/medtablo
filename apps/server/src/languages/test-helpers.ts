// Shared helpers of the languages tests (not a test file).
import type { Kit } from '../screens/test-kit.js';

export const orgs = (k: Kit) => ({ organizationId: { in: [k.ids.org, k.ids.other] } });

/** Clean slate between tests: entities, languages, settings, translations of the organizations. */
export async function wipe(k: Kit): Promise<void> {
  await k.db.doctor.deleteMany({ where: orgs(k) });
  await k.db.settings.deleteMany({ where: orgs(k) });
  await k.db.language.deleteMany({ where: orgs(k) });
  await k.db.organization.updateMany({
    where: { id: { in: [k.ids.org, k.ids.other] } },
    data: { translations: {} },
  });
}

export const lang = (k: Kit, code: string, extra: Record<string, unknown> = {}, org = k.ids.org) =>
  k.db.language.create({
    data: {
      organizationId: org,
      code,
      name: `N-${code}`,
      builtin: code === 'uk' || code === 'en',
      ...extra,
    },
  });

export const doctor = (
  k: Kit,
  floorId: string,
  extra: Record<string, unknown> = {},
  org = k.ids.org,
) =>
  k.db.doctor.create({
    data: {
      organizationId: org,
      floorId,
      spec: 'Хірург',
      name: 'Іваненко Іван',
      hours: ['', '', '', '', ''],
      ...extra,
    },
  });

export const audit = (k: Kit, entity: string) =>
  k.db.auditLog.findMany({
    where: { organizationId: k.ids.org, entity },
    orderBy: { createdAt: 'asc' },
  });
