import type { GoRestApi } from '../api';

type Kind = 'comments' | 'posts' | 'tasks' | 'carts' | 'products' | 'users';
const ORDER: Kind[] = ['comments', 'posts', 'tasks', 'carts', 'products', 'users'];

/**
 * Remembers every row a test creates and deletes it afterwards, children first. Scoped tokens the
 * test made are revoked. A row the test already deleted (or a cascade removed) answers 404, which
 * is fine. Cleanup never fails the test; leftovers are only logged.
 *
 * Orders and order lines cannot be deleted on GoRest (405); deleting the user and the cart only
 * sets their user_id/cart_id to null. They count against the account's cap of 200 orders until
 * `npm run data:reset`.
 */
export class ResourceTracker {
  private readonly rows: Record<Kind, Set<string>> = { comments: new Set(), posts: new Set(), tasks: new Set(), carts: new Set(), products: new Set(), users: new Set() };
  private readonly tokens = new Set<string>();

  track(kind: Kind, id: string | undefined): void {
    if (id) this.rows[kind].add(id);
  }

  trackToken(id: string | undefined): void {
    if (id) this.tokens.add(id);
  }

  async cleanup(api: GoRestApi): Promise<void> {
    const problems: string[] = [];
    for (const id of this.tokens) {
      const res = await api.accessTokens.revoke(id).catch((e) => ({ status: 0, text: String(e) }));
      if (![204, 404].includes(res.status)) problems.push(`token ${id}: ${res.status} ${res.text}`);
    }
    for (const kind of ORDER) {
      for (const id of this.rows[kind]) {
        const res = await api[kind].remove(id).catch((e) => ({ status: 0, text: String(e) }));
        if (![204, 404].includes(res.status)) problems.push(`${kind} ${id}: ${res.status} ${res.text}`);
      }
    }
    if (problems.length) console.warn(`[cleanup] leftovers:\n  ${problems.join('\n  ')}`);
  }
}
