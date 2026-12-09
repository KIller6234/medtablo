// GET /api/platform/clients/:id/access-schedule: the next automatic step and the last one made by
// the system, for the card of the client (ДП-3, СА-2).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { endOfKyivDay, kyivDay, startOfKyivDay } from '../clients/dates.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode } from '../test-kit.js';
import { runAccessStatusJob } from '../../jobs/access-status.js';

let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit('pstatus');
}, 600_000);
afterAll(async () => {
  await kit.close();
});

const DAY = 86_400_000;
async function client(status: 'active' | 'past_due', endsInDays: number) {
  const id = await kit.client();
  const row = await kit.k.db.entitlement.create({
    data: {
      organizationId: id,
      productCode: 'medical',
      limits: { screens: 1, branches: 1, users: 1 },
      startsAt: startOfKyivDay(kyivDay(Date.now() - 60 * DAY)),
      endsAt: endOfKyivDay(kyivDay(Date.now() + endsInDays * DAY)),
      status,
      createdBy: 'system',
    },
  });
  return { id, eid: row.id, endsAt: row.endsAt! };
}
const get = (id: string, who: 'owner' | 'manager' | null = 'owner') =>
  kit.as(who)('GET', `/clients/${id}/access-schedule`);

describe('access-schedule', () => {
  it('shows the next automatic step and no automatic change yet', async () => {
    const c = await client('active', 5);
    const res = await get(c.id);
    expect(res.statusCode).toBe(200);
    const [item] = res.json().items;
    expect(item).toMatchObject({ id: c.eid, last: null });
    expect(item.next.to).toBe('past_due');
    expect(Date.parse(item.next.at)).toBe(c.endsAt.getTime() + 1);
  });

  it('shows that the system changed the status, and when it will suspend', async () => {
    const c = await client('active', -2);
    await runAccessStatusJob({ db: kit.k.db, organizationIds: [c.id] });
    const [item] = (await get(c.id)).json().items;
    expect(item.last).toMatchObject({ from: 'active', to: 'past_due' });
    expect(Date.parse(item.last.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(item.next.to).toBe('suspended');
  });

  it('is open to the manager, closed to anonymous, 404 for an unknown client', async () => {
    const c = await client('past_due', -1);
    expect((await get(c.id, 'manager')).statusCode).toBe(200);
    expect((await get(c.id, null)).statusCode).toBe(401);
    const missing = await get('does-not-exist');
    expect([missing.statusCode, errCode(missing)]).toEqual([404, 'not_found']);
  });

  it('does not show the access of another client', async () => {
    const a = await client('active', 5);
    const b = await client('active', 5);
    const items = (await get(a.id)).json().items as { id: string }[];
    expect(items.map((i) => i.id)).toEqual([a.eid]);
    expect(items.map((i) => i.id)).not.toContain(b.eid);
  });
});
