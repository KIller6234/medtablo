import { createHash } from 'node:crypto';

/** SHA-256 hex of a session, ticket or screen token: the only form that is stored. */
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');
