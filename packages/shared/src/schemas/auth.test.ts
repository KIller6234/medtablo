import { describe, expect, it } from 'vitest';
import {
  apiErrorSchema,
  loginRequestSchema,
  meResponseSchema,
  publicUserSchema,
  roleSchema,
} from './auth.js';

const user = { id: 'u1', login: 'admin', name: 'Адмін', role: 'admin' };

describe('auth schemas', () => {
  it('accepts the three roles only', () => {
    for (const r of ['admin', 'editor', 'viewer']) expect(roleSchema.parse(r)).toBe(r);
    expect(roleSchema.safeParse('root').success).toBe(false);
  });

  it('parses the public user and the me response', () => {
    expect(publicUserSchema.parse(user)).toEqual(user);
    expect(meResponseSchema.parse({ user })).toEqual({ user });
    expect(meResponseSchema.safeParse({ user: { ...user, role: 'x' } }).success).toBe(false);
  });

  it('does not let extra fields such as a password hash through', () => {
    const parsed = publicUserSchema.parse({ ...user, passwordHash: 'secret' });
    expect('passwordHash' in parsed).toBe(false);
  });

  it('validates the login request', () => {
    expect(loginRequestSchema.safeParse({ login: 'a', password: 'b' }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ login: '', password: 'b' }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ login: 'a', password: '' }).success).toBe(false);
  });

  it('parses the uniform error body', () => {
    const body = { error: { code: 'account_locked', message: 'Заблоковано', details: { a: 1 } } };
    expect(apiErrorSchema.parse(body)).toEqual(body);
    expect(apiErrorSchema.safeParse({ error: { code: 'x' } }).success).toBe(false);
    expect(apiErrorSchema.safeParse({ message: 'x' }).success).toBe(false);
  });
});
