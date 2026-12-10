import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import { cartItemSchema, cartSchema, listOf, orderItemSchema, orderSchema, orderWithItemsSchema, productSchema, userSchema } from '../../src/schemas';
import { productBody } from '../../src/data/factories';
import { uniqueTag } from '../../src/utils/random';
import type { Cart, Category, Order, OrderItem, Product, User } from '../../src/api';

/** GR-API-012 - Integer minor-unit money, currency normalization, order-time snapshots and totals sorting. */
test.describe('GR-API-012 Order totals are exact integer money', () => {
  test(`GR-API-012 Money totals remain exact in the cart currency and snapshot at order time ${TAG.E2E} ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    const tag = uniqueTag('money');
    let books: Category;
    let shopper: User;
    let freeSticker: Product;
    let goldBar: Product;
    let pen: Product;
    let rupeeProduct: Product;
    let firstCart: Cart;
    let firstOrder: Order;
    let penOrder: Order;
    let goldOrder: Order;

    await test.step('1. POST /products Free Sticker at zero USD with stock 3: 201 and exact zero price', async () => {
      books = await shop.booksCategory();
      const res = await api.products.create(productBody({ categoryId: books.id, name: `Free Sticker ${tag}`, sku: `${tag}-free`, priceMinor: 0, currency: 'USD', stock: 3 }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      freeSticker = res.body;
      expect(freeSticker).toMatchObject({ name: `Free Sticker ${tag}`, price_minor: 0, currency: 'USD', stock: 3, category_id: books.id });
    });

    await test.step('2. POST /products Gold Bar at the maximum USD price with stock 1: 201 and exact maximum price', async () => {
      const res = await api.products.create(productBody({ categoryId: books.id, name: `Gold Bar ${tag}`, sku: `${tag}-gold`, priceMinor: 100_000_000_000, currency: 'USD', stock: 1 }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      goldBar = res.body;
      expect(goldBar.price_minor).toBe(100_000_000_000);
      expect(goldBar.stock).toBe(1);
    });

    await test.step('3. POST /products with price_minor above the maximum: 422 invalid on /price_minor', async () => {
      const body = { ...productBody({ categoryId: books.id, name: `Over Max ${tag}`, sku: `${tag}-over`, currency: 'USD' }), price_minor: 100_000_000_001 };
      verify(await api.products.create(body)).isValidationError([fieldError('/price_minor', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
    });

    await test.step('4. POST /products with negative price_minor: 422 invalid on /price_minor', async () => {
      const body = { ...productBody({ categoryId: books.id, name: `Negative ${tag}`, sku: `${tag}-negative`, currency: 'USD' }), price_minor: -1 };
      verify(await api.products.create(body)).isValidationError([fieldError('/price_minor', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
    });

    await test.step('5. POST /products with decimal and text prices: each is 422 wrong type on /price_minor', async () => {
      for (const [label, sku, price] of [['Decimal', 'decimal', 19.99], ['Text', 'text', '1999']] as const) {
        const body = { ...productBody({ categoryId: books.id, name: `${label} ${tag}`, sku: `${tag}-${sku}`, currency: 'USD' }), price_minor: price };
        verify(await api.products.create(body)).isValidationError([fieldError('/price_minor', FIELD_CODE.INVALID, FIELD_DETAIL.WRONG_TYPE)]);
      }
    });

    await test.step('6. POST /products Pen at 199 minor USD with lowercase currency and no stock: 201, USD and null stock', async () => {
      pen = await shop.createProduct({ name: `Pen ${tag}`, sku: `${tag}-pen`, priceMinor: 199, currency: 'usd' });
      expect(pen).toMatchObject({ name: `Pen ${tag}`, price_minor: 199, currency: 'USD', stock: null, category_id: books.id });
    });

    await test.step('7. POST /users and a cart with lowercase usd: both 201; cart currency USD and active', async () => {
      shopper = await shop.createUser({ name: `Money Shopper ${tag}`, email: `${tag}@example.com` });
      expect(shopper).toMatchObject({ name: `Money Shopper ${tag}`, email: `${tag}@example.com`, status: 'active' });

      firstCart = await shop.openCart(shopper.id, 'usd');
      expect(firstCart).toMatchObject({ user_id: shopper.id, currency: 'USD', status: 'active' });
    });

    await test.step('8. Add Free Sticker x3 and Pen x999 to the cart: each line is created with the requested quantity', async () => {
      const freeLine = await api.cartItems.create({ cart_id: firstCart.id, product_id: freeSticker.id, quantity: 3 });
      verify(freeLine).hasStatus(HTTP.CREATED).matchesSchema(cartItemSchema);
      expect(freeLine.body).toMatchObject({ cart_id: firstCart.id, product_id: freeSticker.id, quantity: 3, currency: 'USD' });
      const penLine = await api.cartItems.create({ cart_id: firstCart.id, product_id: pen.id, quantity: 999 });
      verify(penLine).hasStatus(HTTP.CREATED).matchesSchema(cartItemSchema);
      expect(penLine.body).toMatchObject({ cart_id: firstCart.id, product_id: pen.id, quantity: 999, currency: 'USD' });
    });

    await test.step('9. Add an INR product to the USD cart: 422 currency_mismatch on /product_id', async () => {
      rupeeProduct = await shop.createProduct({ categoryId: books.id, name: `Rupee Product ${tag}`, sku: `${tag}-inr`, priceMinor: 50, currency: 'INR' });
      verify(await api.cartItems.create({ cart_id: firstCart.id, product_id: rupeeProduct.id, quantity: 1 }))
        .isValidationError([fieldError('/product_id', FIELD_CODE.CURRENCY_MISMATCH, DETAIL.CURRENCY_MISMATCH)], DETAIL.CURRENCY_MISMATCH);
    });

    await test.step('10. POST /orders for the first cart: 201, USD total_minor 198801', async () => {
      const res = await api.orders.create({ cart_id: firstCart.id });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(orderSchema);
      firstOrder = res.body;
      expect(firstOrder).toMatchObject({ status: 'pending', currency: 'USD', user_id: shopper.id, cart_id: firstCart.id, total_minor: 198_801 });
    });

    await test.step('11. GET /orders/{id}?include=items: exact two snapshots and line totals sum to 198801', async () => {
      const res = await api.orders.get(firstOrder.id, { query: { include: 'items' } });
      verify(res).hasStatus(HTTP.OK).matchesSchema(orderWithItemsSchema);
      const lines = res.body.items as OrderItem[];
      expect(lines).toHaveLength(2);
      expect(lines.map(({ product_id, name, quantity, unit_price_minor, line_total_minor, currency }) => ({ product_id, name, quantity, unit_price_minor, line_total_minor, currency })))
        .toEqual([
          { product_id: freeSticker.id, name: `Free Sticker ${tag}`, quantity: 3, unit_price_minor: 0, line_total_minor: 0, currency: 'USD' },
          { product_id: pen.id, name: `Pen ${tag}`, quantity: 999, unit_price_minor: 199, line_total_minor: 198_801, currency: 'USD' },
        ]);
      expect(lines.reduce((sum, line) => sum + line.line_total_minor, 0)).toBe(firstOrder.total_minor);
    });

    await test.step('12. GET the products after checkout: Free Sticker stock 3 to 0; Pen remains untracked', async () => {
      await shop.expectStock(freeSticker.id, 0);
      await shop.expectStock(pen.id, null);
    });

    await test.step('13. PATCH Pen price to 250 and GET order and order items: placed total and Pen price snapshot stay unchanged', async () => {
      const patched = await api.products.patch(pen.id, { price_minor: 250 });
      verify(patched).hasStatus(HTTP.OK).matchesSchema(productSchema);
      expect(patched.body.price_minor).toBe(250);
      const orderRes = await api.orders.get(firstOrder.id, { query: { include: 'items' } });
      verify(orderRes).hasStatus(HTTP.OK).matchesSchema(orderWithItemsSchema);
      expect(orderRes.body.total_minor).toBe(198_801);
      expect(orderRes.body.items!.find((line) => line.product_id === pen.id)?.unit_price_minor).toBe(199);
      const itemList = await api.orderItems.list({ 'filter[order_id]': firstOrder.id });
      verify(itemList).hasStatus(HTTP.OK).matchesSchema(listOf(orderItemSchema));
      const penSnapshot = itemList.body.data.find((line) => line.product_id === pen.id);
      expect(penSnapshot).toMatchObject({ unit_price_minor: 199, line_total_minor: 198_801, quantity: 999 });
      expect(itemList.body.data.reduce((sum, line) => sum + line.line_total_minor, 0)).toBe(198_801);
    });

    await test.step('14. Create a new USD cart and order Pen x2 at the new price: 201, total_minor 500', async () => {
      const cart = await shop.openCart(shopper.id, 'USD');
      const line = await shop.addLine(cart.id, pen.id, 2);
      expect(line.quantity).toBe(2);
      penOrder = await shop.placeOrder(cart.id);
      expect(penOrder).toMatchObject({ status: 'pending', currency: 'USD', total_minor: 500 });
    });

    await test.step('15. Create a new USD cart and order Gold Bar x1: 201, total_minor maximum; stock becomes 0', async () => {
      const cart = await shop.openCart(shopper.id, 'USD');
      const line = await shop.addLine(cart.id, goldBar.id, 1);
      expect(line.quantity).toBe(1);
      goldOrder = await shop.placeOrder(cart.id);
      expect(goldOrder).toMatchObject({ status: 'pending', currency: 'USD', total_minor: 100_000_000_000 });
      await shop.expectStock(goldBar.id, 0);
    });

    await test.step('16. GET orders sorted by descending total_minor: totals are maximum, 198801, 500', async () => {
      const res = await api.orders.list({ 'filter[user_id]': shopper.id, sort: '-total_minor' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(orderSchema));
      expect(res.body.data.map((order) => order.total_minor)).toEqual([100_000_000_000, 198_801, 500]);
      expect(res.body.data.map((order) => order.id)).toEqual([goldOrder.id, firstOrder.id, penOrder.id]);
    });

    await test.step('17. GET orders sorted by ascending total_minor: totals are 500, 198801, maximum', async () => {
      const res = await api.orders.list({ 'filter[user_id]': shopper.id, sort: 'total_minor' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(orderSchema));
      expect(res.body.data.map((order) => order.total_minor)).toEqual([500, 198_801, 100_000_000_000]);
      expect(res.body.data.map((order) => order.id)).toEqual([penOrder.id, firstOrder.id, goldOrder.id]);
    });

    await test.step('18. GET /products searched by this run tag, filtered to USD and sorted by price_minor: three products in exact order', async () => {
      const res = await api.products.list({ search: tag, 'filter[currency]': 'usd', sort: 'price_minor' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(productSchema));
      expect(res.body.data.map((product) => [product.id, product.name, product.price_minor, product.currency]))
        .toEqual([
          [freeSticker.id, `Free Sticker ${tag}`, 0, 'USD'],
          [pen.id, `Pen ${tag}`, 250, 'USD'],
          [goldBar.id, `Gold Bar ${tag}`, 100_000_000_000, 'USD'],
        ]);
    });

    await test.step('19. PATCH first order paid then refunded: both 200; refund does not restock Free Sticker', async () => {
      const paid = await shop.setOrderStatus(firstOrder.id, 'paid');
      expect(paid.status).toBe('paid');
      const refunded = await shop.setOrderStatus(firstOrder.id, 'refunded');
      expect(refunded.status).toBe('refunded');
      await shop.expectStock(freeSticker.id, 0);
    });

    await test.step('20. PATCH Pen x2 order cancelled: 200; untracked Pen stock remains null', async () => {
      const cancelled = await shop.setOrderStatus(penOrder.id, 'cancelled');
      expect(cancelled.status).toBe('cancelled');
      await shop.expectStock(pen.id, null);
    });

    await test.step('21. PATCH Gold Bar order cancelled: 200; stock is restored from 0 to 1', async () => {
      const cancelled = await shop.setOrderStatus(goldOrder.id, 'cancelled');
      expect(cancelled.status).toBe('cancelled');
      await shop.expectStock(goldBar.id, 1);
    });

    await test.step('22. GET /currencies/USD: 200, code USD and minor_unit 2', async () => {
      const res = await api.currencies.get('USD');
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({ code: 'USD', minor_unit: 2 });
    });
  });
});
