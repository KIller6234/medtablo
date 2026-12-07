import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeKit, type Kit } from '../screens/test-kit.js';

// The Settings row is never created (ensure is a no-op), so the update touches nothing.
vi.mock('./ensure.js', () => ({ ensureSettings: async () => undefined }));

let k: Kit;
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
beforeAll(async () => {
  k = await makeKit({ prefix: 'lrnw' });
}, 600_000);
afterAll(async () => {
  await k.db.settings.deleteMany({ where: orgs() });
  await k.close();
});

describe('PUT /api/settings/lang-rotation when the write touched no row', () => {
  it('fails, writes nothing and journals nothing', async () => {
    const r = await k.call('PUT', '/api/settings/lang-rotation', 'admin', {
      langs: ['uk'],
      seconds: 30,
    });
    // The row vanished between ensure and write: a conflict the client can repeat, never a 500.
    expect(r.statusCode).toBe(409);
    expect((r.json() as { error: { code: string } }).error.code).toBe('write_conflict');
    expect(await k.db.settings.count({ where: orgs() })).toBe(0);
    await new Promise((res) => setTimeout(res, 100));
    expect(await k.db.auditLog.count({ where: { ...orgs(), entity: 'lang-rotation' } })).toBe(0);
  });
});
