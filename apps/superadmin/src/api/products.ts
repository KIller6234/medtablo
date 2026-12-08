// The product catalogue API (server: apps/server/src/platform/products).
import { z } from 'zod';
import { request } from './client.js';

const statusSchema = z.enum(['draft', 'on_sale', 'retired']);
export const PRODUCT_STATUSES = statusSchema.options;
export type ProductStatus = z.infer<typeof statusSchema>;

const listSchema = z.object({
  canEdit: z.boolean(),
  items: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      description: z.string(),
      status: statusSchema,
    }),
  ),
});
export type Product = z.infer<typeof listSchema>['items'][number];

export const listProducts = (signal: AbortSignal) =>
  request('GET', '/api/platform/products', { schema: listSchema, signal });

export const updateProduct = (code: string, body: Omit<Product, 'code'> & { reason: string }) =>
  request('PATCH', `/api/platform/products/${encodeURIComponent(code)}`, { body });
