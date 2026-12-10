import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import { listOf, userSchema } from '../../src/schemas';
import { uniqueTag } from '../../src/utils/random';
import type { ApiResponse } from '../../src/core/ApiResponse';
import type { List, User } from '../../src/api';

/** Parses an RFC 8288 Link header into { rel: url }. */
function links(res: ApiResponse<unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (res.headers.link ?? '').split(/,\s*(?=<)/)) {
    const m = /^<([^>]+)>;\s*rel="([a-z]+)"$/.exec(part.trim());
    if (m) out[m[2]] = m[1];
  }
  return out;
}

/**
 * GR-API-008 - Cursor and offset pagination over a run-unique set of 7 users (found with search):
 * every user exactly once, stable order, opaque cursors bound to their query, Link headers,
 * meta.total only when asked, and every invalid paging parameter refused with 400.
 * Requirement: GR-REQ-LIST-01
 */
test.describe('GR-API-008 Cursor pagination', () => {
  test(`GR-API-008 Walking the pages returns every row once and invalid paging is refused ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    const tag = uniqueTag('pg');
    const created: User[] = [];
    let page1: ApiResponse<List<User>>;
    let page2: ApiResponse<List<User>>;
    let page3: ApiResponse<List<User>>;
    let nameCursor = '';
    const q = { search: tag, 'page[size]': 3 };

    await test.step('1. Create 7 users named "Pager <tag> 01" .. "07" (one at a time): 201 each', async () => {
      for (let i = 1; i <= 7; i++) created.push(await shop.createUser({ name: `Pager ${tag} ${String(i).padStart(2, '0')}`, email: `p${i}-${tag}@example.com` }));
    });

    await test.step('2. GET /users?search=<tag>&page[size]=3: 3 users, has_more true, next_cursor set, total null, Link rel="first" and rel="next"', async () => {
      page1 = await api.users.list(q);
      verify(page1).hasStatus(HTTP.OK).matchesSchema(listOf(userSchema));
      expect(page1.body.data.length).toBe(3);
      expect(page1.body.meta).toMatchObject({ has_more: true, total: null });
      expect(page1.body.meta.next_cursor).toEqual(expect.any(String));
      expect(Object.keys(links(page1)).sort()).toEqual(['first', 'next']);
    });

    await test.step('3. Default order is newest first (-created_at): page 1 holds users 07, 06, 05', async () => {
      expect(page1.body.data.map((u) => u.id)).toEqual([created[6].id, created[5].id, created[4].id]);
    });

    await test.step('4. GET with page[after]=next_cursor: users 04, 03, 02, has_more true', async () => {
      page2 = await api.users.list({ ...q, 'page[after]': page1.body.meta.next_cursor! });
      verify(page2).hasStatus(HTTP.OK);
      expect(page2.body.data.map((u) => u.id)).toEqual([created[3].id, created[2].id, created[1].id]);
      expect(page2.body.meta.has_more).toBe(true);
    });

    await test.step('5. Following the rel="next" URL of page 1 gives exactly page 2', async () => {
      const res = await api.users.follow(links(page1).next);
      expect(res.body.data.map((u) => u.id)).toEqual(page2.body.data.map((u) => u.id));
    });

    await test.step('6. Last page: user 01 only, has_more false, next_cursor null, no rel="next"', async () => {
      page3 = await api.users.list({ ...q, 'page[after]': page2.body.meta.next_cursor! });
      expect(page3.body.data.map((u) => u.id)).toEqual([created[0].id]);
      expect(page3.body.meta).toEqual({ has_more: false, next_cursor: null, total: null });
      expect(links(page3).next).toBeUndefined();
    });

    await test.step('7. All pages together: each of the 7 users exactly once', async () => {
      const ids = [page1, page2, page3].flatMap((p) => p.body.data.map((u) => u.id));
      expect(ids.length).toBe(7);
      expect(new Set(ids)).toEqual(new Set(created.map((u) => u.id)));
    });

    await test.step('8. A user created after page 1 was read does not shift the walk: page 1\'s cursor still returns 04, 03, 02', async () => {
      created.push(await shop.createUser({ name: `Pager ${tag} 08`, email: `p8-${tag}@example.com` }));
      const res = await api.users.list({ ...q, 'page[after]': page1.body.meta.next_cursor! });
      expect(res.body.data.map((u) => u.id)).toEqual(page2.body.data.map((u) => u.id));
    });

    await test.step('9. page[count]=true adds meta.total: 8', async () => {
      const res = await api.users.list({ ...q, 'page[count]': 'true' });
      expect(res.body.meta.total).toBe(8);
    });

    await test.step('10. sort=name&page[size]=5: 01..05 then 06..08 by following the cursor', async () => {
      const a = await api.users.list({ search: tag, sort: 'name', 'page[size]': 5 });
      nameCursor = a.body.meta.next_cursor!;
      const b = await api.users.list({ search: tag, sort: 'name', 'page[size]': 5, 'page[after]': nameCursor });
      expect([...a.body.data, ...b.body.data].map((u) => u.name.slice(-2))).toEqual(['01', '02', '03', '04', '05', '06', '07', '08']);
    });

    await test.step('11. sort=-name: 08 first, 01 last', async () => {
      const res = await api.users.list({ search: tag, sort: '-name', 'page[size]': 8 });
      expect(res.body.data.map((u) => u.name.slice(-2))).toEqual(['08', '07', '06', '05', '04', '03', '02', '01']);
    });

    await test.step('12. The sort=name cursor sent with sort=-name: 400 "page[after] is not a cursor of this query..."', async () => {
      verify(await api.users.list({ search: tag, sort: '-name', 'page[size]': 5, 'page[after]': nameCursor }))
        .isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.BAD_CURSOR });
    });

    await test.step('13. The same cursor with only a different page[size] is accepted: 200 (page size is not part of the query)', async () => {
      const res = await api.users.list({ search: tag, sort: 'name', 'page[size]': 2, 'page[after]': nameCursor });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((u) => u.name.slice(-2))).toEqual(['06', '07']);
    });

    await test.step('14. Offset paging page[number]=2&page[size]=3&sort=name: 04, 05, 06; total 8; next_cursor null; Link first, prev, next, last', async () => {
      const res = await api.users.list({ search: tag, sort: 'name', 'page[size]': 3, 'page[number]': 2 });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.map((u) => u.name.slice(-2))).toEqual(['04', '05', '06']);
      expect(res.body.meta).toEqual({ has_more: true, next_cursor: null, total: 8 });
      expect(Object.keys(links(res)).sort()).toEqual(['first', 'last', 'next', 'prev']);
    });

    await test.step('15. page[number]=3: 07, 08, has_more false', async () => {
      const res = await api.users.list({ search: tag, sort: 'name', 'page[size]': 3, 'page[number]': 3 });
      expect(res.body.data.map((u) => u.name.slice(-2))).toEqual(['07', '08']);
      expect(res.body.meta.has_more).toBe(false);
    });

    await test.step('16. page[number] together with page[after]: 400 "Send page[number] or page[after], not both."', async () => {
      verify(await api.users.list({ search: tag, 'page[number]': 1, 'page[after]': nameCursor })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.BOTH_PAGINGS });
    });

    await test.step('17. page[size] 0 and 101: 400 "Parameter page[size] is not valid: "; page[size] 100: 200', async () => {
      for (const size of [0, 101]) verify(await api.users.list({ search: tag, 'page[size]': size })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('page[size]') });
      verify(await api.users.list({ search: tag, 'page[size]': 100 })).hasStatus(HTTP.OK);
    });

    await test.step('18. A made-up cursor ("garbage"): 400 "page[after] is not a cursor of this query..."', async () => {
      verify(await api.users.list({ search: tag, 'page[after]': 'garbage' })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.BAD_CURSOR });
    });

    await test.step('19. sort=password: 400 "Parameter sort is not valid: "; filter[status]=paused: 400 "Parameter filter is not valid: "', async () => {
      verify(await api.users.list({ sort: 'password' })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('sort') });
      verify(await api.users.list({ 'filter[status]': 'paused' })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('filter') });
    });

    await test.step('20. Make users 02 and 05 inactive, then search + filter[status]=inactive: exactly those two', async () => {
      for (const i of [1, 4]) verify(await api.users.patch(created[i].id, { status: 'inactive' })).hasStatus(HTTP.OK);
      const res = await api.users.list({ search: tag, 'filter[status]': 'inactive', sort: 'name' });
      expect(res.body.data.map((u) => u.id)).toEqual([created[1].id, created[4].id]);
    });

    await test.step('21. filter[email]=<user 03 email>: exactly user 03; an unknown parameter foo=bar is ignored: 200', async () => {
      const res = await api.users.list({ 'filter[email]': created[2].email });
      expect(res.body.data.map((u) => u.id)).toEqual([created[2].id]);
      const extra = await api.users.list({ search: tag, foo: 'bar' });
      verify(extra).hasStatus(HTTP.OK);
      expect(extra.body.data.length).toBe(8);
    });
  });
});
