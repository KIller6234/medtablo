import { DEFAULT_LANG_ROTATION } from '@medtablo/shared';
import type { forOrganization } from '../tenant.js';

type Tx = Pick<ReturnType<typeof forOrganization>, 'settings'>;

/**
 * Makes sure the organization has its one `Settings` row. Every section (language rotation,
 * alerts 5.x, queue 6.x) calls this before its first write and then UPDATES ONLY ITS OWN COLUMN.
 * `createMany` + `skipDuplicates` is INSERT ... ON CONFLICT DO NOTHING: two first writes at once
 * both pass and exactly one row exists (a plain create would abort the transaction on P2002).
 * A section whose default is not empty sets it in the `data` below.
 */
export async function ensureSettings(tx: Tx): Promise<void> {
  await tx.settings.createMany({
    // organizationId is added by the tenant extension (the type still asks for it).
    data: [
      {
        organizationId: '',
        langRotation: {
          langs: [...DEFAULT_LANG_ROTATION.langs],
          seconds: DEFAULT_LANG_ROTATION.seconds,
        },
        alerts: {},
        queue: {},
      },
    ],
    skipDuplicates: true,
  });
}
