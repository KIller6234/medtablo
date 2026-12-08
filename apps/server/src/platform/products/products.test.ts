// ДП-1, ADR 0017: the owner and the manager read the catalogue, only the owner changes it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';
import { errCode } from '../test-kit.js';

/** Not used by any other test; restored at the end. */
const CODE = 'transport';
let c: ClientsKit;
let original: { name: string; description: string; status: 'draft' | 'on_sale' | 'retired' };

beforeAll(async () => {
  c = await makeClientsKit('pproducts');
  original = await c.k.db.product.findUniqueOrThrow({
    where: { code: CODE },
    select: { name: true, description: true, status: true },
  });
}, 600_000);
afterAll(async () => {
  await c.k.db.product.update({ where: { code: CODE }, data: original });
  await c.close();
});

const edit = (body: object, who: 'owner' | 'manager' | null = 'owner', code = CODE) =>
  c.as(who)('PATCH', `/products/${code}`, body);
const row = () => c.k.db.product.findUniqueOrThrow({ where: { code: CODE } });
const journal = () =>
  c.k.db.auditLog.findMany({
    where: { action: 'product.update', entityId: CODE, actor: c.k.email('owner') },
    orderBy: { createdAt: 'asc' },
  });
const valid = { name: 'Транспорт+', description: 'Рядок 1\nРядок 2', status: 'retired' };

describe('catalogue', () => {
  it('lists the five products; only the owner is told it may edit', async () => {
    const res = await c.as('owner')('GET', '/products');
    expect(res.statusCode).toBe(200);
    const body = res.json() as { canEdit: boolean; items: Record<string, unknown>[] };
    expect(body.canEdit).toBe(true);
    expect(body.items.map((p) => p.code).sort()).toEqual([
      'culture',
      'education',
      'medical',
      'sport',
      'transport',
    ]);
    expect(Object.keys(body.items[0]!).sort()).toEqual(['code', 'description', 'name', 'status']);
    const manager = await c.as('manager')('GET', '/products');
    expect((manager.json() as { canEdit: boolean }).canEdit).toBe(false);
  });

  it('401 anonymous, 403 for the manager, nothing changes', async () => {
    expect((await edit({ ...valid, reason: 'r' }, null)).statusCode).toBe(401);
    expect((await edit({ ...valid, reason: 'r' }, 'manager')).statusCode).toBe(403);
    expect(await row()).toMatchObject(original);
  });

  it.each([
    ['no reason', valid],
    ['a blank reason', { ...valid, reason: '  ' }],
    ['a code', { ...valid, reason: 'r', code: 'x' }],
    ['a field schema', { ...valid, reason: 'r', fieldSchema: {} }],
    ['templates', { ...valid, reason: 'r', templates: [] }],
    ['an unknown status', { ...valid, reason: 'r', status: 'gone' }],
    ['an empty name', { ...valid, reason: 'r', name: ' ' }],
    ['a long name', { ...valid, reason: 'r', name: 'x'.repeat(121) }],
    ['a long description', { ...valid, reason: 'r', description: 'x'.repeat(2001) }],
    ['control characters', { ...valid, reason: 'r', name: 'a\u0000b' }],
  ])('400 for %s', async (_name, body) => {
    expect((await edit(body)).statusCode).toBe(400);
    expect(await row()).toMatchObject(original);
    expect(await journal()).toEqual([]);
  });

  it('404 for an unknown product', async () => {
    const res = await edit({ ...valid, reason: 'r' }, 'owner', 'nothing');
    expect(res.statusCode).toBe(404);
    expect(errCode(res)).toBe('not_found');
  });

  it('changes the three values and journals only what changed, with the reason', async () => {
    expect((await edit({ ...valid, reason: ' нова назва ' })).statusCode).toBe(200);
    expect(await row()).toMatchObject(valid);
    expect((await edit({ ...valid, status: 'draft', reason: 'повернули' })).statusCode).toBe(200);
    // The same values again change nothing and write nothing.
    expect((await edit({ ...valid, status: 'draft', reason: 'ще раз' })).statusCode).toBe(200);
    const rows = await journal();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      actorType: 'platform',
      organizationId: null,
      entity: 'product',
      reason: 'нова назва',
      before: original,
      after: valid,
    });
    expect(rows[1]).toMatchObject({ before: { status: 'retired' }, after: { status: 'draft' } });
    expect(rows[1]!.before).toEqual({ status: 'retired' });
  });
});

describe('unsafe input', () => {
  it('400 for a code with a NUL byte or a control character', async () => {
    const NUL = encodeURIComponent(String.fromCharCode(0));
    for (const code of [`a${NUL}`, `a${encodeURIComponent(String.fromCharCode(0x202e))}`, 'a b']) {
      expect((await edit({ ...valid, reason: 'check' }, 'owner', code)).statusCode, code).toBe(400);
    }
  });
});
