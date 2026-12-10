# GoRest v3 API Automation

API test automation for the live **GoRest v3** API (https://gorest.co.in/public/v3), built with
**Playwright Test + TypeScript**. API only: no browser is used.

- 10 automated test cases (GR-API-001 to GR-API-010), each with 20+ steps.
- Test cases GR-API-011 to GR-API-020 have no script on purpose: they are written for SDET agents to automate with this framework.
- Every test creates its own rows with run-unique names, emails and skus, and deletes them afterwards.

## Quick start

```bash
npm ci
cp .env.example .env        # then put your token in .env: GOREST_TOKEN=...
npx playwright test         # all 10 test cases
npx playwright test tests/e2e/GR-API-001.checkout-money-and-stock.spec.ts   # one test case
npm run report              # open the HTML report
```

Requirements: Node.js 20 or newer and a GoRest token with all scopes (https://gorest.co.in/my/tokens).

### The token

- The token lives **only** in `.env` (git-ignored) or in a CI secret named `GOREST_TOKEN`.
- Never put it in code, test cases, specs, reports, chats or agent prompts. Reports mask it (`Bearer ***`).
- If it ever leaks, refresh it at https://gorest.co.in/my/tokens and update `.env`.
- The file must be named exactly `.env` (with the dot). On Linux it is hidden; press Ctrl+H in the file manager to see it.

### Account capacity

Each GoRest account has caps (users 100, products 100, carts 50, orders 200, ...). **Orders can never be
deleted**, so every run uses up some of the 200 order slots (about 15 per full run of the 10 automated tests).

| Command | What it does |
| --- | --- |
| `npm run data:status` | Shows counts and caps of your account |
| `npm run data:reset -- --yes` | Deletes ALL your own v3 rows (users, posts, comments, tasks, products, carts, orders). Tokens stay. |

The global setup stops the run before it starts when fewer than `MIN_FREE_ORDER_SLOTS` (30) order slots are left.

## Scripts

| Command | What it runs |
| --- | --- |
| `npm test` | Everything |
| `npm run test:smoke` | `@smoke` (GR-API-001) |
| `npm run test:regression` | `@regression` |
| `npm run test:concurrency` | `@concurrency` (GR-API-003, 004, 005) |
| `npm run test:security` | `@security` (GR-API-009) |
| `npm run test:negative` | `@negative` |
| `npm run typecheck` | TypeScript check |

## Project structure

```
config/environments.ts        all settings (BASE_URL, token from .env, timeouts, SLA, workers, order slots)
src/
  core/                       BaseApiClient (single place where HTTP happens), ApiResponse, ApiLogger (masks tokens)
  api/                        ResourceApi (list/get/create/patch/remove with If-Match, If-None-Match,
                              Idempotency-Key, Prefer), GoRestApi facade (+ .as(auth) for other tokens), models
  auth/Auth.ts                Auth.bearer / Auth.none / Auth.raw
  services/ShopService.ts     business steps: users, products, carts, lines, orders, stock checks (all tracked for cleanup)
  data/factories.ts           valid request bodies with fixed values (only email/sku are unique)
  assertions/                 verify(res).hasStatus().isProblem().isValidationError().matchesSchema()...
  schemas/                    strict JSON schemas (User, Product, Cart, CartItem, Order, OrderItem, AccessToken, Problem, lists)
  constants/                  HTTP codes, Problem codes/details, field error codes, tags, observed live behaviour
  utils/                      ResourceTracker (cleanup), etag helpers, run-unique values
  fixtures/                   Playwright fixtures (logger -> api/anon -> shop) and the global setup (token + capacity check)
scripts/my-data.mjs           data:status / data:reset
tests/
  e2e/          GR-API-001  checkout end to end (money, stock, lifecycle)
  orders/       GR-API-002  order state machine
  concurrency/  GR-API-003  ETag optimistic concurrency, GR-API-005 last-units stock race
  idempotency/  GR-API-004  Idempotency-Key
  carts/        GR-API-006  cart rules
  integrity/    GR-API-007  delete cascades
  pagination/   GR-API-008  cursor and offset pagination
  security/     GR-API-009  scoped access tokens
  contract/     GR-API-010  Problem Details contract
```

## How the framework behaves

- **Cleanup**: rows created through `shop` (or registered with `shop.track(...)`) are deleted after the test, children first, even when the test fails. Tokens a test makes are revoked. Orders cannot be deleted.
- **Reports**: HTML (`reports/html`), JUnit (`reports/junit/results.xml`), JSON (`reports/json/results.json`). Each test attaches `api-log.json` with every request and response (tokens masked).
- **Observed behaviour**: where a test relies on live behaviour that the OpenAPI text does not state, it adds an `observed` annotation (`src/constants/observations.ts`).
- **Response time**: each response can be compared with `RESPONSE_TIME_SLA_MS` (3 s). A slow response adds an `sla-warning` annotation; `STRICT_SLA=true` makes it fail.
- **Retries**: only CDN gateway errors (502/504) are retried. No test is retried.
- **Parallelism**: one worker (one account = one rate limit of 600 calls/minute and one set of caps).

## Things to know about the live API

- Create answers return the row itself (not wrapped); lists return `{ data, meta: { has_more, next_cursor, total } }`.
- Errors are RFC 9457 Problem Details (`application/problem+json`) with `code`, `request_id` and, for validation, `errors[{pointer, code, detail}]`.
- **ETags**: rows are versioned `"1"`, `"2"`, ... Compressed 200 answers (GET, PATCH) carry the weak form `W/"2"`. `If-Match` needs the strong form `"2"`: drop `W/` (see `src/utils/etag.ts`). `W/"2"` in If-Match answers 412.
- **Stock** is checked only when an order is placed (carts accept any quantity). A cancel puts stock back; a refund does not. `stock: null` means untracked.
- **Order lifecycle**: pending -> paid | cancelled; paid -> fulfilled | refunded; fulfilled -> refunded. Orders cannot be deleted (405).
- **Deletes cascade**: product -> its cart lines (order lines keep sku/name/prices, `product_id` null); post -> its comments; user -> posts, comments on those posts and all carts; the user's tasks, other comments and orders keep `user_id: null`.
- **Sample data** (seed) is visible to everyone and read only (403 on change). Without a token you see only the seed and get 120 calls/minute per IP.

## Adding a test case (for people and agents)

1. Put the spec in the folder of its area, named `GR-API-0NN.<short-name>.spec.ts`.
2. Import `test`/`expect` from `src/fixtures`, use `api` for the call under test and `shop` for set-up.
3. One `test.step` per test-case step, titled with the step number and the expected result.
4. Use fixed, readable values; make only unique fields unique (`uniqueEmail`, `uniqueSku`, `uniqueTag`).
5. Track every row you create (`shop.track(kind, id)`) so it is deleted afterwards.
6. Never put the token in the test. For another token use `api.as(Auth.bearer(value))` with a token the test creates.
# GoRest-API-Automation
