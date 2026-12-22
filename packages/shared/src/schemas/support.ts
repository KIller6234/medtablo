// Support requests of a clinic (КК-7) and their handling in the superadmin (СА-8), ADR 0047.
// One contract for the server (cabinet routes, platform routes) and both interfaces.
import { z } from 'zod';
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

export const SUPPORT_STATUSES = ['new', 'in_progress', 'waiting_client', 'resolved'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export const SUPPORT_CATEGORIES = ['screens', 'schedule', 'access', 'account', 'other'] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** What the team may choose when it answers or changes the status: a request is never "new" again by hand. */
export const SUPPORT_TEAM_STATUSES = ['in_progress', 'waiting_client', 'resolved'] as const;

export const SUPPORT_LIMITS = {
  subject: { min: 3, max: 150 },
  body: { max: 5000 },
  note: { max: 2000 },
  search: { max: 100 },
  attachment: {
    /** Per message. */
    perMessage: 3,
    maxBytes: 2 * 1024 * 1024,
    /** All files of one clinic together; the server refuses the next one beyond it. */
    orgBytes: 50 * 1024 * 1024,
    nameMax: 100,
  },
  /** Anti-spam (per clinic and per user, in the last hour; the server counts rows, so a restart changes nothing). */
  perHour: { ticketsOrg: 10, ticketsUser: 5, messagesOrg: 40, messagesUser: 20 },
  /** Requests of one clinic that are not resolved yet. */
  openPerOrg: 30,
  /** All requests of one clinic, resolved ones too (the table must not grow without end). */
  totalPerOrg: 500,
  /** How many requests the cabinet list shows (the newest); a longer list is cut and the cabinet says so. */
  listMax: 200,
  messagesPerTicket: 200,
} as const;

/** What is accepted, decided by the first bytes of the file (never by the name or the declared type). */
export const SUPPORT_ATTACHMENT_TYPES = [
  { mime: 'image/png', ext: 'png' },
  { mime: 'image/jpeg', ext: 'jpg' },
  { mime: 'image/webp', ext: 'webp' },
  { mime: 'application/pdf', ext: 'pdf' },
] as const;
export type SupportAttachmentMime = (typeof SUPPORT_ATTACHMENT_TYPES)[number]['mime'];

/** Upper bound of the base64 text of one file, so a body is cut before it is decoded. */
export const SUPPORT_ATTACHMENT_BASE64_MAX = Math.ceil(SUPPORT_LIMITS.attachment.maxBytes / 3) * 4;

const NEWLINES = /[\r\n\t]/g;
const oneLine = (max: number, min = 1) =>
  z
    .string()
    .transform((v) => v.normalize('NFC'))
    .pipe(z.string().trim().min(min).max(max))
    .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR);
/** A text of a textarea: line breaks and tabs are fine, other control and bidi characters are not. */
const multiline = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC').replace(/\r\n?/g, '\n'))
    .pipe(z.string().trim().min(1).max(max))
    .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(NEWLINES, '')), UNSAFE_TEXT_ERROR);

export const supportAttachmentInputSchema = z.strictObject({
  name: oneLine(SUPPORT_LIMITS.attachment.nameMax),
  data: z.base64().min(1).max(SUPPORT_ATTACHMENT_BASE64_MAX),
});
export type SupportAttachmentInput = z.infer<typeof supportAttachmentInputSchema>;

const attachments = z
  .array(supportAttachmentInputSchema)
  .max(SUPPORT_LIMITS.attachment.perMessage)
  .default([]);

export const supportTicketCreateSchema = z.strictObject({
  subject: oneLine(SUPPORT_LIMITS.subject.max, SUPPORT_LIMITS.subject.min),
  category: z.enum(SUPPORT_CATEGORIES).default('other'),
  body: multiline(SUPPORT_LIMITS.body.max),
  attachments,
});
export type SupportTicketCreate = z.infer<typeof supportTicketCreateSchema>;

export const supportMessageCreateSchema = z.strictObject({
  body: multiline(SUPPORT_LIMITS.body.max),
  attachments,
});
export type SupportMessageCreate = z.infer<typeof supportMessageCreateSchema>;

export const supportTeamReplySchema = z.strictObject({
  body: multiline(SUPPORT_LIMITS.body.max),
  attachments,
  status: z.enum(SUPPORT_TEAM_STATUSES).default('waiting_client'),
});
export type SupportTeamReply = z.infer<typeof supportTeamReplySchema>;

export const supportStatusChangeSchema = z.strictObject({ status: z.enum(SUPPORT_TEAM_STATUSES) });
export const supportNoteInputSchema = z.strictObject({ body: multiline(SUPPORT_LIMITS.note.max) });

export const supportSearchSchema = z
  .string()
  .trim()
  .max(SUPPORT_LIMITS.search.max)
  .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR)
  .transform((v) => v.normalize('NFC'));

const attachmentInfo = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  bytes: z.number(),
});
export type SupportAttachmentInfo = z.infer<typeof attachmentInfo>;

const ticketBase = {
  id: z.string(),
  subject: z.string(),
  category: z.enum(SUPPORT_CATEGORIES),
  status: z.enum(SUPPORT_STATUSES),
  createdAt: z.string(),
  lastMessageAt: z.string(),
  lastMessageBy: z.enum(['client', 'team']),
  createdByName: z.string(),
};
const messageBase = {
  id: z.string(),
  author: z.enum(['client', 'team']),
  /** Cabinet: the name of a person of the clinic, null for the team. Platform: the name of the team member too. */
  authorName: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  attachments: z.array(attachmentInfo),
};

/** The cabinet side: only the own clinic; staff are never named. */
export const supportTicketViewSchema = z.object(ticketBase);
export type SupportTicketView = z.infer<typeof supportTicketViewSchema>;
export const supportTicketListSchema = z.object({
  items: z.array(supportTicketViewSchema),
  /** Which role may write. Reading needs the same role, so this is for the page to hide the form. */
  canWrite: z.boolean(),
});
export type SupportTicketList = z.infer<typeof supportTicketListSchema>;
export const supportTicketDetailSchema = z.object({
  ticket: supportTicketViewSchema,
  messages: z.array(z.object(messageBase)),
  canWrite: z.boolean(),
});
export type SupportTicketDetail = z.infer<typeof supportTicketDetailSchema>;

/** The platform side. */
export const platformTicketViewSchema = z.object({
  ...ticketBase,
  client: z.object({ id: z.string(), name: z.string() }),
  messageCount: z.number(),
});
export type PlatformTicketView = z.infer<typeof platformTicketViewSchema>;
export const platformTicketListSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  /** Requests with the status "new" over all clients, whatever the filter is. */
  newCount: z.number(),
  items: z.array(platformTicketViewSchema),
});
export type PlatformTicketList = z.infer<typeof platformTicketListSchema>;
export const platformTicketDetailSchema = z.object({
  ticket: platformTicketViewSchema,
  messages: z.array(z.object(messageBase)),
  notes: z.array(
    z.object({ id: z.string(), authorName: z.string(), body: z.string(), createdAt: z.string() }),
  ),
});
export type PlatformTicketDetail = z.infer<typeof platformTicketDetailSchema>;
