import { expect } from '@playwright/test';
import type { Cart, CartItem, Category, GoRestApi, Order, OrderStatus, Product, User } from '../api';
import { verify } from '../assertions/ApiAssert';
import { BOOKS_SLUG, HTTP } from '../constants';
import { productBody, userBody, type ProductSpec } from '../data/factories';
import { cartItemSchema, cartSchema, orderSchema, productSchema, userSchema } from '../schemas';
import type { ResourceTracker } from '../utils/ResourceTracker';

/**
 * Business-level steps of the shop (users, products, carts, orders) with their success checks.
 * Every row created here is tracked for cleanup. Tests use the raw `api` for the call under test
 * and this service for set-up steps.
 */
export class ShopService {
  private books?: Category;

  constructor(private readonly api: GoRestApi, private readonly tracker: ResourceTracker) {}

  /** The seed category "Books" (looked up once, by slug). */
  async booksCategory(): Promise<Category> {
    if (!this.books) {
      const res = await this.api.categories.list({ 'page[size]': 100 });
      verify(res).hasStatus(HTTP.OK);
      const found = res.body.data.find((c) => c.slug === BOOKS_SLUG);
      expect(found, 'seed category "books" must exist').toBeDefined();
      this.books = found!;
    }
    return this.books;
  }

  async createUser(over: Record<string, unknown> = {}): Promise<User> {
    const res = await this.api.users.create(userBody(over));
    verify(res).hasStatus(HTTP.CREATED).matchesSchema(userSchema);
    this.tracker.track('users', res.body.id);
    return res.body;
  }

  async createProduct(spec: Omit<ProductSpec, 'categoryId'> = {}): Promise<Product> {
    const res = await this.api.products.create(productBody({ categoryId: (await this.booksCategory()).id, ...spec }));
    verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
    this.tracker.track('products', res.body.id);
    return res.body;
  }

  async openCart(userId: string, currency = 'INR'): Promise<Cart> {
    const res = await this.api.carts.create({ user_id: userId, currency });
    verify(res).hasStatus(HTTP.CREATED).matchesSchema(cartSchema);
    this.tracker.track('carts', res.body.id);
    return res.body;
  }

  async addLine(cartId: string, productId: string, quantity?: number): Promise<CartItem> {
    const body: Record<string, unknown> = { cart_id: cartId, product_id: productId };
    if (quantity !== undefined) body.quantity = quantity;
    const res = await this.api.cartItems.create(body);
    verify(res).hasStatus(HTTP.CREATED).matchesSchema(cartItemSchema);
    return res.body;
  }

  async placeOrder(cartId: string): Promise<Order> {
    const res = await this.api.orders.create({ cart_id: cartId });
    verify(res).hasStatus(HTTP.CREATED).matchesSchema(orderSchema);
    return res.body;
  }

  /** Opens a cart for the user, adds the lines and places the order. */
  async buy(userId: string, lines: { productId: string; quantity: number }[], currency = 'INR'): Promise<{ cart: Cart; order: Order }> {
    const cart = await this.openCart(userId, currency);
    for (const l of lines) await this.addLine(cart.id, l.productId, l.quantity);
    return { cart, order: await this.placeOrder(cart.id) };
  }

  async setOrderStatus(orderId: string, status: OrderStatus): Promise<Order> {
    const res = await this.api.orders.patch(orderId, { status });
    verify(res).hasStatus(HTTP.OK).matchesSchema(orderSchema);
    expect(res.body.status).toBe(status);
    return res.body;
  }

  async stockOf(productId: string): Promise<number | null> {
    const res = await this.api.products.get(productId);
    verify(res).hasStatus(HTTP.OK);
    return res.body.stock;
  }

  async expectStock(productId: string, expected: number | null): Promise<void> {
    expect(await this.stockOf(productId), `stock of product ${productId}`).toBe(expected);
  }

  async expectCartStatus(cartId: string, expected: Cart['status']): Promise<void> {
    const res = await this.api.carts.get(cartId);
    verify(res).hasStatus(HTTP.OK);
    expect(res.body.status, `status of cart ${cartId}`).toBe(expected);
  }

  track(kind: Parameters<ResourceTracker['track']>[0], id: string | undefined): void {
    this.tracker.track(kind, id);
  }
}
