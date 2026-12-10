import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import { cartSchema } from '../../src/schemas';
import { randomUuid } from '../../src/utils/random';
import type { Cart, CartItem, Product, User } from '../../src/api';

/**
 * GR-API-006 - Cart rules: one active cart per user, a fixed currency, one line per product,
 * quantity 1..999 (integers only), changes only while active, abandoned <-> active, ordered is final,
 * an empty cart cannot be ordered.
 * Requirement: GR-REQ-CART-01
 */
test.describe('GR-API-006 Cart rules', () => {
  test(`GR-API-006 Carts enforce one active cart, one currency, one line per product and quantity limits ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    let owner: User;
    let inr1: Product;
    let inr2: Product;
    let usd: Product;
    let cart: Cart;
    let line: CartItem;
    let second: Cart;

    await test.step('1. Set up: a user, two INR products (stock 1 and untracked) and one USD product', async () => {
      owner = await shop.createUser({ name: 'Cart Rules Owner' });
      inr1 = await shop.createProduct({ name: 'Rare Pen', priceMinor: 5000, stock: 1 });
      inr2 = await shop.createProduct({ name: 'Plain Pencil', priceMinor: 100 });
      usd = await shop.createProduct({ name: 'Imported Pen', priceMinor: 300, currency: 'USD', stock: 10 });
    });

    await test.step('2. POST /carts in INR: 201 active', async () => {
      cart = await shop.openCart(owner.id, 'INR');
    });

    await test.step('3. POST /carts again for the same user: 409 "This user already has an active cart..."', async () => {
      verify(await api.carts.create({ user_id: owner.id, currency: 'INR' })).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.ACTIVE_CART });
    });

    await test.step('4. POST /carts with currency "XYZ" for a second user with no cart: 422 not_found on /currency "There is no such currency."', async () => {
      // The active-cart check (409) runs before field validation, so the owner (who has a cart) cannot be used here.
      const noCartUser = await shop.createUser({ name: 'Cart Rules No Cart' });
      verify(await api.carts.create({ user_id: noCartUser.id, currency: 'XYZ' }))
        .isValidationError([fieldError('/currency', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('currency'))], DETAIL.MISSING_REF);
    });

    await test.step('5. POST /carts for a user that does not exist: 422 not_found on /user_id "There is no such user."', async () => {
      verify(await api.carts.create({ user_id: randomUuid(), currency: 'INR' }))
        .isValidationError([fieldError('/user_id', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('user'))], DETAIL.MISSING_REF);
    });

    await test.step('6. Add the USD product to the INR cart: 422 currency_mismatch on /product_id', async () => {
      verify(await api.cartItems.create({ cart_id: cart.id, product_id: usd.id, quantity: 1 }))
        .isValidationError([fieldError('/product_id', FIELD_CODE.CURRENCY_MISMATCH, DETAIL.CURRENCY_MISMATCH)], DETAIL.CURRENCY_MISMATCH);
    });

    await test.step('7. Add "Rare Pen" x5 while only 1 is in stock: 201 (stock is checked only when ordering)', async () => {
      line = await shop.addLine(cart.id, inr1.id, 5);
      expect(line.quantity).toBe(5);
    });

    await test.step('8. Add "Rare Pen" again: 409 "This product is already in the cart..."', async () => {
      verify(await api.cartItems.create({ cart_id: cart.id, product_id: inr1.id, quantity: 1 })).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.IN_CART });
    });

    await test.step('9. Quantity matrix on POST /cart-items: 0, -1 and 1000 -> 422 "is not valid"; 1.5 and "2" -> 422 "has the wrong type"', async () => {
      for (const quantity of [0, -1, 1000]) {
        verify(await api.cartItems.create({ cart_id: cart.id, product_id: inr2.id, quantity })).isValidationError([fieldError('/quantity', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
      }
      for (const quantity of [1.5, '2']) {
        verify(await api.cartItems.create({ cart_id: cart.id, product_id: inr2.id, quantity })).isValidationError([fieldError('/quantity', FIELD_CODE.INVALID, FIELD_DETAIL.WRONG_TYPE)]);
      }
    });

    await test.step('10. Add "Plain Pencil" x999 (the maximum): 201', async () => {
      expect((await shop.addLine(cart.id, inr2.id, 999)).quantity).toBe(999);
    });

    await test.step('11. PATCH the Rare Pen line to quantity 0: 422 "is not valid"; the line keeps 5', async () => {
      verify(await api.cartItems.patch(line.id, { quantity: 0 })).isValidationError([fieldError('/quantity', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
      expect((await api.cartItems.get(line.id)).body.quantity).toBe(5);
    });

    await test.step('12. POST /orders: 422 out_of_stock "Only 1 of <sku> left."; nothing is ordered, the cart stays active', async () => {
      const detail = DETAIL.outOfStock(1, inr1.sku);
      verify(await api.orders.create({ cart_id: cart.id })).isValidationError([fieldError('/cart_id', FIELD_CODE.OUT_OF_STOCK, detail)], detail);
      await shop.expectCartStatus(cart.id, 'active');
      await shop.expectStock(inr2.id, null);
    });

    await test.step('13. DELETE the Rare Pen line: 204; GET it: 404', async () => {
      verify(await api.cartItems.remove(line.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.cartItems.get(line.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
    });

    await test.step('14. PATCH the cart to "abandoned": 200 abandoned', async () => {
      const res = await api.carts.patch(cart.id, { status: 'abandoned' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(cartSchema);
      expect(res.body.status).toBe('abandoned');
    });

    await test.step('15. Add a line to the abandoned cart: 422 cart_not_active; order it: 422 cart_not_active', async () => {
      const expected = [fieldError('/cart_id', FIELD_CODE.CART_NOT_ACTIVE, DETAIL.CART_NOT_ACTIVE)];
      verify(await api.cartItems.create({ cart_id: cart.id, product_id: inr1.id, quantity: 1 })).isValidationError(expected);
      verify(await api.orders.create({ cart_id: cart.id })).isValidationError(expected);
    });

    await test.step('16. POST /carts for the same user while the old cart is abandoned: 201 (an abandoned cart does not block)', async () => {
      second = await shop.openCart(owner.id, 'INR');
    });

    await test.step('17. The abandoned cart does not block the new one: add "Rare Pen" x1 to the new cart: 201', async () => {
      const added = await shop.addLine(second.id, inr1.id, 1);
      verify(await api.cartItems.remove(added.id)).hasStatus(HTTP.NO_CONTENT);
    });

    await test.step('18. PATCH a cart status to "ordered": 422 "is not one of the allowed values" (only an order sets it)', async () => {
      verify(await api.carts.patch(second.id, { status: 'ordered' })).isValidationError([fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM)]);
    });

    await test.step('19. POST /orders for the new, empty cart: 422 cart_empty "The cart has no lines."', async () => {
      verify(await api.orders.create({ cart_id: second.id })).isValidationError([fieldError('/cart_id', FIELD_CODE.CART_EMPTY, DETAIL.CART_EMPTY)], DETAIL.CART_EMPTY);
    });

    await test.step('20. DELETE the new cart: 204; PATCH the old cart back to "active": 200 with its Pencil line kept', async () => {
      verify(await api.carts.remove(second.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.carts.patch(cart.id, { status: 'active' })).hasStatus(HTTP.OK);
      const res = await api.carts.get(cart.id, { query: { include: 'items' } });
      expect(res.body.items!.map((i) => [i.product_id, i.quantity])).toEqual([[inr2.id, 999]]);
    });

    await test.step('21. Order the reactivated cart: 201, total 99900 (999 x 100); PATCH the ordered cart to "abandoned": 422 final', async () => {
      const order = await shop.placeOrder(cart.id);
      expect(order.total_minor).toBe(99_900);
      verify(await api.carts.patch(cart.id, { status: 'abandoned' })).isValidationError([fieldError('/status', FIELD_CODE.FINAL, DETAIL.CART_FINAL)], DETAIL.CART_FINAL);
    });
  });
});
