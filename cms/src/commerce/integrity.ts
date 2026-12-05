import type { Core } from '@strapi/strapi';

/**
 * Database-level uniqueness for the records that money depends on.
 *
 * ── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
 *
 * `"unique": true` in a Strapi 5 schema is NOT a database constraint. It is a
 * validation the Document Service runs before an insert: a SELECT, then an
 * INSERT. Two requests arriving together both pass the SELECT and both insert.
 * That was verified against PostgreSQL 18 — the generated tables carry a
 * primary key and nothing else.
 *
 * For most content that is acceptable. For these it is not:
 *
 *   payment_events.event_id     the webhook idempotency key. Processors
 *                               redeliver, and they redeliver concurrently.
 *   orders.reference            what a payment event, an email and a customer
 *                               all address the order by.
 *   email_logs.dedupe_key       exactly one email per event.
 *   inventory_items.sku         one stock row per SKU, or the conditional
 *                               UPDATE that prevents overselling updates two.
 *   refunds.provider_refund_id  one record per processor refund.
 *   orders (channel, external)  one order per marketplace order.
 *   reviews (order, product)    one verified review per order line.
 *
 * So the indexes are created here, in SQL, on every boot, AFTER Strapi's own
 * schema sync (which is free to drop an index it does not know about — this
 * puts it back before the server starts listening). `CREATE UNIQUE INDEX IF
 * NOT EXISTS` is idempotent, and its partial form (`WHERE … IS NOT NULL`) is
 * supported by both PostgreSQL and SQLite.
 *
 * ── IT FAILS CLOSED ─────────────────────────────────────────────────────────
 *
 * If an index cannot be created — existing duplicate rows are the realistic
 * cause — the CMS refuses to start. A store whose idempotency keys are not
 * unique must not take payments, and "log it and carry on" is how that goes
 * unnoticed.
 */

type UniqueIndex = { uid: string; attributes: string[]; partial?: boolean };

export const UNIQUE_INDEXES: UniqueIndex[] = [
  { uid: 'api::payment-event.payment-event', attributes: ['eventId'] },
  { uid: 'api::order.order', attributes: ['reference'] },
  { uid: 'api::email-log.email-log', attributes: ['dedupeKey'] },
  { uid: 'api::inventory-item.inventory-item', attributes: ['sku'] },
  { uid: 'api::refund.refund', attributes: ['providerRefundId'], partial: true },
  { uid: 'api::order.order', attributes: ['channel', 'externalOrderId'], partial: true },
  { uid: 'api::review.review', attributes: ['orderReference', 'productDocumentId'], partial: true },
];

const quote = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

export function uniqueIndexStatements(strapi: Core.Strapi): { name: string; sql: string }[] {
  const schema = (strapi.db as any).getSchemaName?.() as string | undefined;
  return UNIQUE_INDEXES.map((index) => {
    const meta = (strapi.db as any).metadata.get(index.uid);
    const table: string = meta.tableName;
    const columns: string[] = index.attributes.map((attribute) => {
      const column = meta.attributes[attribute]?.columnName;
      if (!column) throw new Error(`${index.uid} has no attribute "${attribute}"`);
      return column;
    });
    // PostgreSQL limits identifiers to 63 bytes.
    const name = `store_uq_${table}_${columns.join('_')}`.slice(0, 63);
    const target = schema ? `${quote(schema)}.${quote(table)}` : quote(table);
    const where = index.partial ? ` WHERE ${columns.map((column) => `${quote(column)} IS NOT NULL`).join(' AND ')}` : '';
    return { name, sql: `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(name)} ON ${target} (${columns.map(quote).join(', ')})${where}` };
  });
}

export async function ensureUniqueIndexes(strapi: Core.Strapi): Promise<string[]> {
  const created: string[] = [];
  for (const statement of uniqueIndexStatements(strapi)) {
    try {
      await strapi.db.connection.raw(statement.sql);
      created.push(statement.name);
    } catch (error) {
      throw new Error(
        `[integrity] could not create the unique index ${statement.name}: ${(error as Error).message}. ` +
          'Duplicate rows are the usual cause; remove them before starting the store. Refusing to start.',
      );
    }
  }
  return created;
}
