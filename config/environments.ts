import 'dotenv/config';

/**
 * Live GoRest v3 environment (https://gorest.co.in/public/v3).
 * Every value can be overridden in .env (see .env.example). The token is read ONLY from the
 * environment (.env or a CI secret) and is never written to code, reports or logs.
 */
export const env = {
  name: 'live',
  baseURL: (process.env.BASE_URL ?? 'https://gorest.co.in/public/v3').replace(/\/+$/, ''),

  /** Your GoRest token (all scopes). Empty when not set; the global setup stops the run with a clear message. */
  token: (process.env.GOREST_TOKEN ?? '').trim(),

  /** Response-time target per request (ms). A slow answer is a warning unless STRICT_SLA=true. */
  responseTimeSlaMs: Number(process.env.RESPONSE_TIME_SLA_MS ?? 3000),
  strictSla: process.env.STRICT_SLA === 'true',

  requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS ?? 30_000),
  testTimeoutMs: Number(process.env.TEST_TIMEOUT_MS ?? 180_000),
  /** One worker: the tests share one account (one rate limit, one set of caps). */
  workers: Number(process.env.WORKERS ?? 1),

  /** 502/504 come from the CDN, never from the API; such a request is retried this many times. */
  maxGatewayRetries: Number(process.env.MAX_GATEWAY_RETRIES ?? 2),
  /** Orders cannot be deleted (cap 200 per account): the run needs at least this many free slots. */
  minFreeOrderSlots: Number(process.env.MIN_FREE_ORDER_SLOTS ?? 30),
} as const;

export const TOKEN_MISSING_HELP =
  'GOREST_TOKEN is not set. Create a token at https://gorest.co.in/my/tokens, copy .env.example to .env ' +
  'and put the token there (GOREST_TOKEN=...). The file must be named exactly ".env".';
