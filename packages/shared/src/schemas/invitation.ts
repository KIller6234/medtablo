// Invitations, "forgot password" and the e-mail of a user (ADR 0022).
import { z } from 'zod';
import { assignableRoleSchema, roleSchema } from './auth.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';
import { branchIdsSchema, loginNameSchema, newPasswordSchema } from './user.js';

/** Stored lower case. */
export const emailSchema = z.string().trim().toLowerCase().max(254).pipe(z.email());

export const INVITATION_TTL_DAYS = 7;
/** What the token in a link looks like (32 random bytes, base64url); anything else is not looked up. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const tokenSchema = z.string().regex(TOKEN_RE);

export const invitationCreateSchema = z
  .object({
    email: emailSchema,
    role: assignableRoleSchema,
    branchIds: branchIdsSchema.optional(),
  })
  .strict();
export type InvitationCreate = z.input<typeof invitationCreateSchema>;

export const invitationStatusSchema = z.enum(['active', 'used', 'revoked', 'expired']);
export type InvitationStatus = z.infer<typeof invitationStatusSchema>;

export const invitationViewSchema = z.object({
  id: z.string(),
  email: z.string(),
  role: roleSchema,
  branchIds: z.array(z.string()).optional(),
  status: invitationStatusSchema,
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type InvitationView = z.infer<typeof invitationViewSchema>;
export const invitationListSchema = z.object({ items: z.array(invitationViewSchema) });

/** `delivery`: the mail went out / the transport refused it (the link is then still valid). */
export const invitationIssuedSchema = z.object({
  invitation: invitationViewSchema,
  delivery: z.enum(['sent', 'failed']),
  /** Only on a development machine without SMTP: the link the mail would have carried. */
  devLink: z.string().optional(),
});
export type InvitationIssued = z.infer<typeof invitationIssuedSchema>;

export const invitationAcceptSchema = z
  .object({
    token: z.string().min(1).max(200),
    login: loginNameSchema,
    name: nfc(
      z
        .string()
        .trim()
        .max(100)
        .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
    ).default(''),
    password: newPasswordSchema,
  })
  .strict()
  .refine((v) => v.password.toLowerCase() !== v.login, {
    path: ['password'],
    message: 'Password must differ from the login',
  });
export type InvitationAccept = z.input<typeof invitationAcceptSchema>;

/** The login or the e-mail of the account. */
export const passwordResetRequestSchema = z
  .object({ identifier: z.string().trim().toLowerCase().min(1).max(254) })
  .strict();
export const passwordResetConfirmSchema = z
  .object({ token: z.string().min(1).max(200), password: newPasswordSchema })
  .strict();
export type PasswordResetConfirm = z.input<typeof passwordResetConfirmSchema>;

/** `currentPassword` is required when the account changes its own address. */
export const userEmailUpdateSchema = z
  .object({ email: emailSchema.nullable(), currentPassword: z.string().min(1).max(200).optional() })
  .strict();
