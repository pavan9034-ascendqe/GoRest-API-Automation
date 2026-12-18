import { BaseApiClient, type Query } from '../core/BaseApiClient';
import type { ApiResponse } from '../core/ApiResponse';
import type { List } from './models';

export interface WriteOptions {
  /** Idempotency-Key header (POST only). */
  idempotencyKey?: string;
  /** If-Match header (PATCH/DELETE): the strong ETag the change is based on. */
  ifMatch?: string;
  /** Prefer header, e.g. "return=minimal" (PATCH). */
  prefer?: string;
  headers?: Record<string, string>;
}
export interface ReadOptions {
  query?: Query;
  /** If-None-Match header: answers 304 with no body when the item is unchanged. */
  ifNoneMatch?: string;
  headers?: Record<string, string>;
}

/**
 * One client per collection (users, posts, products, carts, cart-items, orders...).
 * Every method returns the raw ApiResponse, so a test can assert the status first.
 */
export class ResourceApi<T, TCreate = Partial<T>, TPatch = Partial<T>> extends BaseApiClient {
  protected path = '';

  static of<T, C = Partial<T>, P = Partial<T>>(path: string, ...args: ConstructorParameters<typeof BaseApiClient>): ResourceApi<T, C, P> {
    const api = new ResourceApi<T, C, P>(...args);
    api.path = path;
    return api;
  }

  itemPath(id: string): string {
    return `${this.path}/${id}`;
  }

  list(query: Query = {}, opts: Omit<ReadOptions, 'query'> = {}): Promise<ApiResponse<List<T>>> {
    return this.send('GET', this.path, { query, headers: { ...this.readHeaders(opts), ...opts.headers } });
  }

  /** Follows a URL taken from a Link header (already holds its query string). */
  follow(linkUrl: string): Promise<ApiResponse<List<T>>> {
    const u = new URL(linkUrl, BaseApiClient.url('/'));
    return this.send('GET', `${u.origin}${u.pathname}${u.search}`);
  }

  get(id: string, opts: ReadOptions = {}): Promise<ApiResponse<T>> {
    return this.send('GET', this.itemPath(id), { query: opts.query, headers: { ...this.readHeaders(opts), ...opts.headers } });
  }

  create(body: TCreate | Record<string, unknown>, opts: WriteOptions = {}): Promise<ApiResponse<T>> {
    return this.send('POST', this.path, { body: { json: body }, headers: this.writeHeaders(opts) });
  }

  /** POST with a raw body and Content-Type (form data, malformed JSON...). */
  createRaw(raw: string | Buffer, contentType: string, opts: WriteOptions = {}): Promise<ApiResponse<T>> {
    return this.send('POST', this.path, { body: { raw, contentType }, headers: this.writeHeaders(opts) });
  }

  patch(id: string, body: TPatch | Record<string, unknown>, opts: WriteOptions = {}): Promise<ApiResponse<T>> {
    return this.send('PATCH', this.itemPath(id), { body: { json: body }, headers: this.writeHeaders(opts) });
  }

  remove(id: string, opts: WriteOptions = {}): Promise<ApiResponse<unknown>> {
    return this.send('DELETE', this.itemPath(id), { headers: this.writeHeaders(opts) });
  }

  private readHeaders(opts: ReadOptions): Record<string, string> {
    return opts.ifNoneMatch ? { 'If-None-Match': opts.ifNoneMatch } : {};
  }

  private writeHeaders(opts: WriteOptions): Record<string, string> {
    const h: Record<string, string> = { ...opts.headers };
    if (opts.idempotencyKey) h['Idempotency-Key'] = opts.idempotencyKey;
    if (opts.ifMatch) h['If-Match'] = opts.ifMatch;
    if (opts.prefer) h.Prefer = opts.prefer;
    return h;
  }
}
