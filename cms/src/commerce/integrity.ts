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

export function uniqueIndexStatements(strapi: Core.Strapi): { name: string; table: string; columns: string[]; partial: boolean; sql: string }[] {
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
    return { name, table, columns, partial: Boolean(index.partial), sql: `CREATE UNIQUE INDEX IF NOT EXISTS ${quote(name)} ON ${target} (${columns.map(quote).join(', ')})${where}` };
  });
}

type IndexFacts = { unique: boolean; valid: boolean; columns: string[]; partial: boolean } | undefined;

/** What the database says about an index — not what we asked it to create. */
async function describeIndex(strapi: Core.Strapi, name: string): Promise<IndexFacts | 'unknown'> {
  const knex = strapi.db.connection;
  const client = String((strapi.db as any).dialect?.client ?? '');
  if (client === 'postgres') {
    const schema = ((strapi.db as any).getSchemaName?.() as string | undefined) ?? null;
    const result = await knex.raw(
      `select i.indisunique as "unique", (i.indisvalid and i.indisready) as valid, (i.indpred is not null) as partial,
              array(select a.attname::text from unnest(i.indkey) with ordinality k(attnum, ord)
                    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum order by k.ord) as columns
       from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
       where c.relname = ? and n.nspname = coalesce(?, current_schema())`,
      [name, schema],
    );
    const row = result.rows?.[0];
    return row ? { unique: row.unique === true, valid: row.valid === true, columns: row.columns ?? [], partial: row.partial === true } : undefined;
  }
  if (client === 'sqlite') {
    const master = await knex.raw("select tbl_name as tbl, sql from sqlite_master where type = 'index' and name = ?", [name]);
    const entry = master?.[0];
    if (!entry) return undefined;
    const list: any[] = await knex.raw(`pragma index_list(${quote(entry.tbl)})`);
    const info: any[] = await knex.raw(`pragma index_info(${quote(name)})`);
    const listed = list.find((row) => row.name === name);
    return { unique: Number(listed?.unique) === 1, valid: true, columns: info.sort((a, b) => a.seqno - b.seqno).map((row) => String(row.name)), partial: Number(listed?.partial) === 1 };
  }
  return 'unknown';
}

/**
 * `CREATE … IF NOT EXISTS` succeeds when ANY index of that name exists: a
 * non-unique one left by a hand-run statement, one on other columns, or one a
 * failed concurrent build left INVALID. None of those enforces anything. So
 * after creating, every index is read back from the catalog and must be
 * unique, valid, on exactly the expected columns and with the expected
 * partial clause.
 */
export async function verifyUniqueIndexes(strapi: Core.Strapi): Promise<void> {
  for (const statement of uniqueIndexStatements(strapi)) {
    const facts = await describeIndex(strapi, statement.name);
    if (facts === 'unknown') continue;
    const problem = !facts
      ? 'it does not exist'
      : !facts.unique
        ? 'it is not UNIQUE'
        : !facts.valid
          ? 'it is INVALID (an interrupted build)'
          : facts.columns.join(',') !== statement.columns.join(',')
            ? `it covers (${facts.columns.join(', ')}) instead of (${statement.columns.join(', ')})`
            : facts.partial !== statement.partial
              ? 'its WHERE clause is not the expected one'
              : undefined;
    if (problem) {
      throw new Error(
        `[integrity] the index ${statement.name} on ${statement.table} does not protect the store: ${problem}. ` +
          `Drop it (DROP INDEX ${statement.name}) and start again so it is rebuilt. Refusing to start.`,
      );
    }
  }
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
  await verifyUniqueIndexes(strapi);
  return created;
}
