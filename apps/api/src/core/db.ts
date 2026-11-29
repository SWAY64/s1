import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';

// One connection pool per module, each with its own database login.
// A module can only reach its own schema (enforced by Postgres grants).
const pools = new Map<string, pg.Pool>();

export function poolFor(module: string, url: string): pg.Pool {
  let p = pools.get(module);
  if (!p) {
    p = new pg.Pool({ connectionString: url, max: 5, application_name: `s1:${module}` });
    pools.set(module, p);
  }
  return p;
}

export type Tx = NodePgDatabase;

// Runs work in a transaction as the signed-in user. Row-level security reads
// app.user_id, so every query only ever sees that user's rows.
export async function asUser<T>(pool: pg.Pool, userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('app.user_id', $1, true)", [userId]);
    const result = await work(drizzle(client));
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export { sql };

// Lets this transaction see deleted rows (only the Recently deleted screens and their actions use it).
export const showBin = (tx: Tx) => tx.execute(sql`select set_config('app.bin', 'on', true)`);

export async function closeAll() {
  await Promise.all([...pools.values()].map((p) => p.end()));
  pools.clear();
}
