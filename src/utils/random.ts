import { randomUUID } from 'node:crypto';

/**
 * Run-unique values. Everything a test creates carries the run id, so tests never collide with
 * each other, with earlier runs or with other people's data, and `search=<runId>` finds them.
 */
export const RUN_ID = `r${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36).padStart(2, '0')}`;

let counter = 0;
/** A short unique tag: "<runId>x<n>". Lower case letters and digits only (safe in emails and skus). */
export const uniqueTag = (prefix = 't'): string => `${prefix}${RUN_ID}x${(++counter).toString(36)}`;

/** A unique email in the reserved example.com domain, lower case. */
export const uniqueEmail = (prefix = 'qa'): string => `${uniqueTag(prefix)}@example.com`;

/** A unique sku: letters, digits, "-" only (pattern ^[A-Za-z0-9._-]{1,64}$). */
export const uniqueSku = (prefix = 'SKU'): string => `${prefix}-${uniqueTag('')}`.toUpperCase();

export const newKey = (): string => randomUUID();
export const randomUuid = (): string => randomUUID();
