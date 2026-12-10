import { uniqueEmail, uniqueSku, uniqueTag } from '../utils/random';

/**
 * Valid request bodies with FIXED, readable values. Only the fields that must be unique
 * (email, sku) are generated, so a failing test always shows the same data.
 */
export const userBody = (over: Record<string, unknown> = {}) => ({
  name: `QA Shopper ${uniqueTag('u')}`,
  email: uniqueEmail('shopper'),
  ...over,
});

export interface ProductSpec {
  categoryId: string;
  name?: string;
  priceMinor?: number;
  currency?: string;
  /** Units in stock; leave out (undefined) for an untracked product (stock null). */
  stock?: number | null;
  sku?: string;
  description?: string;
}
export const productBody = (p: ProductSpec) => {
  const body: Record<string, unknown> = {
    category_id: p.categoryId,
    sku: p.sku ?? uniqueSku(),
    name: p.name ?? 'QA Test Product',
    description: p.description ?? 'Created by the GoRest API automation suite',
    price_minor: p.priceMinor ?? 10000,
    currency: p.currency ?? 'INR',
  };
  if (p.stock !== undefined) body.stock = p.stock;
  return body;
};
