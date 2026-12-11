import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { Auth } from '../../src/auth/Auth';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import type { AccessToken, AccessTokenCreated, Problem } from '../../src/api';
import { randomUuid, uniqueEmail, uniqueTag } from '../../src/utils/random';

/** GR-API-018 - Operational request IDs, rate limits, token scopes, anonymous access and HTTP echo. */
test.describe('GR-API-018 Operational headers and anonymous access', () => {
  test(`GR-API-018 Every answer carries a unique request id and accurate rate-limit headers ${TAG.SECURITY} ${TAG.REGRESSION}`, async ({ api, anon, tracker }) => {
    const tag = uniqueTag('ops');
    let primary: AccessToken;
    let missingUserId = '';
    let notFoundRequestId = '';
    let validationRequestId = '';
    let scopedToken: AccessTokenCreated;
    let scopedApi: typeof api;

    await test.step('1. Read the primary token rate_limit', async () => {
      const res = await api.accessTokens.list();
      verify(res).hasStatus(HTTP.OK);
      primary = res.body.data.find((token) => token.is_primary)!;
      expect(primary).toBeDefined();
      expect(Number.isInteger(primary.rate_limit)).toBe(true);
    });

    await test.step('2. GET /users with the token and verify the token rate-limit headers', async () => {
      const res = await api.users.list({ 'page[size]': 1 });
      verify(res).hasStatus(HTTP.OK)
        .hasHeader('ratelimit-policy', `"token";q=${primary.rate_limit};w=60`)
        .hasHeader('ratelimit', /^"token";r=\d+;t=\d+$/);
      const match = res.headers.ratelimit.match(/^"token";r=(\d+);t=(\d+)$/)!;
      expect(Number(match[1])).toBeLessThan(primary.rate_limit);
      expect(Number(match[2])).toBeGreaterThanOrEqual(1);
    });

    await test.step('3. Send five sequential /http/uuid requests and verify every token rate-limit value', async () => {
      for (let i = 0; i < 5; i++) {
        const res = await api.tools.uuid();
        verify(res).hasStatus(HTTP.OK).hasHeader('ratelimit', /^"token";r=\d+;t=\d+$/);
        const match = res.headers.ratelimit.match(/^"token";r=(\d+);t=(\d+)$/)!;
        expect(Number(match[1])).toBeGreaterThanOrEqual(0);
        expect(Number(match[1])).toBeLessThan(primary.rate_limit);
        expect(Number(match[2])).toBeGreaterThanOrEqual(1);
        expect(Number(match[2])).toBeLessThanOrEqual(60);
      }
    });

    await test.step('4. Collect ten responses and verify all X-Request-Id values are distinct UUIDs', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 10; i++) {
        const res = await api.tools.uuid();
        verify(res).hasStatus(HTTP.OK).hasHeader('x-request-id');
        ids.push(res.headers['x-request-id']);
      }
      expect(ids.every((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))).toBe(true);
      expect(new Set(ids).size).toBe(10);
    });

    await test.step('5. Verify two /http/uuid values are UUIDv7 and strictly increasing', async () => {
      const first = await api.tools.uuid();
      verify(first).hasStatus(HTTP.OK);
      const second = await api.tools.uuid();
      verify(second).hasStatus(HTTP.OK);
      expect(first.body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(second.body.uuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      expect(second.body.uuid > first.body.uuid).toBe(true);
    });

    await test.step('6. Verify a 404 Problem matches X-Request-Id and carries rate-limit headers', async () => {
      const res = await api.users.get(randomUuid());
      verify(res).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND })
        .hasHeader('x-request-id').hasHeader('ratelimit-policy').hasHeader('ratelimit');
      notFoundRequestId = (res.body as unknown as Problem).request_id;
    });

    await test.step('7. Verify a 422 Problem matches a distinct X-Request-Id', async () => {
      const res = await api.users.create({});
      verify(res).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED)
        .hasHeader('ratelimit-policy').hasHeader('ratelimit');
      validationRequestId = (res.body as unknown as Problem).request_id;
      expect(validationRequestId).not.toBe(notFoundRequestId);
    });

    await test.step('8. Anonymous GET /users returns read-only data under the IP policy', async () => {
      const res = await anon.users.list({ 'page[size]': 5 });
      verify(res).hasStatus(HTTP.OK).hasHeader('ratelimit-policy', '"ip";q=120;w=60');
      expect(res.body.data.every((user) => user.read_only)).toBe(true);
    });

    await test.step('9. Anonymous GET /products returns only read-only products', async () => {
      const res = await anon.products.list({ 'page[size]': 5 });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.every((product) => product.read_only)).toBe(true);
    });

    await test.step('10. An anonymous caller cannot read a user owned by this token', async () => {
      const created = await api.users.create({ name: `Ops ${tag}`, email: uniqueEmail('ops') });
      verify(created).hasStatus(HTTP.CREATED);
      missingUserId = created.body.id;
      tracker.track('users', missingUserId);
      verify(await anon.users.get(missingUserId)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('11. Anonymous POST /users is rejected with the Bearer challenge', async () => {
      verify(await anon.users.create({})).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.NEEDS_TOKEN })
        .hasHeader('www-authenticate', 'Bearer');
    });

    await test.step('12. Authorization: Basic abc is rejected as unauthorized', async () => {
      verify(await api.as(Auth.raw('Basic abc')).users.list()).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED);
    });

    await test.step('13. An unknown Bearer token is rejected under the IP rate-limit policy', async () => {
      verify(await api.as(Auth.bearer(`x-${tag}-unknown`)).users.list())
        .isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN })
        .hasHeader('www-authenticate', 'Bearer error="invalid_token"')
        .hasHeader('ratelimit-policy', '"ip";q=120;w=60');
    });

    await test.step('14. Create a users:read scoped token with the primary rate limit', async () => {
      const res = await api.accessTokens.create({ label: `ops-${tag}`, scopes: ['users:read'] });
      verify(res).hasStatus(HTTP.CREATED);
      scopedToken = res.body;
      tracker.trackToken(scopedToken.id);
      expect(scopedToken.rate_limit).toBe(primary.rate_limit);
      scopedApi = api.as(Auth.bearer(scopedToken.value));
    });

    await test.step('15. The scoped token receives the matching token rate-limit policy', async () => {
      verify(await scopedApi.users.list({ 'page[size]': 1 })).hasStatus(HTTP.OK)
        .hasHeader('ratelimit-policy', `"token";q=${primary.rate_limit};w=60`);
    });

    await test.step('16. The scoped token cannot create a user without users:write', async () => {
      verify(await scopedApi.users.create({ name: `Denied ${tag}`, email: uniqueEmail('denied') }))
        .isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.lacksScope('users:write') })
        .hasHeader('www-authenticate', 'Bearer error="insufficient_scope", scope="users:write"');
    });

    await test.step('17. The scoped token cannot read orders without orders:read', async () => {
      verify(await scopedApi.orders.list()).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.lacksScope('orders:read') });
    });

    await test.step('18. Revoke the scoped token and verify it is no longer accepted', async () => {
      verify(await api.accessTokens.revoke(scopedToken.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await scopedApi.users.list()).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN });
    });

    await test.step('19. GET /http/headers does not echo the Authorization header', async () => {
      const res = await api.raw.send<Record<string, unknown>>('GET', '/http/headers');
      verify(res).hasStatus(HTTP.OK);
      const echoed = res.body.headers as Record<string, unknown>;
      expect(Object.keys(echoed).map((name) => name.toLowerCase())).not.toContain('authorization');
    });

    await test.step('20. POST /http/echo preserves duplicate query values and the JSON body text', async () => {
      const body = { ping: tag };
      const res = await api.raw.send<Record<string, unknown>>('POST', '/http/echo?a=1&a=2', { body: { json: body } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body).toMatchObject({
        method: 'POST',
        path: '/public/v3/http/echo',
        query: { a: ['1', '2'] },
        body: JSON.stringify(body),
        body_encoding: 'text',
      });
    });
  });
});
