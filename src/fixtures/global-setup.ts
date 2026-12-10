import { env, TOKEN_MISSING_HELP } from '../../config/environments';

/**
 * Runs once before the suite:
 *  1. the token must be set (in .env or the environment), never in code;
 *  2. the token must work (GET /my-data answers 200);
 *  3. the account must have room for the orders the suite places (orders can never be deleted).
 */
export default async function globalSetup(): Promise<void> {
  if (!env.token || env.token === 'PASTE_YOUR_TOKEN_HERE') throw new Error(TOKEN_MISSING_HELP);

  const res = await fetch(`${env.baseURL}/my-data`, { headers: { Authorization: `Bearer ${env.token}`, Accept: 'application/json' } });
  if (res.status === 401) throw new Error('GOREST_TOKEN is unknown or revoked (401). Refresh it at https://gorest.co.in/my/tokens and update .env.');
  if (res.status !== 200) throw new Error(`GET /my-data answered ${res.status}: ${await res.text()}`);

  const data = (await res.json()) as { resources: Record<string, { cap: number; count: number }> };
  const free = (k: string) => data.resources[k].cap - data.resources[k].count;
  const lines = Object.entries(data.resources).map(([k, v]) => `${k} ${v.count}/${v.cap}`).join(', ');
  console.log(`[setup] account usage: ${lines}`);
  if (free('orders') < env.minFreeOrderSlots) {
    throw new Error(
      `Only ${free('orders')} order slots are left (cap ${data.resources.orders.cap}). Orders cannot be deleted. ` +
        'Run "npm run data:reset" to delete all your own v3 rows (your tokens stay), then run the tests again.',
    );
  }
}
