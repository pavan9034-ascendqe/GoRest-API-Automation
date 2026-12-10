import { test, expect } from '../../src/fixtures';
import { observed, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { OBSERVED } from '../../src/constants/observations';
import { userSchema } from '../../src/schemas';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { uniqueEmail } from '../../src/utils/random';
import type { Product, User } from '../../src/api';

const VERSION_ETAG = /^(W\/)?"\d+"$/;

/**
 * GR-API-003 - Optimistic concurrency with ETags: conditional reads (If-None-Match -> 304),
 * conditional writes (If-Match -> 412 on a stale or weak ETag), lost-update protection under a real
 * race, Prefer: return=minimal, and ETag changes caused by other writes (an order taking stock).
 * Requirement: GR-REQ-HTTP-01
 */
test.describe('GR-API-003 ETag optimistic concurrency', () => {
  test(`GR-API-003 Stale or weak ETags are refused and exactly one of two racing writers wins ${TAG.CONCURRENCY} ${TAG.REGRESSION}`, async ({ api, shop }) => {
    let user: User;
    let readEtag = '';
    let product: Product;
    const names = { a: 'Writer A', b: 'Writer B' };
    let winner = '';

    await test.step('1. POST /users: 201 with the strong ETag "1"', async () => {
      const res = await api.users.create({ name: 'ETag Owner', email: uniqueEmail('etag') });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      shop.track('users', res.body.id);
      user = res.body;
    });

    await test.step('2. GET /users/{id}: 200, ETag is version 1 (weak form W/"1" through the CDN, or "1")', async () => {
      const res = await api.users.get(user.id);
      verify(res).hasStatus(HTTP.OK).matchesSchema(userSchema).hasHeader('etag', VERSION_ETAG);
      readEtag = res.headers.etag;
      expect(etagVersion(readEtag)).toBe(1);
      observed(OBSERVED.WEAK_ETAG_ON_200);
    });

    await test.step('3. GET with If-None-Match = the ETag exactly as received: 304, no body, ETag "1"', async () => {
      const res = await api.users.get(user.id, { ifNoneMatch: readEtag });
      verify(res).hasStatus(HTTP.NOT_MODIFIED).hasNoBody().hasHeader('etag', '"1"');
    });

    await test.step('4. GET with If-None-Match "999" (another version): 200 with the full user', async () => {
      const res = await api.users.get(user.id, { ifNoneMatch: '"999"' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(userSchema);
    });

    await test.step('5. PATCH with If-Match W/"1" (weak form): 412 precondition_failed "If-Match must be the ETag of the item, as the API sent it."', async () => {
      const res = await api.users.patch(user.id, { name: 'Never saved' }, { ifMatch: 'W/"1"' });
      verify(res).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_WEAK });
    });

    await test.step('6. PATCH with If-Match "1" (strong form = read ETag without W/): 200, name changed, version 2', async () => {
      const res = await api.users.patch(user.id, { name: 'ETag Owner v2' }, { ifMatch: strongEtag(readEtag) });
      verify(res).hasStatus(HTTP.OK).matchesSchema(userSchema);
      expect(res.body.name).toBe('ETag Owner v2');
      expect(etagVersion(res.headers.etag)).toBe(2);
    });

    await test.step('7. PATCH again with the stale If-Match "1": 412 "The item changed since that ETag. Read it again and retry."; the name stays v2', async () => {
      const res = await api.users.patch(user.id, { name: 'Lost update' }, { ifMatch: '"1"' });
      verify(res).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
      expect((await api.users.get(user.id)).body.name).toBe('ETag Owner v2');
    });

    await test.step('8. PATCH status inactive with If-Match "2" and Prefer: return=minimal: 204, no body, ETag "3", Preference-Applied', async () => {
      const res = await api.users.patch(user.id, { status: 'inactive' }, { ifMatch: '"2"', prefer: 'return=minimal' });
      verify(res).hasStatus(HTTP.NO_CONTENT).hasNoBody().hasHeader('etag', '"3"').hasHeader('preference-applied', 'return=minimal');
    });

    await test.step('9. GET /users/{id}: status inactive, version 3', async () => {
      const res = await api.users.get(user.id);
      expect(res.body.status).toBe('inactive');
      expect(etagVersion(res.headers.etag)).toBe(3);
    });

    await test.step('10. GET with If-None-Match "2" (an old version): 200 with the new body, not 304', async () => {
      const res = await api.users.get(user.id, { ifNoneMatch: '"2"' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.status).toBe('inactive');
    });

    await test.step('11. Two PATCHes sent at the same time, both with If-Match "3" (lost-update race): exactly one 200 and one 412', async () => {
      const [ra, rb] = await Promise.all([
        api.users.patch(user.id, { name: names.a }, { ifMatch: '"3"' }),
        api.users.patch(user.id, { name: names.b }, { ifMatch: '"3"' }),
      ]);
      expect([ra.status, rb.status].sort()).toEqual([HTTP.OK, HTTP.PRECONDITION_FAILED]);
      const loser = ra.status === HTTP.OK ? rb : ra;
      verify(loser).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
      winner = ra.status === HTTP.OK ? names.a : names.b;
    });

    await test.step('12. GET /users/{id}: the name is the winner\'s, version 4 (only one write was applied)', async () => {
      const res = await api.users.get(user.id);
      expect(res.body.name).toBe(winner);
      expect(etagVersion(res.headers.etag)).toBe(4);
    });

    await test.step('13. PATCH without If-Match: 200 (the condition is optional), version 5', async () => {
      const res = await api.users.patch(user.id, { status: 'active' });
      verify(res).hasStatus(HTTP.OK);
      expect(etagVersion(res.headers.etag)).toBe(5);
    });

    await test.step('14. DELETE with the stale If-Match "4": 412; the user still exists', async () => {
      verify(await api.users.remove(user.id, { ifMatch: '"4"' })).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
      verify(await api.users.get(user.id)).hasStatus(HTTP.OK);
    });

    await test.step('15. DELETE with If-Match W/"5" (weak form of the current version): 412', async () => {
      verify(await api.users.remove(user.id, { ifMatch: 'W/"5"' })).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_WEAK });
    });

    await test.step('16. DELETE with If-Match "5": 204', async () => {
      verify(await api.users.remove(user.id, { ifMatch: '"5"' })).hasStatus(HTTP.NO_CONTENT).hasNoBody();
    });

    await test.step('17. GET and PATCH the deleted user: 404 not_found', async () => {
      verify(await api.users.get(user.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
      verify(await api.users.patch(user.id, { name: 'Ghost' }, { ifMatch: '"5"' })).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
    });

    await test.step('18. POST /products with stock 4: 201, ETag "1"', async () => {
      const res = await api.products.create({ category_id: (await shop.booksCategory()).id, sku: `ETAG-${user.id.slice(-8)}`.toUpperCase(), name: 'ETag Lamp', price_minor: 1500, currency: 'INR', stock: 4 });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      shop.track('products', res.body.id);
      product = res.body;
    });

    await test.step('19. GET /products/{id}?include=category: the ETag is a weak hash, not a version (it cannot be used for If-Match)', async () => {
      const res = await api.products.get(product.id, { query: { include: 'category' } });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', /^W\/"[0-9a-f]{16,}"$/);
      const viaHash = await api.products.patch(product.id, { stock: 9 }, { ifMatch: strongEtag(res.headers.etag) });
      verify(viaHash).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED);
    });

    await test.step('20. Another writer changes the product: a shopper orders 1 unit (stock 4 -> 3)', async () => {
      const buyer = await shop.createUser({ name: 'ETag Buyer' });
      await shop.buy(buyer.id, [{ productId: product.id, quantity: 1 }]);
      await shop.expectStock(product.id, 3);
    });

    await test.step('21. PATCH the product with If-Match "1" (read before the order): 412 - placing an order bumped the version', async () => {
      verify(await api.products.patch(product.id, { stock: 50 }, { ifMatch: '"1"' })).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
      const res = await api.products.get(product.id);
      expect(etagVersion(res.headers.etag)).toBe(2);
      verify(await api.products.patch(product.id, { stock: 50 }, { ifMatch: strongEtag(res.headers.etag) })).hasStatus(HTTP.OK);
    });
  });
});
