// What a support session ("sign in as the client", ADR 0019) may and may not change.
//
// Reading is never restricted. For every UNSAFE client route (POST, PUT, PATCH, DELETE behind
// guard()) there must be exactly one entry below, as `METHOD /route/pattern`:
//  - SUPPORT_FORBIDDEN: refused with 403 `impersonation_forbidden`: everything that changes users
//    (accounts, passwords, roles, ownership), the own password, deleting the organization, payment,
//    the alarm settings and test alarms, the queue settings and its check (stored secret).
//  - SUPPORT_ALLOWED_UNSAFE: a change the staff member may make on the client's behalf.
// A route on neither list is refused too (closed by default), and the route-table test in
// impersonation.routes.test.ts fails until the new route is put on one of the lists.
import { AppError } from '../http-errors.js';

/** The text a clinic reads in its own journal instead of the name of a staff member. */
export const SUPPORT_ACTOR = 'Підтримка платформи';
export const SUPPORT_SESSION_TTL_MS = 30 * 60_000;
export const SUPPORT_TICKET_TTL_MS = 60_000;

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export const isUnsafeMethod = (method: string): boolean => UNSAFE.has(method);

export const SUPPORT_FORBIDDEN: ReadonlySet<string> = new Set([
  // Users: accounts, roles, passwords, ownership.
  'POST /api/users',
  'PATCH /api/users/:id',
  'PUT /api/users/:id/branches',
  'PUT /api/users/:id/password',
  'DELETE /api/users/:id',
  'POST /api/users/:id/transfer-ownership',
  'PUT /api/users/:id/email',
  // A mail to the address of the owner whose session this is (ADR 0028).
  'POST /api/account/email-verification/resend',
  // Invitations add accounts to a clinic (ADR 0022): the same danger as creating a user.
  'POST /api/invitations',
  'DELETE /api/invitations/:id',
  // The own password of the owner whose session this is.
  'POST /api/account/password',
  // Safety and secrets (decision in ADR 0019): a third party must not change what warns people or
  // start a fake air-raid alarm on every board, and the queue address with the stored key can be
  // pointed at a host that collects the key.
  'PUT /api/settings/alerts',
  'POST /api/settings/alerts/test',
  'PUT /api/settings/queue',
  'POST /api/settings/queue/check',
  // The moving line is free text every visitor of the clinic reads on the board: a third party must
  // not put words there on the clinic's behalf (same reason as the alarm texts above).
  'PUT /api/settings/ticker',
  // The block with a foreign page (ADR 0029): the allowlist is a security setting of the clinic, and the
  // probe makes the server open a connection to an address of the clinic's choosing.
  'PUT /api/settings/embed',
  'POST /api/settings/embed/probe',
  // The website widget (ADR 0040): publishing the doctors' names on the internet needs the consent
  // the clinic itself gives, and the list of sites is its security setting.
  'POST /api/widget-keys',
  'PATCH /api/widget-keys/:id',
  'POST /api/widget-keys/:id/regenerate',
  'DELETE /api/widget-keys/:id',
  // The API key (ADR 0043) opens the schedule to a third party: only the clinic's own administrator.
  'POST /api/api-keys',
  'POST /api/api-keys/:id/regenerate',
  'DELETE /api/api-keys/:id',
  // The texts of the mails the clinic's users receive (ADR 0044): only the clinic's own administrator.
  'PUT /api/mail-templates/:kind/:lang',
  'DELETE /api/mail-templates/:kind/:lang',
  'POST /api/mail-templates/preview',
  // A request to the platform is written by the clinic's own administrator, never by the platform
  // on the clinic's behalf (ADR 0047).
  'POST /api/support/tickets',
  'POST /api/support/tickets/:id/messages',
  // The own fields of a clinic (ADR 0049): the clinic's own administrator.
  'PUT /api/field-schemas/:productCode/custom-fields',
  // Who gets the letters about offline screens (ADR 0046): only the clinic's own administrator.
  'PUT /api/offline-notify',
  // The footer and the picture behind the schedule are read by every visitor of the clinic (ADR 0045):
  // a third party must not put words or a picture there on the clinic's behalf.
  'PUT /api/organization/board-brand',
  'PUT /api/organization/board-brand/background',
  'DELETE /api/organization/board-brand/background',
]);

export const SUPPORT_ALLOWED_UNSAFE: ReadonlySet<string> = new Set([
  'POST /api/auth/impersonation/end',
  'PUT /api/appearance',
  'PUT /api/organization',
  'PUT /api/organization/branding',
  'PUT /api/settings/organization/logo',
  'DELETE /api/settings/organization/logo',
  'PUT /api/settings/lang-rotation',
  'POST /api/languages',
  'PATCH /api/languages/:code',
  'DELETE /api/languages/:code',
  'PATCH /api/languages/:code/strings',
  'PATCH /api/languages/:code/translations',
  'POST /api/languages/import/preview',
  'POST /api/languages/import/commit',
  'POST /api/floors',
  'PATCH /api/floors/:id',
  'DELETE /api/floors/:id',
  'POST /api/doctors',
  'PATCH /api/doctors/:id',
  'DELETE /api/doctors/:id',
  'POST /api/doctors/reorder',
  'POST /api/doctors/import/preview',
  'POST /api/doctors/import',
  'POST /api/screens/pair/preview',
  'POST /api/screens/pair',
  'PATCH /api/screens/:id',
  'POST /api/screens/:id/unpair',
  'DELETE /api/screens/:id',
  // Screen groups and bulk actions: the same changes as to a single screen.
  'POST /api/screen-groups',
  'PATCH /api/screen-groups/:id',
  'DELETE /api/screen-groups/:id',
  'POST /api/screens/bulk/floor',
  'POST /api/screens/bulk/group',
  'POST /api/screens/bulk/unpair',
  // The timetable of the product `education` (ADR 0051): the same changes as to doctors and floors.
  'POST /api/education/groups',
  'PATCH /api/education/groups/:id',
  'DELETE /api/education/groups/:id',
  'PUT /api/education/bells',
  'POST /api/education/lessons',
  'PATCH /api/education/lessons/:id',
  'DELETE /api/education/lessons/:id',
  'POST /api/education/lessons/import/preview',
  'POST /api/education/lessons/import',
  'POST /api/education/substitutions',
  'DELETE /api/education/substitutions/:id',
  'POST /api/education/holidays',
  'DELETE /api/education/holidays/:id',
  'PUT /api/education/settings',
  // The same for the sport product (ADR 0052).
  'POST /api/sport/venues',
  'PATCH /api/sport/venues/:id',
  'DELETE /api/sport/venues/:id',
  'POST /api/sport/sections',
  'PATCH /api/sport/sections/:id',
  'DELETE /api/sport/sections/:id',
  'POST /api/sport/sessions',
  'PATCH /api/sport/sessions/:id',
  'DELETE /api/sport/sessions/:id',
  'POST /api/sport/sessions/import/preview',
  'POST /api/sport/sessions/import',
  'POST /api/sport/changes',
  'DELETE /api/sport/changes/:id',
  'POST /api/sport/holidays',
  'DELETE /api/sport/holidays/:id',
  'PUT /api/sport/settings',
  // The same for the culture product (ADR 0053).
  'POST /api/culture/venues',
  'PATCH /api/culture/venues/:id',
  'DELETE /api/culture/venues/:id',
  'POST /api/culture/events',
  'PATCH /api/culture/events/:id',
  'DELETE /api/culture/events/:id',
  'POST /api/culture/shows',
  'PATCH /api/culture/shows/:id',
  'DELETE /api/culture/shows/:id',
  'POST /api/culture/shows/import/preview',
  'POST /api/culture/shows/import',
  'POST /api/culture/holidays',
  'DELETE /api/culture/holidays/:id',
  'PUT /api/culture/settings',
  // The same for the transport product (ADR 0054).
  'POST /api/transport/stops',
  'PATCH /api/transport/stops/:id',
  'DELETE /api/transport/stops/:id',
  'POST /api/transport/routes',
  'PATCH /api/transport/routes/:id',
  'DELETE /api/transport/routes/:id',
  'POST /api/transport/departures',
  'PATCH /api/transport/departures/:id',
  'DELETE /api/transport/departures/:id',
  'POST /api/transport/departures/import/preview',
  'POST /api/transport/departures/import',
  'POST /api/transport/changes',
  'DELETE /api/transport/changes/:id',
  'POST /api/transport/holidays',
  'DELETE /api/transport/holidays/:id',
  'PUT /api/transport/settings',
  'POST /api/transport/cleanup',
]);

export type SupportVerdict = 'allowed' | 'forbidden';

export function supportVerdict(method: string, route: string): SupportVerdict {
  if (!isUnsafeMethod(method)) return 'allowed';
  const key = `${method} ${route}`;
  return SUPPORT_ALLOWED_UNSAFE.has(key) && !SUPPORT_FORBIDDEN.has(key) ? 'allowed' : 'forbidden';
}

export const supportForbidden = () =>
  new AppError(
    403,
    'impersonation_forbidden',
    'Ця дія недоступна в режимі підтримки: її може виконати лише власник закладу',
  );
