import type { Tx } from './db.js';
import { sql } from './db.js';

// Writes one entry to the append-only audit log, inside the caller's
// transaction, so the action and its audit entry succeed or fail together.
export async function audit(
  tx: Tx,
  e: { userId: string; module: string; action: string; entity?: string; entityId?: string; detail?: Record<string, unknown>; ip?: string },
) {
  await tx.execute(sql`
    insert into core.audit_log (user_id, module, action, entity, entity_id, detail, ip)
    values (${e.userId}, ${e.module}, ${e.action}, ${e.entity ?? null}, ${e.entityId ?? null},
            ${JSON.stringify(e.detail ?? {})}::jsonb, ${e.ip ?? null})`);
}
