import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { Auth } from '../../src/auth/Auth';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { accessTokenCreatedSchema, accessTokenSchema, listOf } from '../../src/schemas';
import { uniqueEmail, uniqueTag } from '../../src/utils/random';
import type { AccessToken, AccessTokenCreated, GoRestApi } from '../../src/api';

/**
 * GR-API-009 - Scoped access tokens: least privilege (each call needs <resource>:read or :write),
 * a token can only hand out scopes it holds, the token value is shown once, revoking a token also
 * revokes the tokens it made, and the primary token is never touched by this test.
 * Requirement: GR-REQ-SEC-01
 */
test.describe('GR-API-009 Scoped access tokens', () => {
  test(`GR-API-009 Scopes are enforced per call and revocation cascades to child tokens ${TAG.SECURITY} ${TAG.REGRESSION}`, async ({ api, shop, tracker }) => {
    const tag = uniqueTag('tok');
    let primary: AccessToken;
    let ro: AccessTokenCreated;
    let rw: AccessTokenCreated;
    let child: AccessTokenCreated;
    let roApi: GoRestApi;
    let rwApi: GoRestApi;
    let childApi: GoRestApi;

    const make = async (by: GoRestApi, label: string, scopes: string[]): Promise<AccessTokenCreated> => {
      const res = await by.accessTokens.create({ label, scopes });
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(accessTokenCreatedSchema);
      tracker.trackToken(res.body.id);
      return res.body;
    };

    await test.step('1. GET /access-tokens: the primary token is listed first, is_primary true; no token value is ever listed', async () => {
      const res = await api.accessTokens.list();
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(accessTokenSchema));
      primary = res.body.data[0];
      expect(primary.is_primary).toBe(true);
      expect(primary.scopes).toEqual(expect.arrayContaining(['users:read', 'users:write', 'access-tokens:write']));
      expect(res.text).not.toContain('"value"');
    });

    await test.step('2. POST /access-tokens label "ro-<tag>" scopes [users:read]: 201, value shown once, made_by = primary, same rate limit, last4 = end of value', async () => {
      ro = await make(api, `ro-${tag}`, ['users:read']);
      expect(ro).toMatchObject({ scopes: ['users:read'], is_primary: false, made_by: primary.id, rate_limit: primary.rate_limit });
      expect(ro.last4).toBe(ro.value.slice(-4));
      expect(ro.value).not.toBe('');
      roApi = api.as(Auth.bearer(ro.value));
    });

    await test.step('3. Read-only token: GET /users: 200', async () => {
      verify(await roApi.users.list({ 'page[size]': 1 })).hasStatus(HTTP.OK);
    });

    await test.step('4. Read-only token: POST /users: 403 forbidden "The token lacks the scope users:write." with WWW-Authenticate: Bearer error="insufficient_scope", scope="users:write"', async () => {
      verify(await roApi.users.create({ name: 'Nope', email: uniqueEmail('ro') })).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.lacksScope('users:write') })
        .hasHeader('www-authenticate', 'Bearer error="insufficient_scope", scope="users:write"');
    });

    await test.step('5. Read-only token: GET /products: 403 "The token lacks the scope products:read."', async () => {
      verify(await roApi.products.list()).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.lacksScope('products:read') })
        .hasHeader('www-authenticate', 'Bearer error="insufficient_scope", scope="products:read"');
    });

    await test.step('6. Read-only token: POST /access-tokens: 403 "The token lacks the scope access-tokens:write." (it cannot widen itself)', async () => {
      verify(await roApi.accessTokens.create({ label: `x-${tag}`, scopes: ['users:write'] })).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.lacksScope('access-tokens:write') })
        .hasHeader('www-authenticate', 'Bearer error="insufficient_scope", scope="access-tokens:write"');
    });

    await test.step('7. POST a read-write token "rw-<tag>" [users:read, users:write, access-tokens:read, access-tokens:write]: 201', async () => {
      rw = await make(api, `rw-${tag}`, ['users:read', 'users:write', 'access-tokens:read', 'access-tokens:write']);
      rwApi = api.as(Auth.bearer(rw.value));
    });

    await test.step('8. RW token creates a user: 201; the main token can read it (same account, same data)', async () => {
      const res = await rwApi.users.create({ name: `Made by RW ${tag}`, email: uniqueEmail('rw') });
      verify(res).hasStatus(HTTP.CREATED);
      shop.track('users', res.body.id);
      verify(await api.users.get(res.body.id)).hasStatus(HTTP.OK);
    });

    await test.step('9. RW token makes a child token [users:read] (a scope it holds): 201, made_by = RW', async () => {
      child = await make(rwApi, `child-${tag}`, ['users:read']);
      expect(child.made_by).toBe(rw.id);
      childApi = api.as(Auth.bearer(child.value));
      verify(await childApi.users.list({ 'page[size]': 1 })).hasStatus(HTTP.OK);
    });

    await test.step('10. RW token asks for [posts:write] (a scope it does not hold): 403 "The calling token lacks the scope posts:write, so it cannot give it."', async () => {
      verify(await rwApi.accessTokens.create({ label: `wide-${tag}`, scopes: ['posts:write'] })).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.cannotGrant('posts:write') });
    });

    await test.step('11. A second token with the label "ro-<tag>": 409 "You already have a token with this label."', async () => {
      verify(await api.accessTokens.create({ label: `ro-${tag}`, scopes: ['users:read'] })).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_LABEL });
    });

    await test.step('12. Unknown scope ["admin:all"]: 422 invalid on /scopes/0 "is not one of the allowed values"', async () => {
      verify(await api.accessTokens.create({ label: `bad-${tag}`, scopes: ['admin:all'] })).isValidationError([{ pointer: '/scopes/0', code: 'invalid', detail: 'is not one of the allowed values' }]);
    });

    await test.step('13. Missing scopes / missing label: 422 invalid "is not valid" on /scopes and /label', async () => {
      verify(await api.accessTokens.create({ label: `nos-${tag}` })).isValidationError([{ pointer: '/scopes', code: 'invalid', detail: 'is not valid' }]);
      verify(await api.accessTokens.create({ scopes: ['users:read'] })).isValidationError([{ pointer: '/label', code: 'invalid', detail: 'is not valid' }]);
    });

    await test.step('14. GET /access-tokens: primary first, then the newest first (child, rw, ro); values never listed', async () => {
      const res = await api.accessTokens.list();
      const ids = res.body.data.map((t) => t.id);
      expect(ids[0]).toBe(primary.id);
      const mine = ids.filter((id) => [ro.id, rw.id, child.id].includes(id));
      expect(mine).toEqual([child.id, rw.id, ro.id]);
      expect(res.text).not.toContain(ro.value);
    });

    await test.step('15. GET /access-tokens/{rw}: 200 without the value', async () => {
      const res = await api.accessTokens.get(rw.id);
      verify(res).hasStatus(HTTP.OK).matchesSchema(accessTokenSchema);
    });

    await test.step('16. Revoke RW (DELETE /access-tokens/{rw}): 204', async () => {
      verify(await api.accessTokens.revoke(rw.id)).hasStatus(HTTP.NO_CONTENT);
    });

    await test.step('17. RW token: GET /users: 401 "The token is unknown or revoked." with WWW-Authenticate: Bearer error="invalid_token"', async () => {
      verify(await rwApi.users.list()).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN }).hasHeader('www-authenticate', 'Bearer error="invalid_token"');
    });

    await test.step('18. The child made by RW is revoked with it: 401', async () => {
      verify(await childApi.users.list()).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN });
    });

    await test.step('19. The read-only token (made by the primary) still works: 200', async () => {
      verify(await roApi.users.list({ 'page[size]': 1 })).hasStatus(HTTP.OK);
    });

    await test.step('20. Revoke RO: 204, then RO gets 401', async () => {
      verify(await api.accessTokens.revoke(ro.id)).hasStatus(HTTP.NO_CONTENT);
      verify(await roApi.users.list()).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN });
    });

    await test.step('21. GET /access-tokens: none of the test tokens is left; the primary still works', async () => {
      const res = await api.accessTokens.list();
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.filter((t) => t.label.endsWith(tag))).toEqual([]);
      expect(res.body.data[0].id).toBe(primary.id);
    });

    await test.step('22. GET /users with no token at all: 200, sample data only (all read_only), RateLimit-Policy "ip";q=120;w=60', async () => {
      const res = await api.as(Auth.none()).users.list({ 'page[size]': 5 });
      verify(res).hasStatus(HTTP.OK).hasHeader('ratelimit-policy', '"ip";q=120;w=60');
      expect(res.body.data.every((u) => u.read_only)).toBe(true);
    });
  });
});
