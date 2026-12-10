import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { Auth } from '../../src/auth/Auth';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, MEDIA, TAG } from '../../src/constants';
import { randomUuid, uniqueEmail, newKey } from '../../src/utils/random';
import type { ApiResponse } from '../../src/core/ApiResponse';
import type { Problem, User } from '../../src/api';

/**
 * GR-API-010 - Every error is RFC 9457 Problem Details (application/problem+json) with a stable
 * `code`, the matching `title`, a `type` URL ending in #code, `instance` = the request path and
 * `request_id` = the X-Request-Id header. Validation errors list one entry per bad field with a
 * JSON Pointer. One step per status code the API can send.
 * Requirement: GR-REQ-ERR-01
 */
test.describe('GR-API-010 Problem Details contract', () => {
  test(`GR-API-010 Every 4xx/5xx answer is a well-formed Problem with exact field pointers ${TAG.CONTRACT} ${TAG.NEGATIVE} ${TAG.REGRESSION}`, async ({ api, anon, shop }) => {
    const problems: ApiResponse<unknown>[] = [];
    const keep = <T>(r: ApiResponse<T>) => { problems.push(r as ApiResponse<unknown>); return r; };
    let user: User;

    await test.step('1. 400: GET /users/not-a-uuid -> invalid_parameter "Parameter id is not valid: "', async () => {
      verify(keep(await api.users.get('not-a-uuid'))).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('id') });
    });

    await test.step('2. 401: POST /users with no token -> unauthorized "This needs a token...", WWW-Authenticate: Bearer', async () => {
      verify(keep(await anon.users.create({ name: 'X', email: uniqueEmail('anon') })))
        .isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.NEEDS_TOKEN }).hasHeader('www-authenticate', 'Bearer');
    });

    await test.step('3. 401: GET /users with a made-up token -> "The token is unknown or revoked.", WWW-Authenticate: Bearer error="invalid_token"', async () => {
      verify(keep(await api.as(Auth.bearer('not-a-real-token-0000000000')).users.list()))
        .isProblem(HTTP.UNAUTHORIZED, CODE.UNAUTHORIZED, { detail: DETAIL.BAD_TOKEN }).hasHeader('www-authenticate', 'Bearer error="invalid_token"');
    });

    await test.step('4. 403: PATCH a sample (read_only) user -> forbidden "Sample data is read only..."', async () => {
      const seed = (await anon.users.list({ 'page[size]': 1 })).body.data[0];
      expect(seed.read_only).toBe(true);
      verify(keep(await api.users.patch(seed.id, { name: 'Hacked' }))).isProblem(HTTP.FORBIDDEN, CODE.FORBIDDEN, { detail: DETAIL.READ_ONLY });
    });

    await test.step('5. 404: GET /users/{random uuid} -> not_found "No such item."', async () => {
      verify(keep(await api.users.get(randomUuid()))).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('6. 409: POST /users with an existing email in another case -> conflict "You already have a user with this email."', async () => {
      user = await shop.createUser({ name: 'Problem Owner' });
      verify(keep(await api.users.create({ name: 'Dup', email: user.email.toUpperCase() }))).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_EMAIL });
    });

    await test.step('7. 412: PATCH with a stale If-Match -> precondition_failed', async () => {
      verify(keep(await api.users.patch(user.id, { name: 'Stale' }, { ifMatch: '"99"' }))).isProblem(HTTP.PRECONDITION_FAILED, CODE.PRECONDITION_FAILED, { detail: DETAIL.ETAG_STALE });
    });

    await test.step('8. 415: POST /users as form data -> unsupported_media_type "Send the body as application/json."', async () => {
      verify(keep(await api.users.createRaw(`name=Form&email=${encodeURIComponent(uniqueEmail('form'))}`, MEDIA.FORM)))
        .isProblem(HTTP.UNSUPPORTED_MEDIA_TYPE, CODE.UNSUPPORTED_MEDIA_TYPE, { detail: DETAIL.SEND_JSON });
    });

    await test.step('9. 422: malformed JSON -> one error with pointer "" (the whole body) "The body is not JSON."', async () => {
      verify(keep(await api.users.createRaw('{"name": "x",', MEDIA.JSON))).isValidationError([fieldError('', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_JSON)], DETAIL.FIELDS);
    });

    await test.step('10. 422: POST /comments {} -> three required errors in schema order: /post_id, /user_id, /body', async () => {
      verify(keep(await api.comments.create({}))).isValidationError([
        fieldError('/post_id', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
        fieldError('/user_id', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
        fieldError('/body', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
      ]);
    });

    await test.step('11. 422: POST /comments with v2-style fields {post_id, name, email, body} -> required /user_id, unknown /name and /email', async () => {
      // The live API does not keep the request's field order for unknown fields, so compare in any order.
      verify(keep(await api.comments.create({ post_id: randomUuid(), name: 'Old', email: uniqueEmail('v2'), body: 'Hi' }))).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED, {
        detail: DETAIL.FIELDS,
        errorsInAnyOrder: [
          fieldError('/user_id', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
          fieldError('/name', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
          fieldError('/email', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
        ],
      });
    });

    await test.step('12. 422: user with four bad fields (blank name, bad email, status "paused", unknown "gender") -> one error per field', async () => {
      verify(keep(await api.users.create({ name: '   ', email: 'not-an-email', status: 'paused', gender: 'male' }))).isProblem(HTTP.UNPROCESSABLE, CODE.VALIDATION_FAILED, {
        errorsInAnyOrder: [
          fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT),
          fieldError('/email', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT),
          fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM),
          fieldError('/gender', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
        ],
      });
    });

    await test.step('13. 422 boundary: a 200-character name is accepted (201); 201 characters -> too_long "is too long"', async () => {
      const ok = await api.users.create({ name: 'N'.repeat(200), email: uniqueEmail('n200') });
      verify(ok).hasStatus(HTTP.CREATED);
      shop.track('users', ok.body.id);
      verify(keep(await api.users.create({ name: 'N'.repeat(201), email: uniqueEmail('n201') }))).isValidationError([fieldError('/name', FIELD_CODE.TOO_LONG, FIELD_DETAIL.TOO_LONG)]);
    });

    await test.step('14. 422: PATCH name null -> invalid "has the wrong type" (null is not "remove" for a required field)', async () => {
      verify(keep(await api.users.patch(user.id, { name: null }))).isValidationError([fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.WRONG_TYPE)]);
    });

    await test.step('15. 422: POST /products with an unknown category -> "The body names an item that does not exist." not_found on /category_id', async () => {
      verify(keep(await api.products.create({ category_id: randomUuid(), sku: 'NOPE-1', name: 'Nope', price_minor: 1, currency: 'INR' })))
        .isValidationError([fieldError('/category_id', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('category'))], DETAIL.MISSING_REF);
    });

    await test.step('16. 422: Idempotency-Key reused with another body -> idempotency_key_mismatch with no errors[] array', async () => {
      const key = newKey();
      const first = await api.users.create({ name: 'Key Owner', email: uniqueEmail('key') }, { idempotencyKey: key });
      shop.track('users', first.body.id);
      const res = keep(await api.users.create({ name: 'Other', email: uniqueEmail('key') }, { idempotencyKey: key }));
      verify(res).isProblem(HTTP.UNPROCESSABLE, CODE.IDEMPOTENCY_KEY_MISMATCH, { detail: DETAIL.IDEM_MISMATCH });
      expect((res.body as unknown as Problem).errors).toBeUndefined();
    });

    await test.step('17. 405: PUT /users/{id} (v3 has no PUT) -> method_not_allowed with an Allow header', async () => {
      const res = keep(await api.raw.send('PUT', `/users/${user.id}`, { body: { json: { name: 'Put' } } }));
      verify(res).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('PUT') }).hasHeader('allow', /PATCH/);
    });

    await test.step('18. 418/503: GET /http/status/418 and /http/status/503 -> requested_status; the 503 has Retry-After: 1', async () => {
      verify(keep(await api.tools.status(418))).isProblem(HTTP.TEAPOT, CODE.REQUESTED_STATUS, { detail: DETAIL.REQUESTED });
      verify(keep(await api.tools.status(503))).isProblem(HTTP.UNAVAILABLE, CODE.REQUESTED_STATUS, { detail: DETAIL.REQUESTED }).hasHeader('retry-after', '1');
    });

    await test.step('19. 400: GET /users?page[size]=0 (a bad query parameter) -> invalid_parameter "Parameter page[size] is not valid: "', async () => {
      verify(keep(await api.users.list({ 'page[size]': 0 }))).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('page[size]') });
    });

    await test.step('20. All problems of steps 1-19: each request_id is unique and equals its X-Request-Id; every answer has the RateLimit header', async () => {
      const ids = problems.map((p) => (p.body as Problem).request_id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const p of problems) {
        expect(p.headers['x-request-id']).toBe((p.body as Problem).request_id);
        expect(p.headers.ratelimit, `${p.method} ${p.url}`).toMatch(/^"(token|ip)";r=\d+;t=\d+$/);
      }
    });
  });
});
