import { isIP } from 'node:net';
import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';

/** GR-API-020 - HTTP status, delay, UUID and client-IP tools. */
test.describe('GR-API-020 HTTP tools', () => {
  test(`GR-API-020 HTTP tools return their documented status, headers, bodies and timing ${TAG.CONTRACT} ${TAG.REGRESSION}`, async ({ api }) => {
    let problems: Awaited<ReturnType<typeof api.tools.status>>[] = [];

    await test.step('1–4. GET status success and bodyless responses', async () => {
      const ok = await api.tools.status(200);
      verify(ok).hasStatus(HTTP.OK).isJson();
      expect(ok.body).toEqual({ status: 200, description: 'OK' });

      const created = await api.tools.status(201);
      verify(created).hasStatus(HTTP.CREATED).isJson();
      expect(created.body).toEqual({ status: 201, description: 'Created' });

      verify(await api.tools.status(204)).hasStatus(HTTP.NO_CONTENT).hasNoBody();
      verify(await api.tools.status(304)).hasStatus(HTTP.NOT_MODIFIED).hasNoBody();
    });

    await test.step('5–13. GET status errors return exact Problem Details and status-specific headers', async () => {
      const badRequest = await api.tools.status(400);
      verify(badRequest).isProblem(HTTP.BAD_REQUEST, CODE.REQUESTED_STATUS, { detail: DETAIL.REQUESTED });
      problems.push(badRequest);

      const unauthorized = await api.tools.status(401);
      verify(unauthorized).isProblem(HTTP.UNAUTHORIZED, CODE.REQUESTED_STATUS).hasHeader('www-authenticate');
      problems.push(unauthorized);

      const notFound = await api.tools.status(404);
      verify(notFound).isProblem(HTTP.NOT_FOUND, CODE.REQUESTED_STATUS);
      expect(notFound.body.title).toBe('Not Found');
      problems.push(notFound);

      const methodNotAllowed = await api.tools.status(405);
      verify(methodNotAllowed).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.REQUESTED_STATUS).hasHeader('allow');
      problems.push(methodNotAllowed);

      const teapot = await api.tools.status(418);
      verify(teapot).isProblem(HTTP.TEAPOT, CODE.REQUESTED_STATUS);
      expect(teapot.body.title).toBe("I'm a teapot");
      problems.push(teapot);

      const tooMany = await api.tools.status(429);
      verify(tooMany).isProblem(HTTP.TOO_MANY, CODE.REQUESTED_STATUS).hasHeader('retry-after');
      problems.push(tooMany);

      const serverError = await api.tools.status(500);
      verify(serverError).isProblem(500, CODE.REQUESTED_STATUS);
      problems.push(serverError);

      const unavailable = await api.tools.status(503);
      verify(unavailable).isProblem(HTTP.UNAVAILABLE, CODE.REQUESTED_STATUS).hasHeader('retry-after', '1');
      problems.push(unavailable);

      for (const response of problems) {
        verify(response).hasContentType(/^application\/problem\+json/);
        expect(response.body.instance).toBe(`/public/v3/http/status/${response.status}`);
        expect(response.body.request_id).toBe(response.headers['x-request-id']);
      }
    });

    await test.step('14. A non-numeric status parameter returns invalid_parameter', async () => {
      verify(await api.tools.status('abc')).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER);
    });

    await test.step('15–19. Delay bounds and sequential client timeout behavior', async () => {
      const immediate = await api.tools.delay(0);
      verify(immediate).hasStatus(HTTP.OK).isJson();
      expect(immediate.body).toEqual({ delay_ms: 0 });

      const started = Date.now();
      const delayed = await api.tools.delay(300);
      const elapsed = Date.now() - started;
      verify(delayed).hasStatus(HTTP.OK).isJson();
      expect(delayed.body).toEqual({ delay_ms: 300 });
      expect(elapsed).toBeGreaterThanOrEqual(300);

      const timeoutStarted = Date.now();
      let timeoutError: unknown;
      try {
        await api.tools.delay(10000, { timeout: 2000 });
      } catch (error) {
        timeoutError = error;
      }
      const timeoutElapsed = Date.now() - timeoutStarted;
      expect(timeoutError).toBeInstanceOf(Error);
      expect((timeoutError as Error).message).toMatch(/timeout/i);
      expect(timeoutElapsed).toBeGreaterThanOrEqual(1500);
      expect(timeoutElapsed).toBeLessThan(5000);

      verify(await api.tools.delay(20000)).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('ms') });
      verify(await api.tools.delay(-1)).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER);
    });

    await test.step('20. Two sequential UUID responses are distinct increasing UUIDv7 values', async () => {
      const first = await api.tools.uuid();
      verify(first).hasStatus(HTTP.OK).isJson();
      const second = await api.tools.uuid();
      verify(second).hasStatus(HTTP.OK).isJson();
      const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      expect(first.body.uuid).toMatch(uuidV7);
      expect(second.body.uuid).toMatch(uuidV7);
      expect(second.body.uuid).not.toBe(first.body.uuid);
      expect(second.body.uuid > first.body.uuid).toBe(true);
    });

    await test.step('21. GET /http/ip returns the caller IP address as text', async () => {
      const response = await api.tools.ip();
      verify(response).hasStatus(HTTP.OK).isJson();
      expect(typeof response.body.ip).toBe('string');
      expect(isIP(response.body.ip)).toBeGreaterThan(0);
    });
  });
});
