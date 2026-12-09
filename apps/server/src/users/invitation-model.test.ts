// The database rules behind invitations, reset tokens and the platform setup token (ADR 0022).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../db.js';
import { isUniqueViolation } from '../tx-errors.js';

const db = createPrisma();
const hex = (c: string) => c.repeat(64);
const future = () => new Date(Date.now() + 86_400_000);
let org = '';
let userId = '';
let platformId = '';

const invitation = (over: Record<string, unknown> = {}) =>
  db.invitation.create({
    data: {
      organizationId: org,
      email: `m${Math.random().toString(36).slice(2)}@example.org`,
      role: 'viewer',
      tokenHash: hex(Math.random().toString(16)[2] ?? 'a') + '',
      expiresAt: future(),
      invitedByUserId: 'u',
      ...over,
    } as never,
  });

beforeAll(async () => {
  org = (await db.organization.create({ data: { name: 'invitation model' } })).id;
  userId = (
    await db.user.create({ data: { organizationId: org, login: 'invmodel-u', passwordHash: 'x' } })
  ).id;
  platformId = (
    await db.platformUser.create({
      data: {
        email: 'invmodel@platform.test',
        passwordHash: 'x',
        role: 'owner',
        totpSecretEnc: 'x',
      },
    })
  ).id;
});
afterAll(async () => {
  await db.invitation.deleteMany({ where: { organizationId: org } });
  await db.passwordResetToken.deleteMany({ where: { organizationId: org } });
  await db.user.deleteMany({ where: { organizationId: org } });
  await db.platformUser.deleteMany({ where: { id: platformId } });
  await db.organization.deleteMany({ where: { id: org } });
  await db.$disconnect();
});

describe('Invitation', () => {
  it('has at most one open owner invitation and one open invitation per address', async () => {
    await invitation({ role: 'owner', email: 'a@example.org', tokenHash: hex('1') });
    await expect(
      invitation({ role: 'owner', email: 'b@example.org', tokenHash: hex('2') }),
    ).rejects.toSatisfy(isUniqueViolation);
    await expect(
      invitation({ role: 'viewer', email: 'a@example.org', tokenHash: hex('3') }),
    ).rejects.toSatisfy(isUniqueViolation);
    // A spent or revoked one frees the slot.
    await db.invitation.updateMany({
      where: { organizationId: org },
      data: { revokedAt: new Date() },
    });
    await invitation({ role: 'owner', email: 'a@example.org', tokenHash: hex('4') });
  });

  it('keeps only hashes, lower case addresses and exactly one inviter', async () => {
    await expect(invitation({ tokenHash: 'plain-token' })).rejects.toThrow();
    await expect(invitation({ email: 'Upper@Example.org', tokenHash: hex('5') })).rejects.toThrow();
    await expect(
      invitation({ tokenHash: hex('6'), invitedByUserId: 'u', invitedByPlatformUserId: 'p' }),
    ).rejects.toThrow();
    await expect(
      invitation({ tokenHash: hex('7'), invitedByUserId: null, invitedByPlatformUserId: null }),
    ).rejects.toThrow();
  });

  it('has no two rows with one token', async () => {
    await invitation({ tokenHash: hex('8') });
    await expect(invitation({ tokenHash: hex('8') })).rejects.toSatisfy(isUniqueViolation);
  });
});

describe('PasswordResetToken', () => {
  it('stores a hash only, once per token, and goes with its user', async () => {
    const data = { organizationId: org, userId, expiresAt: future() };
    await expect(
      db.passwordResetToken.create({ data: { ...data, tokenHash: 'plain' } }),
    ).rejects.toThrow();
    await db.passwordResetToken.create({ data: { ...data, tokenHash: hex('a') } });
    await expect(
      db.passwordResetToken.create({ data: { ...data, tokenHash: hex('a') } }),
    ).rejects.toSatisfy(isUniqueViolation);
    const other = await db.user.create({
      data: { organizationId: org, login: 'invmodel-gone', passwordHash: 'x' },
    });
    await db.passwordResetToken.create({
      data: { ...data, userId: other.id, tokenHash: hex('b') },
    });
    await db.user.delete({ where: { id: other.id } });
    expect(await db.passwordResetToken.count({ where: { tokenHash: hex('b') } })).toBe(0);
  });
});

describe('User.email', () => {
  it('is stored in lower case only and may be shared between accounts', async () => {
    await expect(
      db.user.update({ where: { id: userId }, data: { email: 'Mixed@Example.org' } }),
    ).rejects.toThrow();
    const second = await db.user.create({
      data: {
        organizationId: org,
        login: 'invmodel-2',
        passwordHash: 'x',
        email: 'same@example.org',
      },
    });
    await db.user.update({ where: { id: userId }, data: { email: 'same@example.org' } });
    expect(second.email).toBe('same@example.org');
  });
});

describe('PlatformSetupToken', () => {
  const base = () => {
    const createdAt = new Date();
    return {
      platformUserId: platformId,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 30 * 60_000),
    };
  };

  it('lives 30 minutes at most, is a hash, and is used once', async () => {
    await db.platformSetupToken.create({ data: { ...base(), tokenHash: hex('c') } });
    const b = base();
    await expect(
      db.platformSetupToken.create({
        data: {
          ...b,
          tokenHash: hex('d'),
          expiresAt: new Date(b.createdAt.getTime() + 31 * 60_000),
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.platformSetupToken.create({ data: { ...base(), tokenHash: 'plain' } }),
    ).rejects.toThrow();
    await expect(
      db.platformSetupToken.create({ data: { ...base(), tokenHash: hex('c') } }),
    ).rejects.toSatisfy(isUniqueViolation);
  });

  it('goes with its platform user', async () => {
    const gone = await db.platformUser.create({
      data: {
        email: 'invmodel-gone@platform.test',
        passwordHash: 'x',
        role: 'manager',
        totpSecretEnc: 'x',
      },
    });
    await db.platformSetupToken.create({
      data: { ...base(), platformUserId: gone.id, tokenHash: hex('e') },
    });
    await db.platformUser.delete({ where: { id: gone.id } });
    expect(await db.platformSetupToken.count({ where: { tokenHash: hex('e') } })).toBe(0);
  });
});
