import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, HTTP, TAG } from '../../src/constants';
import type { Post, User } from '../../src/api';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { uniqueTag } from '../../src/utils/random';

const HASH_ETAG = /^W\/"[0-9a-f]{32}"$/;

/**
 * GR-API-017 - Conditional GETs answer 304 only while nothing changed: row validators,
 * identity encoding, include-view and list hash invalidation, and cache response headers.
 * Requirement: GR-REQ-HTTP-03
 */
test.describe('GR-API-017 Conditional GET caching', () => {
  test(`GR-API-017 Conditional validators change when the selected representation changes ${TAG.REGRESSION}`, async ({ api, shop }) => {
    const tag = uniqueTag('grapi017');
    const originalName = `Cache Owner ${tag}`;
    const updatedName = `Cached v2 ${tag}`;
    let user: User;
    let secondUser: User;
    let post: Post;
    let rowEtag = '';
    let listEtag = '';
    let includeEtag = '';

    await test.step('1. POST /users with a unique user: 201 and ETag "1"', async () => {
      const res = await api.users.create({ name: originalName, email: `${tag}-owner@example.com` });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      user = res.body;
      shop.track('users', user.id);
    });

    await test.step('2. GET /users/{id} with default compression: 200, weak ETag W/"1", private no-cache and Vary Authorization', async () => {
      const res = await api.users.get(user.id);
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', 'W/"1"');
      expect(res.headers['cache-control']).toBe('private, no-cache');
      expect(res.headers.vary).toMatch(/(?:^|,\s*)authorization(?:,|$)/i);
      rowEtag = res.headers.etag;
      expect(etagVersion(rowEtag)).toBe(1);
    });

    await test.step('3. GET /users/{id} with Accept-Encoding: identity: 200 and strong ETag "1"', async () => {
      const res = await api.users.get(user.id, { headers: { 'Accept-Encoding': 'identity' } });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', '"1"');
      expect(strongEtag(res.headers.etag)).toBe('"1"');
    });

    await test.step('4. GET with If-None-Match W/"1": 304, empty body and strong ETag "1"', async () => {
      verify(await api.users.get(user.id, { ifNoneMatch: 'W/"1"' }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody().hasHeader('etag', '"1"');
    });

    await test.step('5. GET with If-None-Match "1": 304 and empty body', async () => {
      verify(await api.users.get(user.id, { ifNoneMatch: '"1"' }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('6. PATCH with If-Match "1" and a new name: 200 and version 2', async () => {
      const res = await api.users.patch(user.id, { name: updatedName }, { ifMatch: '"1"' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.name).toBe(updatedName);
      expect(etagVersion(res.headers.etag)).toBe(2);
    });

    await test.step('7. GET with the old If-None-Match W/"1": 200 with the changed name and version 2', async () => {
      const res = await api.users.get(user.id, { ifNoneMatch: rowEtag });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.name).toBe(updatedName);
      expect(etagVersion(res.headers.etag)).toBe(2);
    });

    await test.step('8. POST /posts, then GET the comments include view: 200 and a weak 32-hex hash ETag', async () => {
      const created = await api.posts.create({ user_id: user.id, title: `Cached post ${tag}`, body: `Include cache ${tag}`, status: 'published' });
      verify(created).hasStatus(HTTP.CREATED);
      post = created.body;
      shop.track('posts', post.id);
      const res = await api.posts.get(post.id, { query: { include: 'comments' } });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', HASH_ETAG);
      includeEtag = res.headers.etag;
    });

    await test.step('9. GET the include view with its current If-None-Match: 304 and empty body', async () => {
      verify(await api.posts.get(post.id, { query: { include: 'comments' }, ifNoneMatch: includeEtag }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('10. POST a comment on the post: 201', async () => {
      const res = await api.comments.create({ post_id: post.id, user_id: user.id, body: 'New' });
      verify(res).hasStatus(HTTP.CREATED);
      shop.track('comments', res.body.id);
    });

    await test.step('11. GET the include view with the old hash: 200 with the new comment and changed hash ETag', async () => {
      const res = await api.posts.get(post.id, { query: { include: 'comments' }, ifNoneMatch: includeEtag });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', HASH_ETAG);
      expect(res.headers.etag).not.toBe(includeEtag);
      expect(res.body.comments?.map((comment) => comment.body)).toContain('New');
      includeEtag = res.headers.etag;
    });

    await test.step('12. GET the include view with its updated If-None-Match: 304', async () => {
      verify(await api.posts.get(post.id, { query: { include: 'comments' }, ifNoneMatch: includeEtag }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('13. GET /users?search=<tag>: 200 and a weak 32-hex hash ETag', async () => {
      const res = await api.users.list({ search: tag });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', HASH_ETAG);
      expect(res.body.data.map((row) => row.id)).toContain(user.id);
      listEtag = res.headers.etag;
    });

    await test.step('14. GET the tagged user list with its current If-None-Match: 304 and empty body', async () => {
      verify(await api.users.list({ search: tag }, { ifNoneMatch: listEtag }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('15. POST another tagged user, then GET the list with the old hash: 200 with both users and changed ETag', async () => {
      const created = await api.users.create({ name: `Cache Added ${tag}`, email: `${tag}-added@example.com` });
      verify(created).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      secondUser = created.body;
      shop.track('users', secondUser.id);
      const res = await api.users.list({ search: tag }, { ifNoneMatch: listEtag });
      verify(res).hasStatus(HTTP.OK).hasHeader('etag', HASH_ETAG);
      expect(res.headers.etag).not.toBe(listEtag);
      expect(res.body.data.map((row) => row.id)).toEqual(expect.arrayContaining([user.id, secondUser.id]));
      listEtag = res.headers.etag;
    });

    await test.step('16. PATCH with the list hash as If-Match: 412 precondition_failed', async () => {
      const res = await api.users.patch(user.id, { name: `Invalid ${tag}` }, { ifMatch: strongEtag(listEtag) });
      verify(res).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED);
    });

    await test.step('17. PATCH the user with If-Match "2" and Prefer return=minimal: 204 and ETag "3"', async () => {
      const res = await api.users.patch(user.id, { status: 'inactive' }, { ifMatch: '"2"', prefer: 'return=minimal' });
      verify(res).hasStatus(HTTP.NO_CONTENT).hasNoBody().hasHeader('etag', '"3"');
    });

    await test.step('18. GET with If-None-Match "3": 304 and ETag "3"', async () => {
      verify(await api.users.get(user.id, { ifNoneMatch: '"3"' }))
        .hasStatus(HTTP.NOT_MODIFIED).hasNoBody().hasHeader('etag', '"3"');
    });

    await test.step('19. DELETE the user with If-Match "3": 204', async () => {
      verify(await api.users.remove(user.id, { ifMatch: '"3"' })).hasStatus(HTTP.NO_CONTENT).hasNoBody();
    });

    await test.step('20. GET the deleted user with If-None-Match "3": 404 not_found, never 304', async () => {
      verify(await api.users.get(user.id, { ifNoneMatch: '"3"' }))
        .isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND);
    });
  });
});
