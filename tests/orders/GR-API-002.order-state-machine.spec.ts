import { test, expect } from '../../src/fixtures';
import { fieldError, observed, verify } from '../../src/assertions/ApiAssert';
import { DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import { OBSERVED } from '../../src/constants/observations';
import type { Order, OrderStatus, Product, User } from '../../src/api';
import type { GoRestApi } from '../../src/api';

/** PATCH an order to a status it may not take: 422, one invalid_transition error on /status. */
async function expectRefused(api: GoRestApi, orderId: string, from: OrderStatus, to: OrderStatus): Promise<void> {
  const res = await api.orders.patch(orderId, { status: to });
  const detail = DETAIL.transition(from, to);
  verify(res).isValidationError([fieldError('/status', FIELD_CODE.INVALID_TRANSITION, detail)], detail);
}

/**
 * GR-API-002 - Order state machine. Allowed: pending -> paid | cancelled, paid -> fulfilled | refunded,
 * fulfilled -> refunded. Every other move is refused with 422 invalid_transition and changes nothing.
 * A cancel puts the stock back; a refund does not.
 * Requirement: GR-REQ-ORD-02
 */
test.describe('GR-API-002 Order state machine', () => {
  test(`GR-API-002 Only the allowed status moves are accepted and only a cancel restocks ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    let buyer: User;
    let product: Product;
    let a: Order;
    let b: Order;
    let c: Order;

    await test.step('1. Create a buyer (POST /users): 201', async () => {
      buyer = await shop.createUser({ name: 'State Machine Buyer' });
    });

    await test.step('2. Create a product priced 10000 INR with stock 10 (POST /products): 201', async () => {
      product = await shop.createProduct({ name: 'State Machine Lamp', priceMinor: 10000, stock: 10 });
    });

    await test.step('3. Order A: cart with 2 units, POST /orders: 201 pending, total 20000, stock 10 -> 8', async () => {
      a = (await shop.buy(buyer.id, [{ productId: product.id, quantity: 2 }])).order;
      expect(a).toMatchObject({ status: 'pending', total_minor: 20000 });
      await shop.expectStock(product.id, 8);
    });

    await test.step('4. PATCH A status "pending": 422 invalid "is not one of the allowed values" (pending cannot be set)', async () => {
      verify(await api.orders.patch(a.id, { status: 'pending' })).isValidationError([fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM)]);
    });

    await test.step('5. PATCH A status "shipped" (not a status): 422 invalid "is not one of the allowed values"', async () => {
      verify(await api.orders.patch(a.id, { status: 'shipped' })).isValidationError([fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM)]);
    });

    await test.step('6. PATCH A with an empty body {}: 422 required on /status', async () => {
      verify(await api.orders.patch(a.id, {})).isValidationError([fieldError('/status', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED)]);
    });

    await test.step('7. PATCH A pending -> fulfilled: 422 invalid_transition', async () => {
      await expectRefused(api, a.id, 'pending', 'fulfilled');
    });

    await test.step('8. PATCH A pending -> refunded: 422 invalid_transition', async () => {
      await expectRefused(api, a.id, 'pending', 'refunded');
    });

    await test.step('9. PATCH A pending -> cancelled: 200 cancelled, stock back to 10', async () => {
      await shop.setOrderStatus(a.id, 'cancelled');
      await shop.expectStock(product.id, 10);
    });

    await test.step('10. PATCH A cancelled -> cancelled: 422 invalid_transition (the stock is not added twice)', async () => {
      await expectRefused(api, a.id, 'cancelled', 'cancelled');
      await shop.expectStock(product.id, 10);
    });

    await test.step('11. PATCH A cancelled -> paid: 422 invalid_transition (cancelled is final)', async () => {
      await expectRefused(api, a.id, 'cancelled', 'paid');
    });

    await test.step('12. Order B with 3 units: 201 pending, stock 10 -> 7', async () => {
      b = (await shop.buy(buyer.id, [{ productId: product.id, quantity: 3 }])).order;
      await shop.expectStock(product.id, 7);
    });

    await test.step('13. PATCH B pending -> paid: 200, stock still 7', async () => {
      await shop.setOrderStatus(b.id, 'paid');
      await shop.expectStock(product.id, 7);
    });

    await test.step('14. PATCH B paid -> cancelled: 422 invalid_transition (a paid order is refunded, not cancelled)', async () => {
      await expectRefused(api, b.id, 'paid', 'cancelled');
    });

    await test.step('15. PATCH B paid -> paid: 422 invalid_transition', async () => {
      await expectRefused(api, b.id, 'paid', 'paid');
    });

    await test.step('16. PATCH B paid -> refunded: 200 refunded, stock stays 7 (a refund does not restock)', async () => {
      observed(OBSERVED.REFUND_KEEPS_STOCK);
      await shop.setOrderStatus(b.id, 'refunded');
      await shop.expectStock(product.id, 7);
    });

    await test.step('17. PATCH B refunded -> fulfilled: 422 invalid_transition (refunded is final)', async () => {
      await expectRefused(api, b.id, 'refunded', 'fulfilled');
    });

    await test.step('18. Order C with 1 unit, then paid -> fulfilled: 200 each, stock 7 -> 6', async () => {
      c = (await shop.buy(buyer.id, [{ productId: product.id, quantity: 1 }])).order;
      await shop.setOrderStatus(c.id, 'paid');
      await shop.setOrderStatus(c.id, 'fulfilled');
      await shop.expectStock(product.id, 6);
    });

    await test.step('19. PATCH C fulfilled -> cancelled: 422 invalid_transition', async () => {
      await expectRefused(api, c.id, 'fulfilled', 'cancelled');
    });

    await test.step('20. PATCH C fulfilled -> paid: 422 invalid_transition (no way back)', async () => {
      await expectRefused(api, c.id, 'fulfilled', 'paid');
    });

    await test.step('21. PATCH C fulfilled -> refunded: 200 refunded, stock stays 6', async () => {
      await shop.setOrderStatus(c.id, 'refunded');
      await shop.expectStock(product.id, 6);
    });

    await test.step('22. Refused moves changed nothing: GET each order shows its last accepted status and total', async () => {
      for (const [o, status, total] of [[a, 'cancelled', 20000], [b, 'refunded', 30000], [c, 'refunded', 10000]] as const) {
        const res = await api.orders.get(o.id);
        verify(res).hasStatus(HTTP.OK);
        expect([res.body.status, res.body.total_minor], `order ${o.id}`).toEqual([status, total]);
      }
    });

    await test.step('23. GET /orders?filter[user_id]={buyer}&filter[status]=cancelled,refunded&sort=total_minor: A, C, B by total', async () => {
      const res = await api.orders.list({ 'filter[user_id]': buyer.id, 'filter[status]': 'cancelled,refunded', sort: 'total_minor' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((o) => [o.id, o.total_minor])).toEqual([[c.id, 10000], [a.id, 20000], [b.id, 30000]]);
    });
  });
});
