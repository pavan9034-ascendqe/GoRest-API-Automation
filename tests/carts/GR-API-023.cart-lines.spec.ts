import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import type { Cart, CartItem, Product, User } from '../../src/api';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { randomUuid, uniqueTag } from '../../src/utils/random';

const WEAK_VERSION_ETAG = /^W\/"\d+"$/;

/**
 * GR-API-023 - Cart lines are listed, included, sorted and changed only by quantity.
 * Requirement: GR-REQ-CART-02
 */
test.describe('GR-API-023 Cart lines', () => {
  test(`GR-API-023 Cart line queries, quantity-only updates and deletion ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, anon, shop }) => {
    let owner: User;
    let productA: Product;
    let productB: Product;
    let cart: Cart;
    let lineA: CartItem;
    let lineB: CartItem;
    let lineAEtag = '';
    const tag = uniqueTag('p');
    const nameA = `Line A ${tag}`;
    const nameB = `Line B ${tag}`;

    await test.step('1. Set up a user, two unique products and an INR cart', async () => {
      owner = await shop.createUser({ name: `Cart Lines Owner ${tag}` });
      productA = await shop.createProduct({ name: nameA, priceMinor: 1000, stock: 50 });
      productB = await shop.createProduct({ name: nameB, priceMinor: 250, stock: null });
      const created = await api.carts.create({ user_id: owner.id, currency: 'inr' });
      verify(created).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      shop.track('carts', created.body.id);
      cart = created.body;
      expect(cart.currency).toBe('INR');
      expect(cart.status).toBe('active');
    });

    await test.step('2. Add Line A x2 and Line B x1; each line is created at version 1', async () => {
      const createdA = await api.cartItems.create({ cart_id: cart.id, product_id: productA.id, quantity: 2 });
      verify(createdA).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      expect(createdA.headers.location).toMatch(/\/public\/v3\/cart-items\/[0-9a-f-]+$/i);
      expect(createdA.body.currency).toBe('INR');
      lineA = createdA.body;

      const createdB = await api.cartItems.create({ cart_id: cart.id, product_id: productB.id, quantity: 1 });
      verify(createdB).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      expect(createdB.headers.location).toMatch(/\/public\/v3\/cart-items\/[0-9a-f-]+$/i);
      expect(createdB.body.currency).toBe('INR');
      lineB = createdB.body;
    });

    await test.step('3. GET the cart with items and user included; items are oldest first', async () => {
      const res = await api.carts.get(cart.id, { query: { include: 'items,user' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.items?.map((item) => [item.id, item.product_id, item.quantity])).toEqual([
        [lineA.id, productA.id, 2],
        [lineB.id, productB.id, 1],
      ]);
      expect(res.body.user?.id).toBe(owner.id);
    });

    await test.step('4. GET the cart with unsupported include=product; receive invalid_parameter', async () => {
      verify(await api.carts.get(cart.id, { query: { include: 'product' } })).isProblem(
        HTTP.BAD_REQUEST,
        CODE.INVALID_PARAMETER,
        { detail: DETAIL.badParam('include') },
      );
    });

    await test.step('5. GET cart lines filtered by cart; default order is newest first', async () => {
      const res = await api.cartItems.list({ 'filter[cart_id]': cart.id });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((item) => item.id)).toEqual([lineB.id, lineA.id]);
    });

    await test.step('6. GET filtered cart lines sorted oldest first with sparse product_id and quantity fields', async () => {
      const res = await api.cartItems.list({
        'filter[cart_id]': cart.id,
        sort: 'created_at',
        'fields[cart-items]': 'product_id,quantity',
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data).toEqual([
        { id: lineA.id, product_id: productA.id, quantity: 2 },
        { id: lineB.id, product_id: productB.id, quantity: 1 },
      ]);
      expect(res.body.data.map((item) => Object.keys(item).sort())).toEqual([
        ['id', 'product_id', 'quantity'],
        ['id', 'product_id', 'quantity'],
      ]);
    });

    await test.step('7. GET Line A with its product included', async () => {
      const res = await api.cartItems.get(lineA.id, { query: { include: 'product' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.product?.name).toBe(nameA);
      expect(res.body.product?.price_minor).toBe(1000);
      expect(res.body.product?.stock).toBe(50);
    });

    await test.step('8. GET cart lines filtered by product B; only Line B is returned', async () => {
      const res = await api.cartItems.list({ 'filter[product_id]': productB.id });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((item) => item.id)).toEqual([lineB.id]);
    });

    await test.step('9. GET cart lines for a nonexistent cart; receive an empty list', async () => {
      const res = await api.cartItems.list({ 'filter[cart_id]': randomUuid() });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data).toEqual([]);
    });

    await test.step('10. PATCH Line A quantity to 7 with merge-patch and strong If-Match "1"', async () => {
      const res = await api.cartItems.send('PATCH', api.cartItems.itemPath(lineA.id), {
        body: { raw: JSON.stringify({ quantity: 7 }), contentType: 'application/merge-patch+json' },
        headers: { 'If-Match': '"1"' },
      });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', WEAK_VERSION_ETAG);
      expect(res.body.quantity).toBe(7);
      expect(etagVersion(res.headers.etag)).toBe(2);
      lineAEtag = strongEtag(res.headers.etag);
    });

    await test.step('11. Repeat the quantity PATCH with stale If-Match "1"; receive precondition_failed', async () => {
      verify(await api.cartItems.send('PATCH', api.cartItems.itemPath(lineA.id), {
        body: { raw: JSON.stringify({ quantity: 8 }), contentType: 'application/merge-patch+json' },
        headers: { 'If-Match': '"1"' },
      })).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
    });

    await test.step('12. PATCH product_id is rejected; Line A remains quantity 7 and keeps Product A', async () => {
      const res = await api.cartItems.patch(lineA.id, { quantity: 3, product_id: productB.id } as Record<string, unknown>);
      verify(res).isValidationError([fieldError('/product_id', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN)]);
      const current = await api.cartItems.get(lineA.id, { query: { include: 'product' } });
      verify(current).hasStatus(HTTP.OK);
      expect(current.body.quantity).toBe(7);
      expect(current.body.product_id).toBe(productA.id);
      expect(current.body.product?.id).toBe(productA.id);
    });

    await test.step('13. PATCH an empty cart-line body; quantity is required', async () => {
      verify(await api.cartItems.patch(lineA.id, {})).isValidationError([
        fieldError('/quantity', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
      ]);
    });

    await test.step('14. PATCH the cart currency; currency is unknown and status is required', async () => {
      verify(await api.carts.patch(cart.id, { currency: 'USD' } as Record<string, unknown>)).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED, {
        errorsInAnyOrder: [
          fieldError('/status', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
          fieldError('/currency', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
        ],
      });
    });

    await test.step('15. GET Line A without a token; the private row is not visible', async () => {
      verify(await anon.cartItems.get(lineA.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('16. DELETE Line A; the cart then contains only Line B', async () => {
      verify(await api.cartItems.remove(lineA.id, { ifMatch: lineAEtag })).hasStatus(HTTP.NO_CONTENT);
      const res = await api.carts.get(cart.id, { query: { include: 'items' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.items?.map((item) => item.id)).toEqual([lineB.id]);
    });

    await test.step('17. DELETE the cart; its remaining line is also removed', async () => {
      verify(await api.carts.remove(cart.id)).hasStatus(HTTP.NO_CONTENT);
      const lines = await api.cartItems.list({ 'filter[cart_id]': cart.id });
      verify(lines).hasStatus(HTTP.OK);
      expect(lines.body.data).toEqual([]);
      verify(await api.cartItems.get(lineB.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });
  });
});
