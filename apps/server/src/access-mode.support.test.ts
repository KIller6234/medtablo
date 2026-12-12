// R1.2: the support contact of the platform in GET /api/access: only for a closed access, only the
// configured parts, and nothing when it is not configured.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashToken } from './auth/service.js';
import { invalidateEntitlements } from './platform/entitlements/index.js';
import { makeClientsKit, type ClientsKit } from './platform/clients/test-support.js';

const DAY = 86_400_000;
let configured: ClientsKit;
let bare: ClientsKit;
beforeAll(async () => {
  configured = await makeClientsKit(
    'asup',
    {},
    { PLATFORM_SUPPORT_EMAIL: 'help@example.org', PLATFORM_SUPPORT_PHONE: '+380 44 123 45 67' },
  );
  bare = await makeClientsKit('asupn');
}, 600_000);
afterAll(async () => {
  await configured.close();
  await bare.close();
});

async function access(kit: ClientsKit, status: 'active' | 'closed' | null) {
  const id = await kit.client();
  if (status) {
    await kit.k.db.entitlement.create({
      data: {
        organizationId: id,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date(Date.now() - 90 * DAY),
        endsAt: new Date(Date.now() + (status === 'closed' ? -30 : 30) * DAY),
        status,
        createdBy: 'system',
      },
    });
    invalidateEntitlements(id);
  }
  const user = await kit.k.db.user.create({
    data: {
      organizationId: id,
      login: `asup-${randomBytes(4).toString('hex')}`,
      name: 'owner',
      role: 'owner',
      passwordHash: 'x',
    },
  });
  const token = randomBytes(32).toString('base64url');
  await kit.k.db.session.create({
    data: {
      organizationId: id,
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const res = await kit.k.app.inject({
    method: 'GET',
    url: '/api/access',
    headers: { cookie: `medtablo_session=${token}` },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as { support: unknown; status: string };
}

describe('support contact in /api/access', () => {
  it('closed and configured: both parts', async () => {
    const view = await access(configured, 'closed');
    expect(view.status).toBe('closed');
    expect(view.support).toEqual({ email: 'help@example.org', phone: '+380 44 123 45 67' });
  });

  it('an open access never gets it, even when configured', async () => {
    expect((await access(configured, 'active')).support).toBeNull();
    expect((await access(configured, null)).support).toBeNull();
  });

  it('closed but not configured: null', async () => {
    expect((await access(bare, 'closed')).support).toBeNull();
  });
});
