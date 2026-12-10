import { test, expect } from '../../src/fixtures';
import { fieldError, observed, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, HTTP, TAG } from '../../src/constants';
import { OBSERVED } from '../../src/constants/observations';
import { orderWithItemsSchema } from '../../src/schemas';
import type { Cart, Comment, Order, Post, Product, Task, User } from '../../src/api';

/**
 * GR-API-007 - Referential integrity when rows are deleted:
 *  - a product: its cart lines disappear, order lines keep sku/name/prices with product_id null;
 *  - a post: its comments are deleted;
 *  - a user: their posts (with comments) and carts are deleted; their tasks, comments elsewhere and
 *    orders stay with user_id null (orders also lose cart_id).
 * Orders are history: they are never deleted and their totals never change.
 * Requirement: GR-REQ-DATA-01
 */
test.describe('GR-API-007 Delete cascades', () => {
  test(`GR-API-007 Deleting products, posts and users keeps orders intact and leaves no orphans ${TAG.REGRESSION}`, async ({ api, shop }) => {
    let author: User;
    let reader: User;
    let other: User;
    let post: Post;
    let readerComment: Comment;
    let authorComment: Comment;
    let task: Task;
    let kept: Product;
    let dropped: Product;
    let orderedCart: Cart;
    let order: Order;
    let openCart: Cart;
    let droppedLineId = '';

    await test.step('1. Create users Author, Reader and Other: 201 each', async () => {
      author = await shop.createUser({ name: 'Cascade Author' });
      reader = await shop.createUser({ name: 'Cascade Reader' });
      other = await shop.createUser({ name: 'Cascade Other' });
    });

    await test.step('2. Author writes a post; Reader and Author comment on it: 201 each', async () => {
      const p = await api.posts.create({ user_id: author.id, title: 'Cascade post', body: 'Delete me later', status: 'published' });
      verify(p).hasStatus(HTTP.CREATED);
      post = p.body;
      shop.track('posts', post.id);
      const c1 = await api.comments.create({ post_id: post.id, user_id: reader.id, body: 'Reader comment' });
      const c2 = await api.comments.create({ post_id: post.id, user_id: author.id, body: 'Author reply' });
      verify(c1).hasStatus(HTTP.CREATED);
      verify(c2).hasStatus(HTTP.CREATED);
      [readerComment, authorComment] = [c1.body, c2.body];
    });

    await test.step('3. Author gets a task: 201', async () => {
      const res = await api.tasks.create({ title: 'Cascade task', user_id: author.id, priority: 'high' });
      verify(res).hasStatus(HTTP.CREATED);
      task = res.body;
      shop.track('tasks', task.id);
    });

    await test.step('4. Products "Kept Book" (price 40000, stock 5) and "Dropped Book" (price 7500, stock 5): 201 each', async () => {
      kept = await shop.createProduct({ name: 'Kept Book', priceMinor: 40000, stock: 5 });
      dropped = await shop.createProduct({ name: 'Dropped Book', priceMinor: 7500, stock: 5 });
    });

    await test.step('5. Author orders 1 Kept Book + 2 Dropped Books: 201, total 55000', async () => {
      ({ cart: orderedCart, order } = await shop.buy(author.id, [{ productId: kept.id, quantity: 1 }, { productId: dropped.id, quantity: 2 }]));
      expect(order.total_minor).toBe(55000);
    });

    await test.step('6. Author opens a second cart with both products (active): 201', async () => {
      openCart = await shop.openCart(author.id);
      await shop.addLine(openCart.id, kept.id, 1);
      droppedLineId = (await shop.addLine(openCart.id, dropped.id, 1)).id;
    });

    await test.step('7. DELETE "Dropped Book": 204', async () => {
      verify(await api.products.remove(dropped.id)).hasStatus(HTTP.NO_CONTENT);
    });

    await test.step('8. Its line in the active cart is gone: GET the line 404; the cart lists only Kept Book', async () => {
      observed(OBSERVED.CASCADE_PRODUCT);
      verify(await api.cartItems.get(droppedLineId)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
      const res = await api.carts.get(openCart.id, { query: { include: 'items' } });
      expect(res.body.items!.map((i) => i.product_id)).toEqual([kept.id]);
    });

    await test.step('9. The placed order is unchanged: total 55000, the Dropped Book line keeps sku, name and prices, product_id null', async () => {
      const res = await api.orders.get(order.id, { query: { include: 'items' } });
      verify(res).hasStatus(HTTP.OK).matchesSchema(orderWithItemsSchema);
      expect(res.body.total_minor).toBe(55000);
      const line = res.body.items!.find((l) => l.sku === dropped.sku)!;
      expect(line).toMatchObject({ product_id: null, name: 'Dropped Book', quantity: 2, unit_price_minor: 7500, line_total_minor: 15000 });
      expect(res.body.items!.find((l) => l.sku === kept.sku)!.product_id).toBe(kept.id);
    });

    await test.step('10. DELETE "Kept Book" too: 204; the active cart is now empty and ordering it gives 422 cart_empty', async () => {
      verify(await api.products.remove(kept.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.orders.create({ cart_id: openCart.id })).isValidationError([fieldError('/cart_id', FIELD_CODE.CART_EMPTY, DETAIL.CART_EMPTY)]);
    });

    await test.step('11. GET /order-items?filter[order_id]={order}: both lines still there, both product_id null', async () => {
      const res = await api.orderItems.list({ 'filter[order_id]': order.id });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((l) => l.product_id)).toEqual([null, null]);
    });

    await test.step('12. DELETE user Reader: 204', async () => {
      verify(await api.users.remove(reader.id)).hasStatus(HTTP.NO_CONTENT);
    });

    await test.step('13. Reader\'s comment on Author\'s post stays, with user_id null', async () => {
      const res = await api.comments.get(readerComment.id);
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({ body: 'Reader comment', user_id: null, post_id: post.id });
    });

    await test.step('14. DELETE user Author: 204', async () => {
      verify(await api.users.remove(author.id)).hasStatus(HTTP.NO_CONTENT);
      observed(OBSERVED.CASCADE_USER);
    });

    await test.step('15. GET Author\'s post: 404 not_found (deleted with the author)', async () => {
      verify(await api.posts.get(post.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('16. Both comments on that post are deleted with it: GET each 404', async () => {
      for (const c of [readerComment, authorComment]) verify(await api.comments.get(c.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
    });

    await test.step('17. Author\'s task stays, with user_id null and its other fields unchanged', async () => {
      const res = await api.tasks.get(task.id);
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({ title: 'Cascade task', priority: 'high', user_id: null });
    });

    await test.step('18. Both of Author\'s carts are deleted (the ordered one and the active one): GET each 404', async () => {
      for (const c of [orderedCart, openCart]) verify(await api.carts.get(c.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
    });

    await test.step('19. The order stays: status pending, total 55000, user_id null and cart_id null', async () => {
      const res = await api.orders.get(order.id);
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({ status: 'pending', total_minor: 55000, user_id: null, cart_id: null });
    });

    await test.step('20. GET /orders?filter[user_id]={Author}: empty list (the order is no longer linked to the deleted user)', async () => {
      const res = await api.orders.list({ 'filter[user_id]': author.id });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data).toEqual([]);
    });

    await test.step('21. The orphaned order can still move: PATCH status cancelled: 200 (stock cannot go back to deleted products)', async () => {
      await shop.setOrderStatus(order.id, 'cancelled');
    });

    await test.step('22. DELETE a post directly: Other writes a post with a comment, DELETE the post: 204, the comment 404, Other still 200', async () => {
      const p = await api.posts.create({ user_id: other.id, title: 'Short-lived', body: 'x' });
      const c = await api.comments.create({ post_id: p.body.id, user_id: other.id, body: 'Gone with the post' });
      verify(c).hasStatus(HTTP.CREATED);
      verify(await api.posts.remove(p.body.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.comments.get(c.body.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
      verify(await api.users.get(other.id)).hasStatus(HTTP.OK);
    });
  });
});
