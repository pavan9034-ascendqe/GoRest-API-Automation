import { expect, test } from '@playwright/test';
import { env } from '../../config/environments';
import { CONTENT_TYPE, TITLE } from '../constants';
import type { ApiResponse } from '../core/ApiResponse';
import type { FieldError, Problem } from '../api/models';
import { problemSchema } from '../schemas';
import { validateSchema } from './schemaValidator';

export interface ProblemExpectation {
  detail?: string | RegExp;
  /** Expected errors[] in this exact order. */
  errors?: FieldError[];
  /** Expected errors[] in any order. */
  errorsInAnyOrder?: FieldError[];
}

/**
 * Fluent, reusable response assertions. Every failure message includes the request and the
 * response, so a red test explains itself.
 *
 *   verify(res).hasStatus(201).isJson().matchesSchema(userSchema).respondsWithinSla();
 *   verify(res).isProblem(422, 'validation_failed', { errors: [{ pointer: '/name', code: 'required', detail: 'is required' }] });
 */
export class ApiAssert<T> {
  constructor(private readonly res: ApiResponse<T>) {}

  private context(): string {
    return `${this.res.method} ${this.res.url} -> ${this.res.status}\nBody: ${this.res.text.slice(0, 800)}`;
  }

  hasStatus(expected: number): this {
    expect(this.res.status, `Unexpected status\n${this.context()}`).toBe(expected);
    return this;
  }

  hasContentType(pattern: RegExp): this {
    expect(this.res.headers['content-type'] ?? '', `Unexpected Content-Type\n${this.context()}`).toMatch(pattern);
    return this;
  }

  isJson(): this {
    return this.hasContentType(CONTENT_TYPE.JSON);
  }

  hasNoBody(): this {
    expect(this.res.text, `Expected an empty body\n${this.context()}`).toBe('');
    return this;
  }

  matchesSchema(schema: object): this {
    const { valid, errors } = validateSchema(this.res.body, schema);
    expect(valid, `Schema validation failed:\n${errors}\n${this.context()}`).toBe(true);
    return this;
  }

  bodyMatches(partial: Record<string, unknown>): this {
    expect(this.res.body as object, this.context()).toMatchObject(partial);
    return this;
  }

  hasHeader(name: string, pattern?: RegExp | string): this {
    const value = this.res.headers[name.toLowerCase()];
    expect(value, `Missing header "${name}"\n${this.context()}`).toBeDefined();
    if (pattern instanceof RegExp) expect(value, this.context()).toMatch(pattern);
    else if (pattern !== undefined) expect(value, this.context()).toBe(pattern);
    return this;
  }

  lacksHeader(name: string): this {
    expect(this.res.headers[name.toLowerCase()], `Unexpected header "${name}"\n${this.context()}`).toBeUndefined();
    return this;
  }

  /**
   * RFC 9457 Problem Details exactly as GoRest sends them: status, application/problem+json, schema,
   * code, title, type URL ending in #code, instance = request path, request_id = X-Request-Id header.
   */
  isProblem(status: number, code: string, exp: ProblemExpectation = {}): this {
    this.hasStatus(status).hasContentType(CONTENT_TYPE.PROBLEM).matchesSchema(problemSchema);
    const p = this.res.body as unknown as Problem;
    const path = new URL(this.res.url).pathname;
    expect(p.status, this.context()).toBe(status);
    expect(p.code, this.context()).toBe(code);
    expect(p.type, this.context()).toBe(`https://www.gorest.co.in/docs/api/errors#${code}`);
    if (TITLE[status]) expect(p.title, this.context()).toBe(TITLE[status]);
    expect(p.instance, this.context()).toBe(path);
    expect(p.request_id, `request_id must equal the X-Request-Id header\n${this.context()}`).toBe(this.res.headers['x-request-id']);
    if (exp.detail instanceof RegExp) expect(p.detail, this.context()).toMatch(exp.detail);
    else if (exp.detail !== undefined) expect(p.detail, this.context()).toBe(exp.detail);
    if (exp.errors) expect(p.errors, this.context()).toEqual(exp.errors);
    if (exp.errorsInAnyOrder) {
      const sort = (e: FieldError[]) => [...e].sort((a, b) => a.pointer.localeCompare(b.pointer));
      expect(sort(p.errors ?? []), this.context()).toEqual(sort(exp.errorsInAnyOrder));
    }
    return this;
  }

  /** 422 validation_failed with exactly these field errors (in order). */
  isValidationError(errors: FieldError[], detail?: string): this {
    return this.isProblem(422, 'validation_failed', { errors, detail });
  }

  /**
   * Response-time check. By default a slow response is recorded as an "sla-warning" annotation
   * without failing the test (live latency depends on your network). STRICT_SLA=true makes it fail.
   */
  respondsWithinSla(maxMs: number = env.responseTimeSlaMs): this {
    const msg = `Response took ${this.res.durationMs} ms (SLA ${maxMs} ms): ${this.res.method} ${this.res.url}`;
    if (env.strictSla) {
      expect(this.res.durationMs, `${msg}\n${this.context()}`).toBeLessThanOrEqual(maxMs);
    } else if (this.res.durationMs > maxMs) {
      test.info().annotations.push({ type: 'sla-warning', description: msg });
      console.warn(`[sla-warning] ${msg}`);
    }
    return this;
  }
}

export const verify = <T>(res: ApiResponse<T>) => new ApiAssert(res);

/** Notes in the report that a step relies on observed live behaviour (see src/constants/observations.ts). */
export function observed(note: string): void {
  const info = test.info();
  if (!info.annotations.some((a) => a.type === 'observed' && a.description === note)) info.annotations.push({ type: 'observed', description: note });
}

/** Shorthand for one field error. */
export const fieldError = (pointer: string, code: string, detail: string): FieldError => ({ pointer, code, detail });
