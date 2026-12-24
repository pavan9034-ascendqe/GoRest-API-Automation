import { test, expect } from '../../src/fixtures';
import { Auth } from '../../src/auth/Auth';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { randomUuid } from '../../src/utils/random';

/** GR-API-025 - API discovery, method handling and CORS transport contract. */
test.describe('GR-API-025 API discovery and transport contract', () => {
  test(`GR-API-025 API discovery, method handling and CORS ${TAG.CONTRACT} ${TAG.REGRESSION}`, async ({ api, anon }) => {
    let jsonEtag = '';
    let yamlEtag = '';

    await test.step('1. GET /openapi.json anonymously and verify the discovery document', async () => {
      const response = await anon.raw.send('GET', '/openapi.json');
      verify(response).hasStatus(HTTP.OK).hasContentType(/^application\/json/).hasHeader('etag');
      expect((response.body as { openapi: string }).openapi).toBe('3.1.0');
      expect((response.body as { info: { version: string } }).info.version).toBe('3.0.0');
      expect(Object.keys((response.body as { paths: Record<string, unknown> }).paths)).toHaveLength(38);
      expect(response.headers['cache-control']).toBe('public, max-age=300');
      jsonEtag = response.headers.etag;
    });

    await test.step('2. GET /openapi.yaml anonymously and verify version, cache policy and strong ETag', async () => {
      const response = await anon.raw.send('GET', '/openapi.yaml');
      verify(response).hasStatus(HTTP.OK).hasContentType(/^application\/yaml/).hasHeader('etag');
      expect(response.text.startsWith('openapi: 3.1.0')).toBe(true);
      expect(response.text).toMatch(/version:\s*["']?3\.0\.0/);
      expect(response.headers.etag).toMatch(/^"[0-9a-f]{64}"$/i);
      expect(response.headers['cache-control']).toBe('public, max-age=300');
      yamlEtag = response.headers.etag;
    });

    await test.step('3. Conditional GETs for both OpenAPI documents return empty 304 responses', async () => {
      const jsonResponse = await anon.raw.send('GET', '/openapi.json', { headers: { 'If-None-Match': jsonEtag } });
      verify(jsonResponse).hasStatus(HTTP.NOT_MODIFIED).hasNoBody();

      const yamlResponse = await anon.raw.send('GET', '/openapi.yaml', { headers: { 'If-None-Match': yamlEtag } });
      verify(yamlResponse).hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('4. An unknown bearer token is refused even for the public OpenAPI document', async () => {
      const response = await api.as(Auth.bearer('not-a-real-token')).raw.send('GET', '/openapi.json');
      verify(response).isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN });
      expect(response.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
    });

    await test.step('5. POST /openapi.json is rejected with the GET and HEAD Allow methods', async () => {
      const response = await anon.raw.send('POST', '/openapi.json', { body: { json: {} } });
      verify(response).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('POST') });
      expect(response.headers.allow).toBe('GET, HEAD');
    });

    await test.step('6. An unknown path returns the specified not-found Problem Details', async () => {
      const response = await anon.raw.send('GET', '/nope');
      verify(response).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: 'No such path in the v3 API.' });
      expect(response.body.instance).toBe('/public/v3/nope');
    });

    await test.step('7. Unsupported POST methods expose the allowed methods on user items and order items', async () => {
      const userResponse = await anon.raw.send('POST', `/users/${randomUuid()}`, { body: { json: {} } });
      verify(userResponse).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('POST') });
      expect(userResponse.headers.allow).toBe('GET, HEAD, PATCH, DELETE');

      const orderItemsResponse = await anon.raw.send('POST', '/order-items', { body: { json: {} } });
      verify(orderItemsResponse).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('POST') });
      expect(orderItemsResponse.headers.allow).toBe('GET, HEAD');
    });

    await test.step('8. HEAD /categories returns no body and the same ETag as GET', async () => {
      const getResponse = await anon.raw.send('GET', '/categories');
      verify(getResponse).hasStatus(HTTP.OK).hasHeader('etag');

      const headResponse = await anon.raw.send('HEAD', '/categories');
      verify(headResponse).hasStatus(HTTP.OK).hasNoBody();
      expect(headResponse.headers.etag).toBe(getResponse.headers.etag);
    });

    await test.step('9. OPTIONS /users without Origin is not allowed', async () => {
      const response = await anon.raw.send('OPTIONS', '/users');
      verify(response).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('OPTIONS') });
    });

    await test.step('10. CORS preflight permits the requested POST and browser headers', async () => {
      const response = await anon.raw.send('OPTIONS', '/users', {
        headers: {
          Origin: 'https://example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization,content-type',
        },
      });
      verify(response).hasStatus(HTTP.OK);
      expect(response.headers['access-control-allow-origin']).toBe('https://example.com');
      expect(response.headers['access-control-allow-methods'].split(',').map((method) => method.trim())).toContain('POST');
      expect(response.headers['access-control-allow-headers']).toBe('authorization,content-type');
      expect(response.headers['access-control-max-age']).toBe('7200');
    });

    await test.step('11. CORS GET response exposes browser-client headers for the allowed Origin', async () => {
      const response = await anon.raw.send('GET', '/users', {
        query: { 'page[size]': 1 },
        headers: { Origin: 'https://example.com' },
      });
      verify(response).hasStatus(HTTP.OK);
      expect(response.headers['access-control-allow-origin']).toBe('https://example.com');
      const exposed = response.headers['access-control-expose-headers'].toLowerCase().split(',').map((header) => header.trim());
      for (const header of ['etag', 'link', 'location', 'preference-applied', 'retry-after', 'ratelimit', 'ratelimit-policy', 'www-authenticate', 'x-request-id']) {
        expect(exposed).toContain(header);
      }
      expect(response.headers.vary.toLowerCase().split(',').map((value) => value.trim())).toContain('origin');
    });

    await test.step('12. An anonymous GET without Origin has no CORS allow-origin header', async () => {
      const response = await anon.raw.send('GET', '/users', { query: { 'page[size]': 1 } });
      verify(response).hasStatus(HTTP.OK).lacksHeader('access-control-allow-origin');
    });
  });
});
