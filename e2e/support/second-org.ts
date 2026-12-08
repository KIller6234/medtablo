// A second organization for the isolation checks (no public API creates one, so the rows are
// written straight into the stack's database BEFORE any server that caches state reads them; a
// fresh organization is not in any cache). Returns what the specs need and a cleanup.
import argon2 from 'argon2';
import { createPrisma } from '../../apps/server/src/db.js';

export const ORG2_LOGIN = 'admin-org2';
export const ORG2_PASSWORD = 'e2e-Org2-Password-12345';
export const ORG2_SHELTER = 'Укриття другого закладу, підвал Б (e2e)';

export interface SecondOrg {
  id: string;
  /** Number of the floor that exists in the second organization. */
  floorNumber: number;
  /** Removes every row of the second organization. */
  remove(): Promise<void>;
}

/**
 * `oblast`: index of the oblast the organization watches (the first organization watches 10).
 * `suffix`: a spec that leaves platform journal rows (they cannot be deleted, so neither can the
 * organization) takes its own id, login and name and never calls `remove`.
 */
export async function createSecondOrg(oblast: number, suffix = ''): Promise<SecondOrg> {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  const id = `org_e2e_second${suffix}`;
  const remove = async () => {
    await db.session.deleteMany({ where: { user: { organizationId: id } } });
    await db.auditLog.deleteMany({ where: { organizationId: id } });
    await db.screen.deleteMany({ where: { organizationId: id } });
    await db.doctor.deleteMany({ where: { organizationId: id } });
    await db.floor.deleteMany({ where: { organizationId: id } });
    await db.language.deleteMany({ where: { organizationId: id } });
    await db.settings.deleteMany({ where: { organizationId: id } });
    await db.user.deleteMany({ where: { organizationId: id } });
    await db.organization.deleteMany({ where: { id } });
  };
  try {
    await remove(); // a leftover of an aborted run
    await db.organization.create({
      data: { id, name: `Другий заклад (e2e)${suffix}`, region: oblast },
    });
    await db.floor.create({
      data: { organizationId: id, number: 1, name: '1', shelter: ORG2_SHELTER },
    });
    for (const [code, name] of [
      ['uk', 'Українська'],
      ['en', 'English'],
    ] as const)
      await db.language.create({
        data: { organizationId: id, code, name, builtin: true, enabled: true, strings: {} },
      });
    await db.settings.create({
      data: {
        organizationId: id,
        langRotation: { langs: ['uk'], seconds: 15 },
        alerts: { oblast, regionId: null, partialAsYellow: true, siren: false },
        queue: {
          enabled: false,
          url: '',
          intervalSec: 10,
          listField: '',
          ticketField: 'ticket',
          cabinetField: 'cabinet',
        },
      },
    });
    await db.user.create({
      data: {
        organizationId: id,
        login: `${ORG2_LOGIN}${suffix}`,
        name: 'Адмін 2',
        role: 'admin',
        passwordHash: await argon2.hash(ORG2_PASSWORD, { type: argon2.argon2id }),
      },
    });
  } catch (err) {
    await remove().catch(() => {});
    await db.$disconnect();
    throw err;
  }
  return {
    id,
    floorNumber: 1,
    remove: async () => {
      try {
        await remove();
      } finally {
        await db.$disconnect();
      }
    },
  };
}
