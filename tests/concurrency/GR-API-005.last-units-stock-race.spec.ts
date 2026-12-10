import { test, expect } from '../../src/fixtures';
import { fieldError, observed, verify } from '../../src/assertions/ApiAssert';
import { DETAIL, FIELD_CODE, HTTP, TAG } from '../../src/constants';
import { OBSERVED } from '../../src/constants/observations';
import { orderSchema } from '../../src/schemas';
import type { ApiResponse } from '../../src/core/ApiResponse';
import type { Cart, Order, Product, User } from '../../src/api';

/**
 * GR-API-005 - Three shoppers race for the last two units. Carts accept any quantity (no stock check),
 * so the order is the only guard: exactly two orders win, the third gets 422 out_of_stock and its
 * cart stays active. Stock never goes below zero; a cancel frees a unit for the loser; untracked
 * stock (null) never blocks.
 * Requirement: GR-REQ-ORD-03
 */
test.describe('GR-API-005 Last units stock race', () => {
  test(`GR-API-005 Parallel orders never oversell and the loser can retry after a cancel ${TAG.CONCURRENCY} ${TAG.REGRESSION}`, async ({ api, shop }) => {
    let product: Product;
    const users: User[] = [];
    const carts: Cart[] = [];
    let results: ApiResponse<Order>[] = [];
    let winners: Order[] = [];
    let loserCart: Cart;
    let retryCart: Cart;
    let retryLineId = '';

    await test.step('1. Create a product with stock 2, price 10000 INR: 201', async () => {
      product = await shop.createProduct({ name: 'Last Two Lamps', priceMinor: 10000, stock: 2 });
    });

    await test.step('2. Create three shoppers: 201 each', async () => {
      for (const n of [1, 2, 3]) users.push(await shop.createUser({ name: `Racer ${n}` }));
    });

    await test.step('3. Open an INR cart for each shopper: 201 active each', async () => {
      for (const u of users) carts.push(await shop.openCart(u.id));
    });

    await test.step('4. Add 1 unit to each cart: 201 each - three carts ask for 3 units while only 2 are in stock (no stock check in carts)', async () => {
      observed(OBSERVED.NO_STOCK_CHECK_IN_CART);
      for (const c of carts) await shop.addLine(c.id, product.id, 1);
      await shop.expectStock(product.id, 2);
    });

    await test.step('5. Send the three POST /orders at the same time: exactly two 201 and one 422', async () => {
      results = await Promise.all(carts.map((c) => api.orders.create({ cart_id: c.id })));
      expect(results.map((r) => r.status).sort()).toEqual([HTTP.CREATED, HTTP.CREATED, HTTP.UNPROCESSABLE]);
      winners = results.filter((r) => r.status === HTTP.CREATED).map((r) => r.body);
      loserCart = carts[results.findIndex((r) => r.status === HTTP.UNPROCESSABLE)];
    });

    await test.step('6. The 422 is out_of_stock on /cart_id: "Only 0 of <sku> left."', async () => {
      const loser = results.find((r) => r.status === HTTP.UNPROCESSABLE)!;
      const detail = DETAIL.outOfStock(0, product.sku);
      verify(loser).isValidationError([fieldError('/cart_id', FIELD_CODE.OUT_OF_STOCK, detail)], detail);
    });

    await test.step('7. Each winning order: pending, total 10000, one line of 1 unit', async () => {
      for (const o of winners) {
        const res = await api.orders.get(o.id, { query: { include: 'items' } });
        expect([res.body.status, res.body.total_minor, res.body.items!.length, res.body.items![0].quantity]).toEqual(['pending', 10000, 1, 1]);
      }
    });

    await test.step('8. GET the product: stock 0 (never negative)', async () => {
      await shop.expectStock(product.id, 0);
    });

    await test.step('9. Winning carts are "ordered"; the losing cart is still "active" with its line', async () => {
      for (const c of carts) await shop.expectCartStatus(c.id, c.id === loserCart.id ? 'active' : 'ordered');
      const res = await api.carts.get(loserCart.id, { query: { include: 'items' } });
      expect(res.body.items!.map((i) => i.quantity)).toEqual([1]);
    });

    await test.step('10. The loser retries POST /orders at once: 422 out_of_stock again', async () => {
      verify(await api.orders.create({ cart_id: loserCart.id })).isValidationError([fieldError('/cart_id', FIELD_CODE.OUT_OF_STOCK, DETAIL.outOfStock(0, product.sku))]);
    });

    await test.step('11. Cancel the first winning order: 200 cancelled, stock 0 -> 1', async () => {
      await shop.setOrderStatus(winners[0].id, 'cancelled');
      await shop.expectStock(product.id, 1);
    });

    await test.step('12. The loser retries POST /orders: 201 pending, stock 1 -> 0, its cart becomes "ordered"', async () => {
      const res = await api.orders.create({ cart_id: loserCart.id });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(orderSchema);
      await shop.expectStock(product.id, 0);
      await shop.expectCartStatus(loserCart.id, 'ordered');
    });

    await test.step('13. Restock: PATCH the product stock to 1: 200', async () => {
      const res = await api.products.patch(product.id, { stock: 1 });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.stock).toBe(1);
    });

    await test.step('14. Shopper 1 (first cart already ordered) opens a NEW cart: 201 (an ordered cart does not block a new one)', async () => {
      retryCart = await shop.openCart(users[0].id);
    });

    await test.step('15. Add 2 units to the new cart: 201 (more than the stock of 1)', async () => {
      retryLineId = (await shop.addLine(retryCart.id, product.id, 2)).id;
    });

    await test.step('16. POST /orders: 422 out_of_stock "Only 1 of <sku> left."; stock stays 1', async () => {
      const detail = DETAIL.outOfStock(1, product.sku);
      verify(await api.orders.create({ cart_id: retryCart.id })).isValidationError([fieldError('/cart_id', FIELD_CODE.OUT_OF_STOCK, detail)], detail);
      await shop.expectStock(product.id, 1);
    });

    await test.step('17. PATCH the cart line to 1 unit, then POST /orders: 201, stock 1 -> 0', async () => {
      verify(await api.cartItems.patch(retryLineId, { quantity: 1 })).hasStatus(HTTP.OK);
      verify(await api.orders.create({ cart_id: retryCart.id })).hasStatus(HTTP.CREATED);
      await shop.expectStock(product.id, 0);
    });

    await test.step('18. Stop tracking stock: PATCH stock null: 200, stock null', async () => {
      const res = await api.products.patch(product.id, { stock: null });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.stock).toBeNull();
    });

    await test.step('19. Shopper 2 opens a new cart with 999 units (the maximum) and orders: 201, total 9990000', async () => {
      const { order } = await shop.buy(users[1].id, [{ productId: product.id, quantity: 999 }]);
      expect(order.total_minor).toBe(9_990_000);
    });

    await test.step('20. GET the product: stock is still null (untracked stock is never taken)', async () => {
      await shop.expectStock(product.id, null);
    });

    await test.step('21. GET /orders?filter[user_id]=... for the three shoppers: 5 orders in all, exactly one cancelled, the rest pending', async () => {
      const all: string[] = [];
      for (const u of users) all.push(...(await api.orders.list({ 'filter[user_id]': u.id })).body.data.map((o) => o.status));
      expect(all.sort()).toEqual(['cancelled', 'pending', 'pending', 'pending', 'pending']);
    });
  });
});
