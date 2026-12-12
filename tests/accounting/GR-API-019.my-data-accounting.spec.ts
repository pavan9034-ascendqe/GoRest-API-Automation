import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, HTTP, TAG } from '../../src/constants';
import { accessTokenCreatedSchema } from '../../src/schemas';
import type { MyData } from '../../src/api';
import { newKey, uniqueEmail, uniqueTag } from '../../src/utils/random';

/**
 * GR-API-019 - Account counts track creates and deletes while ordered history is permanent.
 * Requirement: GR-REQ-ACC-01
 */
test.describe('GR-API-019 My-data accounting', () => {
  test(`GR-API-019 My-data counts follow every create and delete, and orders are never freed @agent ${TAG.REGRESSION}`, async ({ api, shop, tracker }) => {
    const tag = uniqueTag('acc').toLowerCase();
    const baselineResponse = await api.myData.get();
    verify(baselineResponse).hasStatus(HTTP.OK);
    const baseline: MyData = structuredClone(baselineResponse.body);
    const resourceNames = Object.keys(baseline.resources).sort();

    const assertSnapshot = async (deltas: Record<string, number> = {}) => {
      const response = await api.myData.get();
      verify(response).hasStatus(HTTP.OK);
      expect(Object.keys(response.body.resources).sort()).toEqual(resourceNames);
      for (const name of resourceNames) {
        const initial = baseline.resources[name];
        const current = response.body.resources[name];
        expect(current.cap, `${name} cap remains fixed`).toBe(initial.cap);
        expect(current.count, `${name} count`).toBe(initial.count + (deltas[name] ?? 0));
      }
      return response.body;
    };

    const delta = (resource: string, amount: number): Record<string, number> => ({ [resource]: amount });
    const combined = (...parts: Record<string, number>[]): Record<string, number> => parts.reduce((all, part) => {
      for (const [name, amount] of Object.entries(part)) all[name] = (all[name] ?? 0) + amount;
      return all;
    }, {} as Record<string, number>);

    let ownerId = '';
    let otherUserId = '';
    let postId = '';
    let commentId = '';
    let taskId = '';
    let productOneId = '';
    let productOneSku = '';
    let productTwoId = '';
    let orderedCartId = '';
    let orderId = '';
    let tokenId = '';
    let idempotentUserId = '';
    const idempotencyKey = newKey();
    const idempotentBody = { name: `idem-${tag}`, email: uniqueEmail(`idem-${tag}`) };

    await test.step('1. Record the current count and fixed-cap baseline', async () => {
      await assertSnapshot();
    });

    await test.step('2. Invalid POST /users {} returns validation error and changes no counts', async () => {
      const response = await api.users.create({});
      verify(response).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED);
      await assertSnapshot();
    });

    await test.step('3. Repeat POST /users with the same Idempotency-Key: one user is created', async () => {
      const first = await api.users.create(idempotentBody, { idempotencyKey });
      verify(first).hasStatus(HTTP.CREATED).lacksHeader('idempotent-replayed');
      shop.track('users', first.body.id);
      const replay = await api.users.create(idempotentBody, { idempotencyKey });
      verify(replay).hasStatus(HTTP.CREATED).hasHeader('idempotent-replayed', 'true');
      expect(replay.body.id).toBe(first.body.id);
      idempotentUserId = first.body.id;
      await assertSnapshot(delta('users', 1));
      const matches = await api.users.list({ 'filter[email]': idempotentBody.email });
      verify(matches).hasStatus(HTTP.OK);
      expect(matches.body.data.map((user) => user.id)).toEqual([idempotentUserId]);
    });

    await test.step('4. Create two users, a post with a comment, and a task', async () => {
      const owner = await shop.createUser({ name: `owner-${tag}`, email: uniqueEmail(`owner-${tag}`) });
      ownerId = owner.id;
      const other = await shop.createUser({ name: `other-${tag}`, email: uniqueEmail(`other-${tag}`) });
      otherUserId = other.id;
      const post = await api.posts.create({ user_id: owner.id, title: `post-${tag}`, body: `body-${tag}`, status: 'published' });
      verify(post).hasStatus(HTTP.CREATED);
      postId = post.body.id;
      shop.track('posts', postId);
      const comment = await api.comments.create({ post_id: postId, user_id: other.id, body: `comment-${tag}` });
      verify(comment).hasStatus(HTTP.CREATED);
      commentId = comment.body.id;
      shop.track('comments', commentId);
      const task = await api.tasks.create({ title: `task-${tag}`, user_id: owner.id, priority: 'high' });
      verify(task).hasStatus(HTTP.CREATED);
      taskId = task.body.id;
      shop.track('tasks', taskId);
      await assertSnapshot(combined(delta('users', 3), delta('posts', 1), delta('comments', 1), delta('tasks', 1)));
    });

    await test.step('5. Create two products and an ordered cart with two lines', async () => {
      const productOne = await shop.createProduct({ name: `product-a-${tag}`, priceMinor: 12345, stock: 5 });
      productOneId = productOne.id;
      productOneSku = productOne.sku;
      const productTwo = await shop.createProduct({ name: `product-b-${tag}`, priceMinor: 23456, stock: 5 });
      productTwoId = productTwo.id;
      const cart = await shop.openCart(ownerId);
      orderedCartId = cart.id;
      await shop.addLine(cart.id, productOne.id, 1);
      await shop.addLine(cart.id, productTwo.id, 1);
      const order = await shop.placeOrder(cart.id);
      orderId = order.id;
      await assertSnapshot(combined(delta('users', 3), delta('posts', 1), delta('comments', 1), delta('tasks', 1), delta('products', 2), delta('carts', 1), delta('cart_items', 2), delta('orders', 1), delta('order_items', 2)));
    });

    await test.step('6. Create an access token and confirm its count increases once', async () => {
      const response = await api.accessTokens.create({ label: `acc-${tag}`, scopes: ['users:read'] });
      verify(response).hasStatus(HTTP.CREATED).matchesSchema(accessTokenCreatedSchema);
      tokenId = response.body.id;
      tracker.trackToken(tokenId);
      await assertSnapshot(combined(delta('users', 3), delta('posts', 1), delta('comments', 1), delta('tasks', 1), delta('products', 2), delta('carts', 1), delta('cart_items', 2), delta('orders', 1), delta('order_items', 2), delta('access_tokens', 1)));
    });

    await test.step('7. Delete the comment and post; their counts return to baseline', async () => {
      verify(await api.comments.remove(commentId)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.posts.remove(postId)).hasStatus(HTTP.NO_CONTENT);
      await assertSnapshot(combined(delta('users', 3), delta('tasks', 1), delta('products', 2), delta('carts', 1), delta('cart_items', 2), delta('orders', 1), delta('order_items', 2), delta('access_tokens', 1)));
    });

    await test.step('8. Delete the ordered cart and one ordered product; order counts remain', async () => {
      verify(await api.carts.remove(orderedCartId)).hasStatus(HTTP.NO_CONTENT);
      shop.track('carts', orderedCartId);
      verify(await api.products.remove(productOneId)).hasStatus(HTTP.NO_CONTENT);
      shop.track('products', productOneId);
      await assertSnapshot(combined(delta('users', 3), delta('tasks', 1), delta('products', 1), delta('orders', 1), delta('order_items', 2), delta('access_tokens', 1)));
      const order = await api.orders.get(orderId, { query: { include: 'items' } });
      verify(order).hasStatus(HTTP.OK);
      expect(order.body.items).toHaveLength(2);
      expect(order.body.items?.find((item) => item.sku === productOneSku)?.product_id).toBeNull();
    });

    await test.step('9. Deleting the order returns 405 method_not_allowed and does not free order slots', async () => {
      verify(await api.orders.remove(orderId)).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED);
      await assertSnapshot(combined(delta('users', 3), delta('tasks', 1), delta('products', 1), delta('orders', 1), delta('order_items', 2), delta('access_tokens', 1)));
    });

    await test.step('10. Delete the order owner; user and ordered cart counts fall but order history remains', async () => {
      verify(await api.users.remove(ownerId)).hasStatus(HTTP.NO_CONTENT);
      await assertSnapshot(combined(delta('users', 2), delta('tasks', 1), delta('products', 1), delta('orders', 1), delta('order_items', 2), delta('access_tokens', 1)));
      verify(await api.orders.get(orderId)).hasStatus(HTTP.OK);
    });

    await test.step('11. Revoke the created token and delete the task and remaining test-created rows', async () => {
      verify(await api.accessTokens.revoke(tokenId)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.tasks.remove(taskId)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.products.remove(productTwoId)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.users.remove(otherUserId)).hasStatus(HTTP.NO_CONTENT);
      verify(await api.users.remove(idempotentUserId)).hasStatus(HTTP.NO_CONTENT);
      await assertSnapshot(combined(delta('orders', 1), delta('order_items', 2)));
    });
  });
});
