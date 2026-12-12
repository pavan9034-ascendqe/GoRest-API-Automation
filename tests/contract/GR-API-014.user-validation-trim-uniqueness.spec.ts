import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, MEDIA, TAG } from '../../src/constants';
import type { User } from '../../src/api';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { randomUuid, uniqueEmail, uniqueTag } from '../../src/utils/random';

/**
 * GR-API-014 - User field validation, name trimming, email uniqueness without case sensitivity,
 * row ETags, sparse responses, case-insensitive search/sorting, and deletion behavior.
 */
test.describe('GR-API-014 User validation, trimming and email uniqueness', () => {
  test(`GR-API-014 Validates user fields and lifecycle behavior ${TAG.CONTRACT} ${TAG.NEGATIVE} ${TAG.REGRESSION}`, async ({ api, shop }) => {
    const tag = uniqueTag('grapi014');
    const created: User[] = [];
    let trimmedUser!: User;
    let lifecycleUser!: User;

    await test.step('1. POST /users with {} returns the two required-field errors in schema order', async () => {
      verify(await api.users.create({})).isValidationError([
        fieldError('/name', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
        fieldError('/email', FIELD_CODE.REQUIRED, FIELD_DETAIL.REQUIRED),
      ]);
    });

    await test.step('2. POST a padded name and unique email; the API trims the name and defaults status to active', async () => {
      const res = await api.users.create({ name: `  Trim Me ${tag}  `, email: `${tag}-trim@example.com` });
      verify(res).hasStatus(HTTP.CREATED);
      expect(res.body.name).toBe(`Trim Me ${tag}`);
      expect(res.body.status).toBe('active');
      trimmedUser = res.body;
      created.push(trimmedUser);
      shop.track('users', trimmedUser.id);
    });

    await test.step('3. POST a blank name returns the exact /name format validation error', async () => {
      verify(await api.users.create({ name: '   ', email: uniqueEmail(`${tag}-blank`) })).isValidationError([
        fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT),
      ]);
    });

    await test.step('4. A 200-character name is accepted and a 201-character name is rejected as too long', async () => {
      const accepted = await api.users.create({ name: 'N'.repeat(200), email: `${tag}-length200@example.com` });
      verify(accepted).hasStatus(HTTP.CREATED);
      expect(accepted.body.name).toBe('N'.repeat(200));
      created.push(accepted.body);
      shop.track('users', accepted.body.id);

      verify(await api.users.create({ name: 'N'.repeat(201), email: `${tag}-length201@example.com` })).isValidationError([
        fieldError('/name', FIELD_CODE.TOO_LONG, FIELD_DETAIL.TOO_LONG),
      ]);
    });

    await test.step('5. An invalid email returns the exact /email format validation error', async () => {
      verify(await api.users.create({ name: `Bad Email ${tag}`, email: 'not-an-email' })).isValidationError([
        fieldError('/email', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT),
      ]);
    });

    await test.step('6. POST with status inactive succeeds and returns inactive', async () => {
      const res = await api.users.create({ name: `Inactive ${tag}`, email: `${tag}-inactive@example.com`, status: 'inactive' });
      verify(res).hasStatus(HTTP.CREATED);
      expect(res.body.status).toBe('inactive');
      created.push(res.body);
      shop.track('users', res.body.id);
    });

    await test.step('7. An unsupported status returns the exact /status enum validation error', async () => {
      verify(await api.users.create({ name: `Paused ${tag}`, email: uniqueEmail(`${tag}-paused`), status: 'paused' })).isValidationError([
        fieldError('/status', FIELD_CODE.INVALID, FIELD_DETAIL.ENUM),
      ]);
    });

    await test.step('8. An unknown gender field returns the exact /gender unknown-field error', async () => {
      verify(await api.users.create({ name: `Unknown ${tag}`, email: uniqueEmail(`${tag}-unknown`), gender: 'male' })).isValidationError([
        fieldError('/gender', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN),
      ]);
    });

    await test.step('9. A numeric name returns the exact /name wrong-type validation error', async () => {
      verify(await api.users.create({ name: 12345, email: uniqueEmail(`${tag}-type`) })).isValidationError([
        fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.WRONG_TYPE),
      ]);
    });

    await test.step('10. Malformed JSON returns the whole-body invalid JSON error', async () => {
      verify(await api.users.createRaw('{"name": "x",', MEDIA.JSON)).isValidationError([
        fieldError('', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_JSON),
      ]);
    });

    await test.step('11. Form-encoded user data returns 415 unsupported_media_type', async () => {
      verify(await api.users.createRaw(`name=Form%20${tag}&email=${encodeURIComponent(uniqueEmail(`${tag}-form`))}`, MEDIA.FORM))
        .isProblem(HTTP.UNSUPPORTED_MEDIA_TYPE, CODE.UNSUPPORTED_MEDIA_TYPE, { detail: DETAIL.SEND_JSON });
    });

    await test.step('12. Reposting the trimmed user email in uppercase returns a duplicate-email conflict', async () => {
      verify(await api.users.create({ name: `Duplicate ${tag}`, email: trimmedUser.email.toUpperCase() }))
        .isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_EMAIL });
    });

    await test.step('13. Create and track the lifecycle user used for PATCH and retrieval checks', async () => {
      const res = await api.users.create({ name: `Case ${tag}`, email: `${tag}-case@example.com` });
      verify(res).hasStatus(HTTP.CREATED).hasHeader('etag', '"1"');
      lifecycleUser = res.body;
      created.push(lifecycleUser);
      shop.track('users', lifecycleUser.id);
    });

    await test.step('14. PATCHing the lifecycle user to the trimmed user email returns duplicate-email conflict', async () => {
      verify(await api.users.patch(lifecycleUser.id, { email: trimmedUser.email }))
        .isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_EMAIL });
    });

    await test.step('15. PATCH name null returns the exact /name wrong-type validation error', async () => {
      verify(await api.users.patch(lifecycleUser.id, { name: null })).isValidationError([
        fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.WRONG_TYPE),
      ]);
    });

    await test.step('16. PATCH status inactive with Prefer return=minimal returns 204 and advances the strong ETag to version 2', async () => {
      const res = await api.users.patch(lifecycleUser.id, { status: 'inactive' }, {
        ifMatch: strongEtag('"1"'),
        prefer: 'return=minimal',
      });
      verify(res).hasStatus(HTTP.NO_CONTENT).hasNoBody()
        .hasHeader('etag', '"2"').hasHeader('preference-applied', 'return=minimal');
      expect(etagVersion(res.headers.etag)).toBe(2);
    });

    await test.step('17. Sparse GET by user id returns exactly id and name', async () => {
      const res = await api.users.get(lifecycleUser.id, { query: { 'fields[users]': 'name' } });
      verify(res).hasStatus(HTTP.OK);
      expect(Object.keys(res.body).sort()).toEqual(['id', 'name']);
      expect(res.body.id).toBe(lifecycleUser.id);
      expect(res.body.name).toBe(`Case ${tag}`);
    });

    await test.step('18. Uppercase tag search returns only this test’s users, sorted by email', async () => {
      const res = await api.users.list({ search: tag.toUpperCase(), sort: 'email' });
      verify(res).hasStatus(HTTP.OK);
      const actual = res.body.data.map((user) => user.id);
      expect(actual).toHaveLength(created.length);
      expect(new Set(actual)).toEqual(new Set(created.map((user) => user.id)));
      expect(res.body.data.map((user) => user.email)).toEqual(
        [...res.body.data.map((user) => user.email)].sort((a, b) => a.localeCompare(b)),
      );
    });

    await test.step('19. Invalid and random UUID user lookups return their specified Problem Details', async () => {
      verify(await api.users.get('not-a-uuid')).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('id') });
      verify(await api.users.get(randomUuid())).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('20. Deleting a created user succeeds once and then returns not_found', async () => {
      const target = created[1];
      verify(await api.users.remove(target.id)).hasStatus(HTTP.NO_CONTENT).hasNoBody();
      verify(await api.users.remove(target.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });
  });
});
