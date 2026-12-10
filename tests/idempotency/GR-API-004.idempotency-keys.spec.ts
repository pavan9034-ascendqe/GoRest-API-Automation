import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { orderSchema, userSchema } from '../../src/schemas';
import { newKey, uniqueEmail, uniqueTag } from '../../src/utils/random';
import type { ApiResponse } from '../../src/core/ApiResponse';
import type { Cart, Order, Product, User } from '../../src/api';

/**
 * GR-API-004 - Idempotency-Key makes a POST safe to retry: the same key + same request replays the
 * first answer (Idempotent-Replayed: true) and creates nothing; the same key with another request
 * is 422 idempotency_key_mismatch; a retry while the first request still runs is 409 + Retry-After.
 * Checked for users and for orders, where a double submit would take stock twice.
 * Requirement: GR-REQ-HTTP-02
 */
test.describe('GR-API-004 Idempotency keys', () => {
  test(`GR-API-004 A retried POST with the same key creates exactly one row ${TAG.CONCURRENCY} ${TAG.REGRESSION}`, async ({ api, shop }) => {
    const tag = uniqueTag('idem');
    const k1 = newKey();
    const body1 = { name: `Idem One ${tag}`, email: `one-${tag}@example.com` };
    let first: ApiResponse<User>;
    const k3 = newKey();
    const body3 = { name: `Idem Race ${tag}`, email: `race-${tag}@example.com` };
    let raceWinnerId = '';
    let raceNeedsRetry = false;
    let product: Product;
    let cart: Cart;
    const k4 = newKey();
    let order: Order;

    await test.step('1. POST /users with Idempotency-Key K1: 201, no Idempotent-Replayed header', async () => {
      first = await api.users.create(body1, { idempotencyKey: k1 });
      verify(first).hasStatus(HTTP.CREATED).matchesSchema(userSchema).lacksHeader('idempotent-replayed');
      shop.track('users', first.body.id);
    });

    await test.step('2. POST again with K1 and the same body: 201, Idempotent-Replayed: true, same id, same body, same Location', async () => {
      const res = await api.users.create(body1, { idempotencyKey: k1 });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('idempotent-replayed', 'true').hasHeader('location', first.headers.location);
      expect(res.body).toEqual(first.body);
    });

    await test.step('3. GET /users?filter[email]=<email>: exactly one user (the replay created nothing)', async () => {
      const res = await api.users.list({ 'filter[email]': body1.email });
      expect(res.body.data.map((u) => u.id)).toEqual([first.body.id]);
    });

    await test.step('4. POST with K1 and a different body: 422 idempotency_key_mismatch, no errors[] array', async () => {
      const res = await api.users.create({ ...body1, name: 'Someone else' }, { idempotencyKey: k1 });
      verify(res).isProblem(HTTP.UNPROCESSABLE, CODE.IDEMPOTENCY_KEY_MISMATCH, { detail: DETAIL.IDEM_MISMATCH });
      expect((res.body as unknown as { errors?: unknown }).errors).toBeUndefined();
    });

    await test.step('5. POST with K1 to another path (/tasks): 422 idempotency_key_mismatch (a key belongs to one request)', async () => {
      const res = await api.tasks.create({ title: `Idem task ${tag}` }, { idempotencyKey: k1 });
      verify(res).isProblem(HTTP.UNPROCESSABLE, CODE.IDEMPOTENCY_KEY_MISMATCH);
    });

    await test.step('6. POST body1 with a NEW key K2: 409 conflict "You already have a user with this email." (a new key is a new request)', async () => {
      const res = await api.users.create(body1, { idempotencyKey: newKey() });
      verify(res).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_EMAIL });
    });

    await test.step('7. Only 2xx answers are kept: POST a body that fails (blank name) twice with key K5: 422 both times, never "replayed"', async () => {
      const k5 = newKey();
      for (let i = 0; i < 2; i++) {
        const res = await api.users.create({ name: '   ', email: uniqueEmail('blank') }, { idempotencyKey: k5 });
        verify(res).hasStatus(HTTP.UNPROCESSABLE).lacksHeader('idempotent-replayed');
      }
    });

    await test.step('8. A key that is not a UUID ("retry-<tag>") is accepted: 201', async () => {
      const res = await api.users.create({ name: `Idem Plain ${tag}`, email: `plain-${tag}@example.com` }, { idempotencyKey: `retry-${tag}` });
      verify(res).hasStatus(HTTP.CREATED);
      shop.track('users', res.body.id);
    });

    await test.step('9. Two POSTs with key K3 sent at the same time: one 201; the other 409 "still running" with Retry-After: 1, or a 201 replay of the same user', async () => {
      const [ra, rb] = await Promise.all([api.users.create(body3, { idempotencyKey: k3 }), api.users.create(body3, { idempotencyKey: k3 })]);
      const created = [ra, rb].filter((r) => r.status === HTTP.CREATED);
      expect(created.length, `statuses ${ra.status}, ${rb.status}`).toBeGreaterThanOrEqual(1);
      raceWinnerId = created[0].body.id;
      shop.track('users', raceWinnerId);
      for (const r of [ra, rb]) {
        if (r.status === HTTP.CONFLICT) {
          verify(r).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.IDEM_RUNNING }).hasHeader('retry-after', '1');
          raceNeedsRetry = true;
        } else {
          verify(r).hasStatus(HTTP.CREATED);
          expect(r.body.id).toBe(raceWinnerId);
        }
      }
      expect(created.filter((r) => r.headers['idempotent-replayed'] !== 'true').length, 'exactly one fresh 201').toBe(1);
    });

    await test.step('10. Retry K3 after Retry-After (1 s): 201 replay with the winner\'s id', async () => {
      if (raceNeedsRetry) await new Promise((r) => setTimeout(r, 1100));
      const res = await api.users.create(body3, { idempotencyKey: k3 });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('idempotent-replayed', 'true');
      expect(res.body.id).toBe(raceWinnerId);
    });

    await test.step('11. GET /users?search=<tag>: exactly 3 users (one, plain, race) - no duplicates anywhere', async () => {
      const res = await api.users.list({ search: tag });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((u) => u.email).sort()).toEqual([`one-${tag}@example.com`, `plain-${tag}@example.com`, `race-${tag}@example.com`]);
    });

    await test.step('12. Set up an order (product price 12345 with stock 5, a buyer, a cart with 2 units): 201 each', async () => {
      product = await shop.createProduct({ name: 'Idempotent Mug', priceMinor: 12345, stock: 5 });
      const buyer = await shop.createUser({ name: `Idem Buyer ${tag}` });
      cart = await shop.openCart(buyer.id);
      await shop.addLine(cart.id, product.id, 2);
    });

    await test.step('13. POST /orders with Idempotency-Key K4: 201 pending, total 24690', async () => {
      const res = await api.orders.create({ cart_id: cart.id }, { idempotencyKey: k4 });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(orderSchema);
      order = res.body;
      expect(order.total_minor).toBe(24690);
    });

    await test.step('14. Double submit: POST /orders again with K4: 201 replay, same order id and total', async () => {
      const res = await api.orders.create({ cart_id: cart.id }, { idempotencyKey: k4 });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('idempotent-replayed', 'true');
      expect([res.body.id, res.body.total_minor]).toEqual([order.id, 24690]);
    });

    await test.step('15. GET the product: stock 5 -> 3 (taken once, not twice)', async () => {
      await shop.expectStock(product.id, 3);
    });

    await test.step('16. POST /orders for the same cart WITHOUT a key: 422 cart_not_active (no second order)', async () => {
      const res = await api.orders.create({ cart_id: cart.id });
      verify(res).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED, { detail: DETAIL.CART_NOT_ACTIVE });
    });

    await test.step('17. GET /orders?filter[user_id]=<buyer>: exactly one order', async () => {
      const res = await api.orders.list({ 'filter[user_id]': order.user_id! });
      expect(res.body.data.map((o) => o.id)).toEqual([order.id]);
    });

    await test.step('18. POST /users with the order key K4: 422 idempotency_key_mismatch', async () => {
      verify(await api.users.create({ name: 'Wrong key', email: uniqueEmail('wk') }, { idempotencyKey: k4 })).isProblem(HTTP.UNPROCESSABLE, CODE.IDEMPOTENCY_KEY_MISMATCH);
    });

    await test.step('19. A replay does not undo later changes: PATCH the K1 user, replay K1: the replay shows the FIRST answer, GET shows the new name', async () => {
      verify(await api.users.patch(first.body.id, { name: `Idem Renamed ${tag}` })).hasStatus(HTTP.OK);
      const replay = await api.users.create(body1, { idempotencyKey: k1 });
      verify(replay).hasStatus(HTTP.CREATED).hasHeader('idempotent-replayed', 'true');
      expect(replay.body.name).toBe(body1.name);
      expect((await api.users.get(first.body.id)).body.name).toBe(`Idem Renamed ${tag}`);
    });

    await test.step('20. Replays do not count as new rows: GET /users?search=<tag> still returns 3 users + the buyer', async () => {
      const res = await api.users.list({ search: tag });
      expect(res.body.data.length).toBe(4);
    });
  });
});
