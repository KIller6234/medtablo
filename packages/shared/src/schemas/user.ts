import { z } from 'zod';
import { assignableRoleSchema, roleSchema } from './auth.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

const userEmailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;
export const MAX_USERS_PER_ORG = 200;

/** A NEW password (never trimmed). Signing in and "current password" stay lenient. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN)
  .max(PASSWORD_MAX)
  .refine((v) => v.trim().length > 0);

/** Stored lower case; globally unique. Latin letters, digits and . _ - + @ (an e-mail fits). */
export const loginNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9._+@-]+$/);

/** КК-6: branches an editor or viewer is limited to; empty = every branch. */
export const branchIdsSchema = z
  .array(z.string().min(1).max(64))
  .max(200)
  .transform((ids) => [...new Set(ids)]);
export const userBranchesUpdateSchema = z.object({ branchIds: branchIdsSchema }).strict();
export const branchListSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type BranchOption = z.infer<typeof branchListSchema>['items'][number];

export const userCreateSchema = z
  .object({
    login: loginNameSchema,
    name: nfc(
      z
        .string()
        .trim()
        .max(100)
        .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
    ).default(''),
    role: assignableRoleSchema,
    /** Optional: where "forgot password" writes to. */
    email: userEmailSchema.optional(),
    password: newPasswordSchema,
    branchIds: branchIdsSchema.optional(),
  })
  .strict()
  .refine((v) => v.password.toLowerCase() !== v.login, {
    path: ['password'],
    message: 'Password must differ from the login',
  });
export type UserCreate = z.input<typeof userCreateSchema>;

export const userRoleUpdateSchema = z.object({ role: assignableRoleSchema }).strict();
export const userPasswordResetSchema = z.object({ password: newPasswordSchema }).strict();
export const ownPasswordChangeSchema = z
  .object({ currentPassword: z.string().min(1).max(256), newPassword: newPasswordSchema })
  .strict();
export type OwnPasswordChange = z.infer<typeof ownPasswordChangeSchema>;

export const userViewSchema = z.object({
  id: z.string(),
  login: z.string(),
  name: z.string(),
  role: roleSchema,
  /** КК-6; the server always sends it. */
  branchIds: z.array(z.string()).optional(),
  /** Null when the account has no e-mail. */
  email: z.string().nullish(),
  createdAt: z.string(),
  /** Temporarily locked after failed sign-ins. */
  locked: z.boolean(),
  /** False until the address is confirmed by its mailed link (ADR 0028); the server always sends it. */
  emailVerified: z.boolean().optional(),
});
export type UserView = z.infer<typeof userViewSchema>;
export const userListSchema = z.object({ items: z.array(userViewSchema) });

export const auditItemSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  actor: z.string(),
  action: z.string(),
  entity: z.string().nullable(),
  entityId: z.string().nullable(),
  ip: z.string().nullable(),
  details: z.unknown(),
});
export type AuditItem = z.infer<typeof auditItemSchema>;
export const auditPageSchema = z.object({
  items: z.array(auditItemSchema),
  nextCursor: z.string().nullable(),
});
export type AuditPage = z.infer<typeof auditPageSchema>;
