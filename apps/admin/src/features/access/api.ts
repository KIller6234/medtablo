import { z } from 'zod';
import { request } from '../../api/client.js';

/** What the cabinet may know about its own access: no prices, limits or internal notes. */
export const accessSchema = z.object({
  status: z.enum(['none', 'trial', 'active', 'past_due', 'suspended', 'closed']),
  endsAt: z.string().nullable(),
  readOnly: z.boolean(),
  suspendsAt: z.string().nullable(),
  /** Names of the switched-on options (ДП-7). */
  options: z.array(z.string()),
  /** Start of an access that has not started yet after a closed one; null otherwise (R1.3). */
  startsAt: z.string().nullable().catch(null),
  /** The clinic has an open access to the product `education` (ADR 0051): its tab is shown. */
  education: z.boolean().catch(false).optional(),
  /** The same for the product `sport` (ADR 0052). */
  sport: z.boolean().catch(false).optional(),
  /** The same for the product `culture` (ADR 0053). */
  culture: z.boolean().catch(false).optional(),
  /** The same for the product `transport` (ADR 0054). */
  transport: z.boolean().catch(false).optional(),
  /** False only when the clinic has no `medical` access but another product: clinic tabs are hidden. */
  medical: z.boolean().catch(true).optional(),
  /** Support contact of the platform for the closed notice (R1.2); null = not configured. */
  support: z
    .object({ email: z.string().optional(), phone: z.string().optional() })
    .nullable()
    .catch(null),
});
export type AccessInfo = z.infer<typeof accessSchema>;

export const getAccess = (signal?: AbortSignal): Promise<AccessInfo> =>
  request('GET', '/api/access', { schema: accessSchema, ...(signal ? { signal } : {}) });
