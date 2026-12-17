// The second address of a client (/organization/<slug>): one rule for the superadmin form and the
// create-organization command.
import { z } from 'zod';

/** Paths the cabinet itself uses, and words that would look like a platform page. */
export const RESERVED_SLUGS = [
  'admin',
  'api',
  'assets',
  'impersonate',
  'invite',
  'login',
  'organization',
  'player',
  'reset-password',
  'signup',
  'verify-email',
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const slugSchema = z
  .string()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  .refine((v) => !UUID_RE.test(v))
  .refine((v) => !RESERVED_SLUGS.includes(v));
