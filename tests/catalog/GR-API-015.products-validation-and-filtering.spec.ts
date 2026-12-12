import { test, expect } from '../../src/fixtures';
import { fieldError, verify } from '../../src/assertions/ApiAssert';
import { CODE, DETAIL, FIELD_CODE, FIELD_DETAIL, HTTP, TAG } from '../../src/constants';
import { productBody } from '../../src/data/factories';
import type { Category, Product } from '../../src/api';
import { listOf, productSchema } from '../../src/schemas';
import { etagVersion, strongEtag } from '../../src/utils/etag';
import { randomUuid, uniqueTag } from '../../src/utils/random';

/** GR-API-015 - Product validation, SKU uniqueness, immutable currency, and catalog queries. */
test.describe('GR-API-015 Products are validated, unique by sku, fixed in currency and filterable', () => {
  test(`GR-API-015 validates products and supports catalog queries ${TAG.REGRESSION} ${TAG.NEGATIVE}`, async ({ api, shop }) => {
    const tag = uniqueTag('product');
    let books: Category;
    let electronics: Category;
    let primary: Product;
    let noStock: Product;
    let zeroPrice: Product;
    let euro: Product;

    await test.step('1. POST a valid INR product in books with stock: 201, empty description and INR currency', async () => {
      books = await shop.booksCategory();
      const res = await api.products.create(productBody({
        categoryId: books.id,
        sku: `BK-${tag}`,
        name: `Book ${tag}`,
        priceMinor: 49_900,
        currency: 'INR',
        stock: 5,
        description: '',
      }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      primary = res.body;
      expect(primary).toMatchObject({ sku: `BK-${tag}`, name: `Book ${tag}`, description: '', currency: 'INR', stock: 5, category_id: books.id, price_minor: 49_900 });
    });

    await test.step('2. POST the same SKU again: 409 conflict with the duplicate-SKU detail', async () => {
      const body = productBody({ categoryId: books.id, sku: `BK-${tag}`, name: `Duplicate ${tag}`, currency: 'INR' });
      verify(await api.products.create(body)).isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_SKU });
    });

    await test.step('3. POST a SKU containing a space: 422 invalid format on /sku', async () => {
      const body = productBody({ categoryId: books.id, sku: `BK ${tag}`, name: `Bad SKU ${tag}`, currency: 'INR' });
      verify(await api.products.create(body)).isValidationError([fieldError('/sku', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT)]);
    });

    await test.step('4. POST a valid product without stock: 201 and stock is null', async () => {
      const res = await api.products.create(productBody({
        categoryId: books.id,
        sku: `BK-${tag}-nostock`,
        name: `No Stock ${tag}`,
        priceMinor: 1_200,
        currency: 'INR',
      }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      noStock = res.body;
      expect(noStock).toMatchObject({ sku: `BK-${tag}-nostock`, name: `No Stock ${tag}`, stock: null, currency: 'INR', price_minor: 1_200 });
    });

    await test.step('5. POST stock -1: 422 invalid on /stock', async () => {
      const body = { ...productBody({ categoryId: books.id, sku: `${tag}-badstock`, name: `Bad Stock ${tag}` }), stock: -1 };
      verify(await api.products.create(body)).isValidationError([fieldError('/stock', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
    });

    await test.step('6. POST price_minor -1: 422 invalid on /price_minor', async () => {
      const body = { ...productBody({ categoryId: books.id, sku: `${tag}-negativeprice`, name: `Negative Price ${tag}` }), price_minor: -1 };
      verify(await api.products.create(body)).isValidationError([fieldError('/price_minor', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
    });

    await test.step('7. POST price_minor 0: 201 and exact zero price', async () => {
      const res = await api.products.create(productBody({
        categoryId: books.id,
        sku: `${tag}-zero`,
        name: `Zero Price ${tag}`,
        priceMinor: 0,
        currency: 'INR',
        stock: 2,
      }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      zeroPrice = res.body;
      expect(zeroPrice).toMatchObject({ sku: `${tag}-zero`, name: `Zero Price ${tag}`, price_minor: 0, currency: 'INR', stock: 2 });
    });

    await test.step('8. POST currency xyz: 422 not_found with the missing-currency Problem Details', async () => {
      const body = productBody({ categoryId: books.id, sku: `${tag}-badcurrency`, name: `Bad Currency ${tag}`, currency: 'xyz' });
      verify(await api.products.create(body)).isValidationError(
        [fieldError('/currency', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('currency'))],
        DETAIL.MISSING_REF,
      );
    });

    await test.step('9. POST a random category UUID: 422 not_found on /category_id', async () => {
      const body = productBody({ categoryId: randomUuid(), sku: `${tag}-badcategory`, name: `Bad Category ${tag}` });
      verify(await api.products.create(body)).isValidationError(
        [fieldError('/category_id', FIELD_CODE.NOT_FOUND, DETAIL.noSuch('category'))],
        DETAIL.MISSING_REF,
      );
    });

    await test.step('10. POST a whitespace-only name: 422 invalid format on /name', async () => {
      const body = productBody({ categoryId: books.id, sku: `${tag}-blankname`, name: '  ' });
      verify(await api.products.create(body)).isValidationError([fieldError('/name', FIELD_CODE.INVALID, FIELD_DETAIL.FORMAT)]);
    });

    await test.step('11. POST lowercase eur: 201 and normalized EUR currency', async () => {
      const res = await api.products.create(productBody({
        categoryId: books.id,
        sku: `${tag}-eur`,
        name: `Euro Product ${tag}`,
        priceMinor: 700,
        currency: 'eur',
      }));
      verify(res).hasStatus(HTTP.CREATED).matchesSchema(productSchema);
      shop.track('products', res.body.id);
      euro = res.body;
      expect(euro).toMatchObject({ sku: `${tag}-eur`, name: `Euro Product ${tag}`, currency: 'EUR', price_minor: 700 });
    });

    await test.step('12. PATCH currency to USD: 422 unknown field on /currency', async () => {
      verify(await api.products.patch(primary.id, { currency: 'USD' }))
        .isValidationError([fieldError('/currency', FIELD_CODE.UNKNOWN, FIELD_DETAIL.UNKNOWN)]);
    });

    await test.step('13. PATCH the SKU to another test product SKU: 409 conflict', async () => {
      verify(await api.products.patch(primary.id, { sku: zeroPrice.sku }))
        .isProblem(HTTP.CONFLICT, CODE.CONFLICT, { detail: DETAIL.DUP_SKU });
    });

    await test.step('14. PATCH stock to 1000001: 422 invalid on /stock', async () => {
      verify(await api.products.patch(primary.id, { stock: 1_000_001 }))
        .isValidationError([fieldError('/stock', FIELD_CODE.INVALID, FIELD_DETAIL.NOT_VALID)]);
    });

    await test.step('15. PATCH stock to null with the current strong ETag: 200, stock null, and version advances', async () => {
      const current = await api.products.get(primary.id);
      verify(current).hasStatus(HTTP.OK).matchesSchema(productSchema);
      expect(etagVersion(current.headers.etag)).toBe(1);
      const patched = await api.products.patch(primary.id, { stock: null }, { ifMatch: strongEtag(current.headers.etag) });
      verify(patched).hasStatus(HTTP.OK).matchesSchema(productSchema);
      expect(patched.body.stock).toBeNull();
      expect(etagVersion(patched.headers.etag)).toBe(2);
    });

    await test.step('16. GET the primary product including category: 200 with exactly the books category fields', async () => {
      const res = await api.products.get(primary.id, { query: { include: 'category' } });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.id).toBe(primary.id);
      const category = (res.body as Product & { category: Category }).category;
      expect(category).toMatchObject({ id: books.id, name: books.name, slug: 'books' });
      expect(Object.keys(category).sort()).toEqual(['description', 'id', 'name', 'slug']);
    });

    await test.step('17. GET products searched by tag with sparse fields: each item has only id, name, price_minor', async () => {
      const res = await api.products.list({ search: tag, 'fields[products]': 'name,price_minor' });
      verify(res).hasStatus(HTTP.OK);
      expect(res.body.data.length).toBeGreaterThan(0);
      for (const item of res.body.data) {
        expect(Object.keys(item).sort()).toEqual(['id', 'name', 'price_minor']);
        expect(item.name).toContain(tag);
      }
    });

    await test.step('18. GET products filtered by lowercase inr: only this test’s three INR products', async () => {
      const res = await api.products.list({ search: tag, 'filter[currency]': 'inr' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(productSchema));
      expect(res.body.data.map((product) => product.id).sort()).toEqual([primary.id, noStock.id, zeroPrice.id].sort());
      expect(res.body.data.every((product) => product.currency === 'INR')).toBe(true);
    });

    await test.step('19. GET products filtered by electronics category: 200 and an empty list', async () => {
      const categories = await api.categories.list({ 'page[size]': 100 });
      verify(categories).hasStatus(HTTP.OK);
      const found = categories.body.data.find((category) => category.slug === 'electronics');
      expect(found, 'seed category "electronics" must exist').toBeDefined();
      electronics = found!;
      const res = await api.products.list({ search: tag, 'filter[category_id]': electronics.id });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(productSchema));
      expect(res.body.data).toEqual([]);
    });

    await test.step('20. GET products sorted by descending price_minor: highest price first', async () => {
      const res = await api.products.list({ search: tag, sort: '-price_minor' });
      verify(res).hasStatus(HTTP.OK).matchesSchema(listOf(productSchema));
      expect(res.body.data.map((product) => product.id)).toEqual([primary.id, noStock.id, euro.id, zeroPrice.id]);
      expect(res.body.data.map((product) => product.price_minor)).toEqual([49_900, 1_200, 700, 0]);
    });

    await test.step('21. DELETE the primary product and GET it: 204 then 404 not_found', async () => {
      verify(await api.products.remove(primary.id)).hasStatus(HTTP.NO_CONTENT).hasNoBody();
      verify(await api.products.get(primary.id)).isProblem(HTTP.NOT_FOUND, CODE.NOT_FOUND, { detail: DETAIL.NOT_FOUND });
    });
  });
});
