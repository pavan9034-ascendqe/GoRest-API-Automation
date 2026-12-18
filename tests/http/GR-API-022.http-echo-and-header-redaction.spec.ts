import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { uniqueTag } from '../../src/utils/random';

interface EchoResponse {
  method: string;
  path: string;
  query: Record<string, string[]>;
  headers: Record<string, string>;
  body: string | null;
  body_encoding: 'text' | 'base64' | null;
}

interface HeadersResponse {
  headers: Record<string, string>;
}

test.describe('GR-API-022 HTTP echo and header credential redaction', () => {
  test(`GR-API-022 Echo tools preserve request data without exposing credentials ${TAG.CONTRACT} ${TAG.SECURITY} ${TAG.REGRESSION}`, async ({ api, anon }) => {
    const tag = uniqueTag('echo');
    let firstEchoHeaders: Record<string, string> = {};

    await test.step('1. GET /http/echo preserves repeated and encoded query values', async () => {
      const res = await api.raw.send<EchoResponse>('GET', '/http/echo?a=1&a=2&b=x%20y', {
        headers: { 'X-Test-Tag': tag },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(Object.keys(res.body).sort()).toEqual(['body', 'body_encoding', 'headers', 'method', 'path', 'query']);
      expect(res.body).toMatchObject({
        method: 'GET',
        path: '/public/v3/http/echo',
        query: { a: ['1', '2'], b: ['x y'] },
        headers: { 'X-Test-Tag': tag },
        body: null,
        body_encoding: null,
      });
      firstEchoHeaders = res.body.headers;
    });

    await test.step('2. The authenticated echo response never exposes Authorization or Cookie', async () => {
      const names = Object.keys(firstEchoHeaders).map((name) => name.toLowerCase());
      expect(names).not.toContain('authorization');
      expect(names).not.toContain('cookie');
    });

    await test.step('3. POST /http/echo preserves exact UTF-8 JSON bytes and content length', async () => {
      const raw = Buffer.from('{"n":1,"s":"é"}', 'utf8');
      const res = await api.raw.send<EchoResponse>('POST', '/http/echo', {
        body: { raw, contentType: 'application/json' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.method).toBe('POST');
      expect(res.body.body).toBe('{"n":1,"s":"é"}');
      expect(res.body.body_encoding).toBe('text');
      expect(res.body.headers['Content-Type']).toBe('application/json');
      expect(res.body.headers['Content-Length']).toBe(String(raw.length));
      expect(raw.length).toBe(16);
    });

    await test.step('4. POST /http/echo reflects malformed JSON as raw text', async () => {
      const res = await api.raw.send<EchoResponse>('POST', '/http/echo', {
        body: { raw: '{bad', contentType: 'application/json' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.body).toBe('{bad');
      expect(res.body.body_encoding).toBe('text');
    });

    await test.step('5. PUT /http/echo reflects its plain-text body', async () => {
      const res = await api.raw.send<EchoResponse>('PUT', '/http/echo', {
        body: { raw: 'plain text', contentType: 'text/plain' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.method).toBe('PUT');
      expect(res.body.body).toBe('plain text');
      expect(res.body.body_encoding).toBe('text');
    });

    await test.step('6. PATCH /http/echo reflects a missing body as null', async () => {
      const res = await api.raw.send<EchoResponse>('PATCH', '/http/echo');
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.method).toBe('PATCH');
      expect(res.body.body).toBeNull();
      expect(res.body.body_encoding).toBeNull();
    });

    await test.step('7. DELETE /http/echo reflects its plain-text body', async () => {
      const res = await api.raw.send<EchoResponse>('DELETE', '/http/echo', {
        body: { raw: 'bye', contentType: 'text/plain' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.method).toBe('DELETE');
      expect(res.body.body).toBe('bye');
    });

    await test.step('8. POST /http/echo returns non-UTF-8 bytes as base64', async () => {
      const raw = Buffer.from([0x00, 0xff, 0x01]);
      const res = await api.raw.send<EchoResponse>('POST', '/http/echo', {
        body: { raw, contentType: 'application/octet-stream' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.body).toBe('AP8B');
      expect(res.body.body_encoding).toBe('base64');
      expect(res.body.headers['Content-Length']).toBe('3');
    });

    await test.step('9. Anonymous GET /http/echo is available', async () => {
      const res = await anon.raw.send<EchoResponse>('GET', '/http/echo');
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.method).toBe('GET');
    });

    await test.step('10. HEAD /http/echo returns an empty body and JSON content type', async () => {
      const res = await api.raw.send<unknown>('HEAD', '/http/echo');
      verify(res).hasStatus(HTTP.OK).hasContentType(/^application\/json/);
      expect(res.text).toBe('');
    });

    await test.step('11. OPTIONS /http/echo returns a strict method-not-allowed Problem', async () => {
      const res = await api.raw.send('OPTIONS', '/http/echo');
      verify(res).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, {
        detail: DETAIL.notAllowed('OPTIONS'),
      }).hasHeader('allow', 'GET, HEAD, POST, PUT, PATCH, DELETE');
    });

    await test.step('12. GET /http/headers returns the tag but redacts Authorization and Cookie', async () => {
      const res = await api.raw.send<HeadersResponse>('GET', '/http/headers', {
        headers: { 'X-Test-Tag': tag, Cookie: 'session=abc' },
      });
      verify(res).hasStatus(HTTP.OK);
      expect(Object.keys(res.body)).toEqual(['headers']);
      expect(res.body.headers['X-Test-Tag']).toBe(tag);
      const names = Object.keys(res.body.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain('authorization');
      expect(names).not.toContain('cookie');
    });

    await test.step('13. Anonymous GET /http/headers returns the headers object', async () => {
      const res = await anon.raw.send<HeadersResponse>('GET', '/http/headers');
      verify(res).hasStatus(HTTP.OK);
      expect(Object.keys(res.body)).toEqual(['headers']);
      expect(res.body.headers).toEqual(expect.any(Object));
      const names = Object.keys(res.body.headers).map((name) => name.toLowerCase());
      expect(names).not.toContain('authorization');
      expect(names).not.toContain('cookie');
    });

    await test.step('14. POST /http/headers returns a strict method-not-allowed Problem', async () => {
      const res = await api.raw.send('POST', '/http/headers', { body: { json: {} } });
      verify(res).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, {
        detail: DETAIL.notAllowed('POST'),
      }).hasHeader('allow', 'GET, HEAD');
    });
  });
});
