import { z } from 'zod';
import { request } from '../../api/client.js';

/** What the signed-in user may pick: products with an open access and branches of the own clinic. */
export const switcherSchema = z.object({
  products: z.array(z.object({ code: z.string(), name: z.string() })),
  branches: z.array(z.object({ id: z.string(), name: z.string(), address: z.string() })),
  selected: z.object({ productCode: z.string().nullable(), branchId: z.string().nullable() }),
  truncated: z.boolean(),
});
export type SwitcherInfo = z.infer<typeof switcherSchema>;
export type Selection = SwitcherInfo['selected'];

/** The saved choice goes as a hint only: the server checks it and answers with the valid one. */
export function getSwitcher(
  hint: { productCode?: string | null; branchId?: string | null },
  signal?: AbortSignal,
): Promise<SwitcherInfo> {
  const q = new URLSearchParams();
  if (hint.productCode) q.set('product', hint.productCode);
  if (hint.branchId) q.set('branch', hint.branchId);
  const qs = q.toString();
  return request('GET', `/api/switcher${qs ? `?${qs}` : ''}`, {
    schema: switcherSchema,
    ...(signal ? { signal } : {}),
  });
}
