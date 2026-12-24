import type { APIRequestContext } from '@playwright/test';
import { env } from '../../config/environments';
import type { AuthStrategy } from '../auth/Auth';
import { MEDIA } from '../constants';
import type { ApiLogger } from './ApiLogger';
import type { ApiResponse } from './ApiResponse';

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS' | 'PUT';
export type Query = Record<string, string | number | boolean>;

/** A request body: a JSON value, or raw text sent with an explicit Content-Type (form, malformed JSON...). */
export type Body = { json: unknown } | { raw: string; contentType: string };

export interface RequestOptions {
  auth?: AuthStrategy;
  query?: Query;
  body?: Body;
  /** Extra headers: If-Match, If-None-Match, Idempotency-Key, Prefer, Accept-Encoding... */
  headers?: Record<string, string>;
  /** Per-request timeout override in milliseconds; defaults to the configured request timeout. */
  timeout?: number;
}

const GATEWAY_ERRORS = new Set([502, 504]);

/**
 * The single place where HTTP happens. Endpoint clients extend it, so headers, auth, timing,
 * parsing, gateway retries and logging are written once.
 *
 * Every client is bound to one AuthStrategy (the main token by default). `as(auth)` on the facade
 * makes the same clients for another token (a scoped token, or no token at all).
 */
export abstract class BaseApiClient {
  constructor(
    protected readonly request: APIRequestContext,
    protected readonly logger: ApiLogger,
    protected readonly auth: AuthStrategy,
  ) {}

  /** Absolute URL for an API path such as "/users/{id}". */
  static url(path: string): string {
    return path.startsWith('http') ? path : `${env.baseURL}${path}`;
  }

  async send<T>(method: Method, path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { Accept: MEDIA.JSON, ...(opts.auth ?? this.auth).headers(), ...opts.headers };
    let data: string | Buffer | undefined;
    if (opts.body && 'json' in opts.body) {
      // A caller's own Content-Type wins (e.g. application/merge-patch+json on PATCH); else plain JSON.
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = MEDIA.JSON;
      data = JSON.stringify(opts.body.json);
    } else if (opts.body) {
      headers['Content-Type'] = opts.body.contentType;
      // A Buffer is sent byte for byte. A string with a JSON Content-Type that does not parse would be
      // JSON.stringify'd by Playwright (malformed JSON would arrive as a valid JSON string).
      data = Buffer.from(opts.body.raw, 'utf8');
    }
    const url = BaseApiClient.url(path);
    const params = opts.query ? Object.fromEntries(Object.entries(opts.query).map(([k, v]) => [k, String(v)])) : undefined;

    // 502/504 come from the CDN: the API never saw the request, so it is safe to send it again.
    let attempt = 0;
    let started = Date.now();
    const fire = () => this.request.fetch(url, { method, headers, params, data, timeout: opts.timeout ?? env.requestTimeoutMs, maxRedirects: 0 });
    let res = await fire();
    while (GATEWAY_ERRORS.has(res.status()) && attempt < env.maxGatewayRetries) {
      attempt++;
      console.warn(`[api] ${res.status()} on ${method} ${url}: retry ${attempt}/${env.maxGatewayRetries}`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      started = Date.now();
      res = await fire();
    }
    const durationMs = Date.now() - started;

    const text = method === 'HEAD' ? '' : await res.text();
    let body: unknown = text;
    if (/json/.test(res.headers()['content-type'] ?? '') && text.length) {
      try {
        body = JSON.parse(text);
      } catch {
        /* keep raw text */
      }
    }

    this.logger.add({
      timestamp: new Date(started).toISOString(),
      method,
      url: res.url(),
      requestHeaders: headers,
      requestBody: opts.body && 'json' in opts.body ? opts.body.json : data,
      status: res.status(),
      durationMs,
      responseHeaders: res.headers(),
      responseBody: body,
    });

    return { status: res.status(), body: body as T, text, headers: res.headers(), durationMs, url: res.url(), method };
  }
}
