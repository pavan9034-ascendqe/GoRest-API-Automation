import { test, expect } from '../../src/fixtures';
import { verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, HTTP, TAG } from '../../src/constants';
import type { Category, Country, Currency } from '../../src/api';
import { randomUuid } from '../../src/utils/random';

test.describe('GR-API-021 Reference data is read-only, public, and filterable', () => {
  test(`GR-API-021 Reference data behavior ${TAG.REGRESSION}`, async ({ api, anon }) => {
    let books: Category;

    await test.step('1. List categories and verify the complete sorted reference collection', async () => {
      const res = await api.categories.list({ 'page[size]': 100 });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.data).toHaveLength(8);
      expect(res.body.data.map((category) => category.name)).toEqual([...res.body.data.map((category) => category.name)].sort((a, b) => a.localeCompare(b)));
      expect(res.body.data[0].name).toBe('Books');
      for (const category of res.body.data) {
        expect(Object.keys(category).sort()).toEqual(['description', 'id', 'name', 'slug']);
        expect(category.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      }
      books = res.body.data.find((category) => category.slug === 'books')!;
      expect(books.name).toBe('Books');
    });

    await test.step('2. Search categories and return only requested sparse fields', async () => {
      const res = await api.categories.list({ search: 'book', 'fields[categories]': 'name,slug' });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toEqual({ id: books.id, name: 'Books', slug: 'books' });
      expect(Object.keys(res.body.data[0]).sort()).toEqual(['id', 'name', 'slug']);
    });

    await test.step('3. Read the Books category anonymously and verify public data matches', async () => {
      const res = await anon.categories.get(books.id);
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body).toEqual(books);
    });

    await test.step('4. Reject a malformed category ID', async () => {
      verify(await api.categories.get('abc')).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('id') });
    });

    await test.step('5. Return not found for an unknown category UUID', async () => {
      verify(await api.categories.get(randomUuid())).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });

    await test.step('6. Reject category creation and report allowed methods', async () => {
      const res = await api.categories.create({ name: 'x' });
      verify(res).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('POST') }).hasHeader('allow', 'GET, HEAD');
    });

    await test.step('7. Read India by lowercase code and verify its exact reference fields', async () => {
      const res = await api.countries.get('in');
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body).toEqual({ alpha3: 'IND', calling_code: '+91', code: 'IN', currency_code: 'INR', name: 'India', numeric_code: '356', region: 'Asia' });
      expect(Object.keys(res.body).sort()).toEqual(['alpha3', 'calling_code', 'code', 'currency_code', 'name', 'numeric_code', 'region']);
    });

    await test.step('8. Include and verify India currency details', async () => {
      const res = await api.countries.get('IN', { query: { include: 'currency' } });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.currency).toEqual({ code: 'INR', minor_unit: 2, name: 'Indian Rupee', symbol: '₹' });
      expect(Object.keys(res.body.currency!).sort()).toEqual(['code', 'minor_unit', 'name', 'symbol']);
    });

    await test.step('9. Verify Antarctica permits null calling code, currency, and region', async () => {
      const res = await api.countries.get('AQ');
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.name).toBe('Antarctica');
      expect(res.body.calling_code).toBeNull();
      expect(res.body.currency_code).toBeNull();
      expect(res.body.region).toBeNull();
    });

    await test.step('10. Distinguish an unknown country from an invalid three-letter code', async () => {
      verify(await api.countries.get('XX')).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
      verify(await api.countries.get('IND')).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('code') });
    });

    await test.step('11. Count countries while requesting a single result', async () => {
      const res = await api.countries.list({ 'page[size]': 1, 'page[count]': true });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.meta.total).toBe(249);
      expect(res.body.meta.has_more).toBe(true);
      expect(res.body.data).toHaveLength(1);
    });

    await test.step('12. Filter and count Oceania countries', async () => {
      const res = await api.countries.list({ 'filter[region]': 'Oceania', 'page[size]': 100, 'page[count]': true });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.meta.total).toBe(29);
      expect(res.body.data).toHaveLength(29);
      expect(res.body.data.every((country) => country.region === 'Oceania')).toBe(true);
    });

    await test.step('13. Match country currency filter without regard to case', async () => {
      const res = await api.countries.list({ 'filter[currency_code]': 'inr' });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].code).toBe('IN');
    });

    await test.step('14. Sort countries by descending code', async () => {
      const res = await api.countries.list({ sort: '-code', 'page[size]': 3 });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.data.map((country) => country.code)).toEqual(['ZW', 'ZM', 'ZA']);
    });

    await test.step('15. Reject an unsupported country region filter', async () => {
      verify(await api.countries.list({ 'filter[region]': 'Mars' })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('filter') });
    });

    await test.step('16. Count currencies while requesting a single result', async () => {
      const res = await api.currencies.list({ 'page[size]': 1, 'page[count]': true });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.meta.total).toBe(155);
      expect(res.body.data).toHaveLength(1);
    });

    await test.step('17. Read JPY by lowercase code and verify its exact fields', async () => {
      const res = await api.currencies.get('jpy');
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body).toEqual({ code: 'JPY', minor_unit: 0, name: 'Yen', symbol: '¥' });
      expect(Object.keys(res.body).sort()).toEqual(['code', 'minor_unit', 'name', 'symbol']);
    });

    await test.step('18. Filter currencies by three minor-unit digits', async () => {
      const res = await api.currencies.list({ 'filter[minor_unit]': 3, 'page[size]': 100 });
      verify(res).hasStatus(HTTP.OK).isJson();
      expect(res.body.data.map((currency) => currency.code).sort()).toEqual(['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']);
      expect(res.body.data.every((currency) => currency.minor_unit === 3)).toBe(true);
    });

    await test.step('19. Reject a minor-unit filter outside the supported range', async () => {
      verify(await api.currencies.list({ 'filter[minor_unit]': 5 })).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: DETAIL.badParam('filter') });
    });

    await test.step('20. Return not found for an unknown currency and reject currency deletion', async () => {
      verify(await api.currencies.get('ZZZ')).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
      const res = await api.currencies.remove('INR');
      verify(res).isProblem(HTTP.METHOD_NOT_ALLOWED, CODE.METHOD_NOT_ALLOWED, { detail: DETAIL.notAllowed('DELETE') }).hasHeader('allow', 'GET, HEAD');
    });

    await test.step('21. Honor requested currency sparse fields and reject unknown fields', async () => {
      const sparse = await api.currencies.get('INR', { query: { 'fields[currencies]': 'code' } });
      verify(sparse).hasStatus(HTTP.OK).isJson();
      expect(sparse.body).toEqual({ code: 'INR' });
      const invalid = await api.currencies.get('INR', { query: { 'fields[currencies]': 'bogus' } });
      verify(invalid).isProblem(HTTP.BAD_REQUEST, CODE.INVALID_PARAMETER, { detail: 'fields names an unknown field: bogus.' });
    });

    await test.step('22. Verify country response and ETag are identical with or without a token, and support conditional GET', async () => {
      const headers = { 'Accept-Encoding': 'identity' };
      const authenticated = await api.countries.get('IN', { headers });
      const anonymous = await anon.countries.get('IN', { headers });
      verify(authenticated).hasStatus(HTTP.OK).isJson().hasHeader('etag');
      verify(anonymous).hasStatus(HTTP.OK).isJson().hasHeader('etag', authenticated.headers.etag);
      expect(anonymous.body).toEqual(authenticated.body);
      const notModified = await anon.countries.get('IN', { ifNoneMatch: authenticated.headers.etag, headers });
      verify(notModified).hasStatus(HTTP.NOT_MODIFIED).hasNoBody().hasHeader('etag', authenticated.headers.etag);
    });
  });
});
