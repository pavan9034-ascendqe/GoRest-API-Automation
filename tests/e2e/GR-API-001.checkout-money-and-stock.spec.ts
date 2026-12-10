import { test, expect } from '../../src/fixtures';
import { fieldError, observed, verify } from '../../src/assertions/ApiAssert';
import { DETAIL, FIELD_CODE, HTTP, TAG } from '../../src/constants';
import { OBSERVED } from '../../src/constants/observations';
import { cartItemSchema, cartSchema, listOf, orderSchema, orderWithItemsSchema, productSchema, userSchema } from '../../src/schemas';
import { productBody } from '../../src/data/factories';
import { uniqueTag } from '../../src/utils/random';
import type { Cart, Category, Order, OrderItem, Product, User } from '../../src/api';

/**
 * GR-API-001 - Checkout end to end: a shopper fills a cart, places an order and the order goes
 * pending -> paid -> fulfilled -> refunded. Money (minor units, line totals, price snapshot) and
 * stock (taken on order, not given back on refund) are checked at every step.
 * Requirement: GR-REQ-ORD-01
 */
test.describe('GR-API-001 Checkout end to end', () => {
  test(`GR-API-001 An order keeps its prices, takes stock once and follows its lifecycle ${TAG.SMOKE} ${TAG.E2E} ${TAG.REGRESSION}`, async ({ api, shop }) => {
    const tag = uniqueTag('co');
    let books: Category;
    let shopper: User;
    let earbuds: Product;
    let cable: Product;
    let cart: Cart;
    let earbudsLineId = '';
    let order: Order;

    await test.step('1. GET /categories: 200 and the seed category "books" is listed', async () => {
      books = await shop.booksCategory();
      expect(books.name).toBe('Books');
    });

    await test.step('2. POST /users with spaces around the name: 201, name trimmed, status active, ETag "1", Location', async () => {
      const email = `${tag}@example.com`;
      const res = await api.users.create({ name: '  Asha Rao  ', email });
      verify(res).hasStatus(HTTP.CREATED).isJson().matchesSchema(userSchema).respondsWithinSla()
        .hasHeader('etag', '"1"').hasHeader('location', `/public/v3/users/${res.body.id}`);
      shop.track('users', res.body.id);
      shopper = res.body;
      expect(shopper).toMatchObject({ name: 'Asha Rao', email, status: 'active', read_only: false });
    });

    await test.step('3. POST /products "Earbuds" at 249900 INR with stock 5: 201', async () => {
      const res = await api.products.create(productBody({ categoryId: books.id, name: 'Earbuds', priceMinor: 249900, currency: 'INR', stock: 5 }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      earbuds = res.body;
      expect(earbuds).toMatchObject({ price_minor: 249900, currency: 'INR', stock: 5, category_id: books.id });
    });

    await test.step('4. POST /products "USB cable" at 5000 with currency "inr" (lower case) and stock 10: 201, currency stored as "INR"', async () => {
      const res = await api.products.create(productBody({ categoryId: books.id, name: 'USB cable', priceMinor: 5000, currency: 'inr', stock: 10 }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      cable = res.body;
      expect(cable.currency).toBe('INR');
    });

    await test.step('5. POST /carts for the shopper in INR: 201, status active', async () => {
      const res = await api.carts.create({ user_id: shopper.id, currency: 'INR' });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(cartSchema);
      shop.track('carts', res.body.id);
      cart = res.body;
      expect(cart).toMatchObject({ user_id: shopper.id, currency: 'INR', status: 'active' });
    });

    await test.step('6. POST /cart-items for Earbuds without quantity: 201, quantity defaults to 1, currency is the cart\'s', async () => {
      const res = await api.cartItems.create({ cart_id: cart.id, product_id: earbuds.id });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(cartItemSchema);
      earbudsLineId = res.body.id;
      expect(res.body).toMatchObject({ cart_id: cart.id, product_id: earbuds.id, quantity: 1, currency: 'INR' });
    });

    await test.step('7. PATCH /cart-items/{earbuds line} quantity 2: 200, quantity 2', async () => {
      const res = await api.cartItems.patch(earbudsLineId, { quantity: 2 });
      verify(res).hasStatus(HTTP.OK).matchesSchema(cartItemSchema);
      expect(res.body.quantity).toBe(2);
    });

    await test.step('8. POST /cart-items for USB cable with quantity 3: 201', async () => {
      const line = await shop.addLine(cart.id, cable.id, 3);
      expect(line.quantity).toBe(3);
    });

    await test.step('9. GET /carts/{id}?include=items: two lines, oldest first (Earbuds x2, USB cable x3)', async () => {
      const res = await api.carts.get(cart.id, { query: { include: 'items' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.items!.map((i) => [i.product_id, i.quantity])).toEqual([[earbuds.id, 2], [cable.id, 3]]);
    });

    await test.step('10. POST /orders {cart_id}: 201 pending, total_minor 514800 (2 x 249900 + 3 x 5000), ETag "1"', async () => {
      const res = await api.orders.create({ cart_id: cart.id });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(orderSchema).hasHeader('etag', '"1"')
        .hasHeader('location', `/public/v3/orders/${res.body.id}`);
      order = res.body;
      expect(order).toMatchObject({ status: 'pending', total_minor: 514800, currency: 'INR', user_id: shopper.id, cart_id: cart.id });
    });

    await test.step('11. GET /orders/{id}?include=items: lines copy sku, name, unit price; line totals add up to total_minor', async () => {
      const res = await api.orders.get(order.id, { query: { include: 'items' } });
      verify(res).hasStatus(HTTP.OK).matchesSchema(orderWithItemsSchema);
      const lines = res.body.items as OrderItem[];
      expect(lines.map((l) => ({ sku: l.sku, name: l.name, q: l.quantity, unit: l.unit_price_minor, total: l.line_total_minor }))).toEqual([
        { sku: earbuds.sku, name: 'Earbuds', q: 2, unit: 249900, total: 499800 },
        { sku: cable.sku, name: 'USB cable', q: 3, unit: 5000, total: 15000 },
      ]);
      expect(lines.reduce((s, l) => s + l.line_total_minor, 0)).toBe(res.body.total_minor);
    });

    await test.step('12. GET /carts/{id}: the cart is now "ordered"', async () => {
      await shop.expectCartStatus(cart.id, 'ordered');
    });

    await test.step('13. GET both products: stock taken once (Earbuds 5 -> 3, USB cable 10 -> 7)', async () => {
      await shop.expectStock(earbuds.id, 3);
      await shop.expectStock(cable.id, 7);
    });

    await test.step('14. PATCH Earbuds price to 299900, then GET the order: total and line price unchanged (price snapshot)', async () => {
      verify(await api.products.patch(earbuds.id, { price_minor: 299900 })).hasStatus(HTTP.OK);
      const res = await api.orders.get(order.id, { query: { include: 'items' } });
      expect(res.body.total_minor).toBe(514800);
      expect(res.body.items![0].unit_price_minor).toBe(249900);
    });

    await test.step('15. POST /cart-items to the ordered cart: 422 cart_not_active on /cart_id', async () => {
      const res = await api.cartItems.create({ cart_id: cart.id, product_id: earbuds.id, quantity: 1 });
      verify(res).isValidationError([fieldError('/cart_id', FIELD_CODE.CART_NOT_ACTIVE, DETAIL.CART_NOT_ACTIVE)], DETAIL.CART_NOT_ACTIVE);
    });

    await test.step('16. POST /orders again with the same cart: 422 cart_not_active (one cart, one order)', async () => {
      const res = await api.orders.create({ cart_id: cart.id });
      verify(res).isValidationError([fieldError('/cart_id', FIELD_CODE.CART_NOT_ACTIVE, DETAIL.CART_NOT_ACTIVE)]);
    });

    await test.step('17. PATCH /orders/{id} status paid: 200 paid', async () => {
      await shop.setOrderStatus(order.id, 'paid');
    });

    await test.step('18. PATCH /orders/{id} status fulfilled: 200 fulfilled', async () => {
      await shop.setOrderStatus(order.id, 'fulfilled');
    });

    await test.step('19. PATCH /orders/{id} status refunded: 200 refunded, total unchanged', async () => {
      const refunded = await shop.setOrderStatus(order.id, 'refunded');
      expect(refunded.total_minor).toBe(514800);
    });

    await test.step('20. GET both products: a refund does NOT put stock back (Earbuds 3, USB cable 7)', async () => {
      observed(OBSERVED.REFUND_KEEPS_STOCK);
      await shop.expectStock(earbuds.id, 3);
      await shop.expectStock(cable.id, 7);
    });

    await test.step('21. PATCH a refunded order to paid: 422 invalid_transition "An order that is refunded cannot become paid."', async () => {
      const res = await api.orders.patch(order.id, { status: 'paid' });
      const detail = DETAIL.transition('refunded', 'paid');
      verify(res).isValidationError([fieldError('/status', FIELD_CODE.INVALID_TRANSITION, detail)], detail);
    });

    await test.step('22. DELETE /orders/{id}: 405 method_not_allowed, Allow: GET, HEAD, PATCH (orders are never deleted)', async () => {
      verify(await api.orders.remove(order.id)).isProblem(HTTP.METHOD_NOT_ALLOWED, 'method_not_allowed', { detail: DETAIL.notAllowed('DELETE') })
        .hasHeader('allow', 'GET, HEAD, PATCH');
    });

    await test.step('23. GET /orders?filter[user_id]={shopper}: exactly this one order, refunded, total 514800', async () => {
      const res = await api.orders.list({ 'filter[user_id]': shopper.id });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(orderSchema));
      expect(res.body.data.map((o) => [o.id, o.status, o.total_minor])).toEqual([[order.id, 'refunded', 514800]]);
    });
  });
});
