// Shows how much of your GoRest account the tests use, or resets it.
//   npm run data:status          counts and caps
//   npm run data:reset -- --yes  DELETES every v3 row your account owns (users, posts, comments, tasks,
//                                products, carts, orders). Your tokens stay. This is the only way to
//                                free the order cap, because orders cannot be deleted.
import 'dotenv/config';

const base = (process.env.BASE_URL ?? 'https://gorest.co.in/public/v3').replace(/\/+$/, '');
const token = (process.env.GOREST_TOKEN ?? '').trim();
if (!token || token === 'PASTE_YOUR_TOKEN_HERE') {
  console.error('GOREST_TOKEN is not set in .env');
  process.exit(1);
}
const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };

const show = async () => {
  const res = await fetch(`${base}/my-data`, { headers });
  const body = await res.json();
  if (res.status !== 200) throw new Error(`${res.status} ${JSON.stringify(body)}`);
  for (const [k, v] of Object.entries(body.resources)) console.log(`${k.padEnd(14)} ${String(v.count).padStart(4)} / ${v.cap}`);
};

if (process.argv.includes('--reset')) {
  if (!process.argv.includes('--yes')) {
    console.error('This deletes ALL your own GoRest v3 data (not your tokens). Run again with: npm run data:reset -- --yes');
    process.exit(1);
  }
  const res = await fetch(`${base}/my-data/reset`, { method: 'POST', headers, body: JSON.stringify({ sample_data: false }) });
  console.log(`POST /my-data/reset -> ${res.status}`);
}
await show();
