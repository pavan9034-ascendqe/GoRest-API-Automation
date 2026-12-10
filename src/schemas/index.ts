/**
 * JSON schemas of the answers, written from the GoRest v3 OpenAPI spec and checked against live answers.
 * Every field is required (GoRest always sends every field unless `fields[...]` asks for fewer) and no
 * extra field is allowed, so a renamed or added field fails the contract.
 */
const uuid = { type: 'string', format: 'uuid' } as const;
const nullableUuid = { type: ['string', 'null'], format: 'uuid' } as const;
const dateTime = { type: 'string', format: 'date-time' } as const;
const currency = { type: 'string', pattern: '^[A-Z]{3}$' } as const;
const minor = { type: 'integer', minimum: 0 } as const;

const strict = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties: { ...properties, ...extra },
});

export const userSchema = strict({
  id: uuid, name: { type: 'string', minLength: 1, maxLength: 200 }, email: { type: 'string', format: 'email' },
  status: { enum: ['active', 'inactive'] }, read_only: { type: 'boolean' }, created_at: dateTime, updated_at: dateTime,
});

export const productSchema = strict(
  {
    id: uuid, category_id: uuid, sku: { type: 'string', pattern: '^[A-Za-z0-9._-]{1,64}$' }, name: { type: 'string' },
    description: { type: 'string' }, price_minor: minor, currency, stock: { type: ['integer', 'null'], minimum: 0 },
    read_only: { type: 'boolean' }, created_at: dateTime, updated_at: dateTime,
  },
);

export const cartSchema = strict({
  id: uuid, user_id: uuid, currency, status: { enum: ['active', 'abandoned', 'ordered'] },
  read_only: { type: 'boolean' }, created_at: dateTime, updated_at: dateTime,
});

export const cartItemSchema = strict({
  id: uuid, cart_id: uuid, product_id: uuid, quantity: { type: 'integer', minimum: 1, maximum: 999 }, currency,
  read_only: { type: 'boolean' }, created_at: dateTime, updated_at: dateTime,
});

export const orderItemSchema = strict({
  id: uuid, order_id: uuid, product_id: nullableUuid, sku: { type: 'string' }, name: { type: 'string' },
  quantity: { type: 'integer', minimum: 1, maximum: 999 }, unit_price_minor: minor, line_total_minor: minor, currency,
  read_only: { type: 'boolean' }, created_at: dateTime,
});

const orderProps = {
  id: uuid, user_id: nullableUuid, cart_id: nullableUuid, currency, status: { enum: ['pending', 'paid', 'fulfilled', 'cancelled', 'refunded'] },
  total_minor: minor, read_only: { type: 'boolean' }, created_at: dateTime, updated_at: dateTime,
};
export const orderSchema = strict(orderProps);
export const orderWithItemsSchema = {
  ...strict({ ...orderProps, items: { type: 'array', items: orderItemSchema } }),
};

export const listMetaSchema = strict({
  has_more: { type: 'boolean' }, next_cursor: { type: ['string', 'null'] }, total: { type: ['integer', 'null'] },
});
export const listOf = (item: object) => strict({ data: { type: 'array', items: item }, meta: listMetaSchema });

export const accessTokenSchema = strict({
  id: uuid, label: { type: 'string' }, scopes: { type: 'array', items: { type: 'string' }, minItems: 1 }, is_primary: { type: 'boolean' },
  made_by: nullableUuid, rate_limit: { type: 'integer' }, created_at: dateTime, expires_at: dateTime, last4: { type: 'string', minLength: 4, maxLength: 4 },
});
export const accessTokenCreatedSchema = strict({ ...accessTokenSchema.properties, value: { type: 'string', minLength: 20 } });

export const fieldErrorSchema = strict({ pointer: { type: 'string' }, code: { type: 'string' }, detail: { type: 'string' } });
/** RFC 9457 Problem Details as GoRest sends them; `errors` only on validation_failed. */
export const problemSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['type', 'title', 'status', 'detail', 'instance', 'code', 'request_id'],
  properties: {
    type: { type: 'string', pattern: '^https://www\\.gorest\\.co\\.in/docs/api/errors#[a-z_]+$' },
    title: { type: 'string' }, status: { type: 'integer', minimum: 400, maximum: 599 }, detail: { type: 'string' },
    instance: { type: 'string', pattern: '^/public/v3/' }, code: { type: 'string' }, request_id: uuid,
    errors: { type: 'array', minItems: 1, items: fieldErrorSchema },
  },
};
