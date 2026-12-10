/**
 * Behaviour of the LIVE API that the official OpenAPI text does not say (or says differently).
 * Verified with gorest-probe.mjs / gorest-probe2.mjs on 2026-12-10. Tests that rely on one of these
 * add an "observed" annotation, so the report shows which ones still hold.
 */
export const OBSERVED = {
  WEAK_ETAG_ON_200:
    'GR-OBS-01 Every compressed 200 answer (GET, PATCH) carries the ETag in weak form W/"N" (added by the CDN); POST 201, 204 and 304 carry the strong "N". ' +
    'If-Match needs the strong form: drop the W/ prefix. Sending W/"N" answers 412.',
  REFUND_KEEPS_STOCK: 'GR-OBS-02 A refund does not put stock back; only a cancel does.',
  NO_STOCK_CHECK_IN_CART: 'GR-OBS-03 A cart line may ask for more units than the stock; stock is checked only when the order is placed.',
  CASCADE_PRODUCT:
    'GR-OBS-04 Deleting a product removes its lines from every cart; order lines keep sku/name/prices and get product_id null.',
  CASCADE_USER:
    'GR-OBS-05 Deleting a user deletes their posts (and those posts\' comments) and all their carts; their tasks, comments and orders stay with user_id null (orders also cart_id null).',
} as const;
