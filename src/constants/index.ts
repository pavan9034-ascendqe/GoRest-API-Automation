export const HTTP = {
  OK: 200, CREATED: 201, NO_CONTENT: 204, NOT_MODIFIED: 304,
  BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405, CONFLICT: 409,
  PRECONDITION_FAILED: 412, UNSUPPORTED_MEDIA_TYPE: 415, TEAPOT: 418, UNPROCESSABLE: 422, TOO_MANY: 429, UNAVAILABLE: 503,
} as const;

export const MEDIA = {
  JSON: 'application/json',
  PROBLEM: 'application/problem+json',
  FORM: 'application/x-www-form-urlencoded',
} as const;

export const CONTENT_TYPE = {
  JSON: /^application\/json/,
  PROBLEM: /^application\/problem\+json/,
} as const;

/** Problem `title` for each status (RFC 9457 answers of GoRest). */
export const TITLE: Record<number, string> = {
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict',
  412: 'Precondition Failed', 415: 'Unsupported Media Type', 418: "I'm a teapot", 422: 'Unprocessable Entity', 503: 'Service Unavailable',
};

/** Top-level Problem `code` values (the ErrorCode enum of the spec). */
export const CODE = {
  INVALID_PARAMETER: 'invalid_parameter', UNAUTHORIZED: 'unauthorized', FORBIDDEN: 'forbidden', NOT_FOUND: 'not_found',
  METHOD_NOT_ALLOWED: 'method_not_allowed', CONFLICT: 'conflict', PRECONDITION_FAILED: 'precondition_failed',
  UNSUPPORTED_MEDIA_TYPE: 'unsupported_media_type', VALIDATION_FAILED: 'validation_failed', CAP_REACHED: 'cap_reached',
  IDEMPOTENCY_KEY_MISMATCH: 'idempotency_key_mismatch', REQUESTED_STATUS: 'requested_status',
} as const;

/** `errors[].code` values seen on the live API. */
export const FIELD_CODE = {
  REQUIRED: 'required', UNKNOWN: 'unknown', INVALID: 'invalid', TOO_LONG: 'too_long', NOT_FOUND: 'not_found',
  CART_NOT_ACTIVE: 'cart_not_active', CART_EMPTY: 'cart_empty', CURRENCY_MISMATCH: 'currency_mismatch',
  OUT_OF_STOCK: 'out_of_stock', INVALID_TRANSITION: 'invalid_transition', FINAL: 'final',
} as const;

/** `errors[].detail` texts seen on the live API. */
export const FIELD_DETAIL = {
  REQUIRED: 'is required',
  UNKNOWN: 'is not a field of this item',
  WRONG_TYPE: 'has the wrong type',
  NOT_VALID: 'is not valid',
  FORMAT: 'does not have the right format',
  ENUM: 'is not one of the allowed values',
  TOO_LONG: 'is too long',
  NOT_JSON: 'The body is not JSON.',
} as const;

export const DETAIL = {
  NOT_FOUND: 'No such item.',
  READ_ONLY: 'Sample data is read only. Create your own item to change it.',
  NEEDS_TOKEN: 'This needs a token: Authorization: Bearer <token>.',
  BAD_TOKEN: 'The token is unknown or revoked.',
  FIELDS: 'The body has fields that fail their rules.',
  MISSING_REF: 'The body names an item that does not exist.',
  SEND_JSON: 'Send the body as application/json.',
  ETAG_WEAK: 'If-Match must be the ETag of the item, as the API sent it.',
  ETAG_STALE: 'The item changed since that ETag. Read it again and retry.',
  IDEM_MISMATCH: 'This Idempotency-Key was used with another request in the last 24 hours. Use a new key for a new request.',
  IDEM_RUNNING: 'A request with this Idempotency-Key is still running. Retry in a moment to get its answer.',
  DUP_EMAIL: 'You already have a user with this email.',
  DUP_SKU: 'You already have a product with this sku.',
  DUP_LABEL: 'You already have a token with this label.',
  ACTIVE_CART: 'This user already has an active cart. Use it, or set it to abandoned first.',
  IN_CART: "This product is already in the cart. Change that line's quantity instead.",
  CART_NOT_ACTIVE: 'Only an active cart takes changes.',
  CART_EMPTY: 'The cart has no lines.',
  CURRENCY_MISMATCH: "The product's currency is not the cart's.",
  CART_FINAL: 'An ordered cart cannot change.',
  BOTH_PAGINGS: 'Send page[number] or page[after], not both.',
  BAD_CURSOR: 'page[after] is not a cursor of this query. Start again from the first page.',
  REQUESTED: 'This is the status you asked for.',
  badParam: (name: string) => `Parameter ${name} is not valid: `,
  lacksScope: (scope: string) => `The token lacks the scope ${scope}.`,
  cannotGrant: (scope: string) => `The calling token lacks the scope ${scope}, so it cannot give it.`,
  outOfStock: (left: number, sku: string) => `Only ${left} of ${sku} left.`,
  transition: (from: string, to: string) => `An order that is ${from} cannot become ${to}.`,
  noSuch: (what: string) => `There is no such ${what}.`,
  notAllowed: (method: string) => `${method} is not allowed here.`,
} as const;

export const TAG = {
  SMOKE: '@smoke', REGRESSION: '@regression', E2E: '@e2e', SECURITY: '@security', NEGATIVE: '@negative',
  CONTRACT: '@contract', CONCURRENCY: '@concurrency',
} as const;

/** The seed category every test uses (GET /categories, slug "books"). Looked up, never hard-coded in tests. */
export const BOOKS_SLUG = 'books';
