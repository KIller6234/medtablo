// The "awaiting setup" state of a platform user (ADR 0023) without a schema change: the row is
// disabled and carries marker values instead of a password hash and a TOTP secret. A marker is not
// a valid argon2 hash and does not open in the vault, so nothing can sign in with it; the setup
// link replaces both markers and enables the row in one conditional update.
import { createHash, randomBytes } from 'node:crypto';

export const SETUP_PENDING_MARKER = '!setup-pending';
/** Must match the CHECK of PlatformSetupToken (expiresAt <= createdAt + 30 minutes). */
export const SETUP_TOKEN_TTL_MS = 30 * 60 * 1000;
/** Wrong confirmation codes allowed per link; the link is burnt after that. */
export const SETUP_MAX_CODE_ATTEMPTS = 5;
export const SETUP_ACTOR = { id: '', email: 'server-cli' } as const;

/** 32 random bytes, base64url (43 characters). */
export const newSetupToken = (): string => randomBytes(32).toString('base64url');
export const hashSetupToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');
export const isSetupTokenShape = (token: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(token);
