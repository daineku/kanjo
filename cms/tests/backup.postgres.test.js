/**
 * Backup and restore REHEARSAL on a real PostgreSQL server.
 *
 * Runs scripts/db-backup.js exactly as an operator would, as a least-privilege
 * role that owns one schema, and checks what the tool promises:
 *
 *   - `verify` is a file check and catches a damaged or mismatched archive;
 *   - `restore` refuses the wrong target, an archive from another database,
 *     unannounced extra objects, and anything that would reach outside the
 *     schema;
 *   - a restore brings back EXACTLY the backed-up rows and objects — a table,
 *     function and index added after the backup are gone, which a plain
 *     `pg_restore --clean` would not guarantee;
 *   - a neighbouring schema in the same database is untouched, row for row;
 *   - a restore that fails verification leaves the database as it was.
 *
 * Needs TEST_DATABASE_URL (disposable local server, superuser) and the
 * PostgreSQL client tools on PATH. The Strapi-level half of the rehearsal
 * (restart, application reads, the seven financial indexes) runs against the
 * production container in CI: see .github/workflows/ci.yml.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const URL_ = (process.env.TEST_DATABASE_URL || '').trim();
const SCRIPT = path.join(__dirname, '..', 'scripts', 'db-backup.js');

describe('backup and restore rehearsal', { skip: URL_ ? false : 'TEST_DATABASE_URL is not set' }, () => {
  const base = URL_ ? new URL(URL_) : undefined;
  const suffix = String(process.pid);
  const role = `bk_role_${suffix}`;
  const password = `bk-${suffix}-local-only-AbCdEf`;
  const database = `bk_main_${suffix}`;
  const otherDatabase = `bk_other_${suffix}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-backup-test-'));
  const archive = path.join(dir, 'store.dump');

  const urlFor = (name, asRole = true) => {
    const url = new URL(URL_);
    url.pathname = `/${name}`;
    if (asRole) {
      url.username = role;
      url.password = password;
    }
    return url.toString();
  };
  const using = async (name, asRole, fn) => {
    const client = new Client({ connectionString: urlFor(name, asRole) });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  };
  const rows = async (client, sql) => (await client.query(sql)).rows;
  const tool = (args, name = database, extraEnv = {}) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, DATABASE_URL: urlFor(name), DATABASE_SCHEMA: 'store', ...extraEnv }, encoding: 'utf8', cwd: dir });
  const confirm = (name = database) => ['--confirm', `${name}@${base.hostname}`];

  const snapshot = (client) =>
    rows(
      client,
      `select (select json_agg(o order by o.id) from store.orders o) as orders,
              (select json_agg(e order by e.id) from store.payment_events e) as events,
              (select array_agg(c.relname::text order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'store') as relations,
              (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'store') as routines,
              (select last_value from store.orders_id_seq) as sequence`,
    );
  const outside = (client) => rows(client, 'select (select json_agg(a order by a.id) from accounting.ledger a) as ledger, (select count(*)::int from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = \'accounting\') as objects');

  let original;
  let neighbour;

  before(async () => {
    await using(base.pathname.slice(1), false, async (client) => {
      await client.query(`create role ${role} login nosuperuser password '${password}'`);
      for (const name of [database, otherDatabase]) await client.query(`create database ${name}`);
    });
    for (const name of [database, otherDatabase]) {
      await using(name, false, async (client) => {
        await client.query(`create schema store authorization ${role}`);
        await client.query(`alter role ${role} in database ${name} set search_path = store`);
        // A neighbour the restore must never touch.
        await client.query('create schema accounting');
        await client.query('create table accounting.ledger (id int primary key, note text)');
        await client.query("insert into accounting.ledger values (1, 'untouched'), (2, 'also untouched')");
      });
    }
    await using(database, true, async (client) => {
      await client.query(`
        create type order_status as enum ('pending', 'paid');
        create table orders (id serial primary key, reference text not null, status order_status not null default 'pending', note text);
        create unique index store_uq_orders_reference on orders (reference);
        create table payment_events (id serial primary key, event_id text not null, order_id int references orders (id));
        create unique index store_uq_payment_events_event_id on payment_events (event_id);
        create view paid_orders as select * from orders where status = 'paid';
        insert into orders (reference, status, note) values ('LF-AAAA1111', 'paid', E'tab\\there, backslash \\\\. and a line\\nbreak'), ('LF-BBBB2222', 'pending', null), ('LF-CCCC3333', 'paid', 'COPY store.orders (id) FROM stdin;');
        insert into payment_events (event_id, order_id) values ('evt_1', 1), ('evt_2', 3);
      `);
      original = await snapshot(client);
    });
    await using(database, false, async (client) => (neighbour = await outside(client)));
  });

  after(async () => {
    await using(base.pathname.slice(1), false, async (client) => {
      for (const name of [database, otherDatabase]) await client.query(`drop database if exists ${name} with (force)`);
      await client.query(`drop role if exists ${role}`);
    });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('backs up one schema, with a manifest that says where it came from and holds no credential', () => {
    const result = tool(['backup', archive, '--label', 'rehearsal']);
    assert.equal(result.status, 0, result.stderr);
    const manifestText = fs.readFileSync(`${archive}.manifest.json`, 'utf8');
    const manifest = JSON.parse(manifestText);
    assert.equal(manifest.source.database, database);
    assert.equal(manifest.source.schema, 'store');
    assert.equal(manifest.label, 'rehearsal');
    assert.match(manifest.source.serverVersion, /^\d+/);
    assert.ok(!Number.isNaN(Date.parse(manifest.createdAt)));
    assert.match(manifest.archive.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(manifest.tables, { orders: 3, payment_events: 2 });
    assert.deepEqual(manifest.relations.views, ['paid_orders']);
    assert.ok(manifest.relations.indexes.includes('store_uq_orders_reference'));
    for (const output of [manifestText, result.stdout, result.stderr]) {
      assert.ok(!output.includes(password), 'a password leaked');
      assert.ok(!output.includes(role), 'the connecting role leaked');
    }
    assert.notEqual(tool(['backup', archive]).status, 0, 'an existing backup was overwritten');
  });

  it('verify is a file check: passes an intact archive, and says it is not a restore test', () => {
    const result = tool(['verify', archive], database, { DATABASE_URL: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /FILE OK/);
    assert.match(result.stdout, /not a restore test/);
  });

  it('verify catches a damaged archive, a doctored manifest and a missing manifest', () => {
    const damaged = path.join(dir, 'damaged.dump');
    const bytes = fs.readFileSync(archive);
    bytes[bytes.length - 20] ^= 0xff;
    fs.writeFileSync(damaged, bytes);
    fs.copyFileSync(`${archive}.manifest.json`, `${damaged}.manifest.json`);
    assert.match(tool(['verify', damaged]).stderr, /does not match its manifest checksum/);

    // A manifest rewritten to match the damaged bytes still fails: the rows are read back.
    const doctored = path.join(dir, 'doctored.dump');
    fs.copyFileSync(archive, doctored);
    const manifest = JSON.parse(fs.readFileSync(`${archive}.manifest.json`, 'utf8'));
    manifest.tables.orders = 4;
    fs.writeFileSync(`${doctored}.manifest.json`, JSON.stringify(manifest));
    assert.match(tool(['verify', doctored]).stderr, /holds 3 rows in the archive, but the manifest says 4/);

    const bare = path.join(dir, 'bare.dump');
    fs.copyFileSync(archive, bare);
    assert.match(tool(['verify', bare]).stderr, /manifest .* is missing/);
  });

  it('restore refuses without the exact confirmation, and for an archive from another database', async () => {
    assert.match(tool(['restore', archive]).stderr, /REPLACES every object/);
    assert.match(tool(['restore', archive, '--confirm', database]).stderr, /REPLACES every object/);
    assert.match(tool(['restore', archive, ...confirm(otherDatabase)]).stderr, /REPLACES every object/, 'a confirmation for another database was accepted');
    // The right confirmation for the WRONG database: still refused, because the archive is not from it.
    const wrong = tool(['restore', archive, ...confirm(otherDatabase)], otherDatabase);
    assert.notEqual(wrong.status, 0);
    assert.match(wrong.stderr, /NOT taken from this database/);
    assert.match(tool(['restore', archive, ...confirm()], database, { DATABASE_SCHEMA: 'elsewhere' }).stderr, /holds schema "store"/);
    await using(database, true, async (client) => assert.deepEqual(await snapshot(client), original));
  });

  it('after changes and additions, restores exactly the backed-up state and nothing outside it', async () => {
    await using(database, true, async (client) => {
      await client.query(`
        update orders set status = 'paid', note = 'changed after the backup' where reference = 'LF-BBBB2222';
        delete from payment_events where event_id = 'evt_2';
        insert into orders (reference) values ('LF-LATER999');
        create table added_later (id int primary key, secret text);
        insert into added_later values (1, 'should not survive a restore');
        create index added_later_index on orders (note);
        create function added_later_fn() returns int language sql as 'select 1';
        create type added_later_type as enum ('x');
        drop index store_uq_payment_events_event_id;
      `);
    });

    // Extra objects are listed and block the restore until acknowledged.
    const blocked = tool(['restore', archive, ...confirm()]);
    assert.notEqual(blocked.status, 0);
    for (const name of ['table added_later', 'index added_later_index', 'routine added_later_fn', 'type added_later_type']) assert.match(blocked.stdout, new RegExp(name));
    assert.match(blocked.stderr, /--drop-extra/);
    await using(database, true, async (client) => assert.equal((await rows(client, 'select count(*)::int as n from added_later'))[0].n, 1));

    const result = tool(['restore', archive, ...confirm(), '--drop-extra']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /RESTORED AND VERIFIED/);
    assert.ok(!(result.stdout + result.stderr).includes(password));

    await using(database, true, async (client) => {
      assert.deepEqual(await snapshot(client), original, 'the schema is not exactly what was backed up');
      // The sequence continues after the restored rows instead of colliding with them.
      assert.equal((await rows(client, "insert into orders (reference) values ('LF-NEXT0001') returning id"))[0].id, 4);
      await client.query("delete from orders where reference = 'LF-NEXT0001'");
      await client.query("select setval('orders_id_seq', 3)");
      // The financial indexes are back and enforce.
      await assert.rejects(client.query("insert into orders (reference) values ('LF-AAAA1111')"), /store_uq_orders_reference/);
      await assert.rejects(client.query("insert into payment_events (event_id) values ('evt_1')"), /store_uq_payment_events_event_id/);
    });
    await using(database, false, async (client) => assert.deepEqual(await outside(client), neighbour, 'a neighbouring schema changed'));

    // A safety backup of the pre-restore state was taken, with its own manifest.
    const safety = fs.readdirSync(dir).filter((name) => name.startsWith('pre-restore-') && name.endsWith('.dump'));
    assert.equal(safety.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${safety[0]}.manifest.json`), 'utf8')).tables.added_later, 1);
  });

  it('refuses when another schema depends on this one, instead of cascading into it', async () => {
    await using(database, false, async (client) => {
      await client.query('create table accounting.order_notes (id int primary key, order_id int references store.orders (id))');
      await client.query(`grant references on store.orders to ${role}`);
    });
    try {
      const result = tool(['restore', archive, ...confirm(), '--no-safety-backup']);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /accounting\.order_notes/);
    } finally {
      await using(database, false, (client) => client.query('drop table accounting.order_notes'));
    }
  });

  it('a restore that fails its own verification changes nothing', async () => {
    // A manifest that promises one row more than the archive holds passes no check:
    // first the file check; and if the counts were forced, the in-transaction check.
    const lying = path.join(dir, 'lying.dump');
    fs.copyFileSync(archive, lying);
    const manifest = JSON.parse(fs.readFileSync(`${archive}.manifest.json`, 'utf8'));
    manifest.tables.payment_events = 3;
    fs.writeFileSync(`${lying}.manifest.json`, JSON.stringify(manifest));
    await using(database, true, (client) => client.query("update orders set note = 'state before the failed restore' where id = 2"));
    const result = tool(['restore', lying, ...confirm(), '--no-safety-backup']);
    assert.notEqual(result.status, 0);
    await using(database, true, async (client) => {
      assert.equal((await rows(client, 'select note from orders where id = 2'))[0].note, 'state before the failed restore');
    });
  });

  it('restores into a different, empty database only when told the source differs', async () => {
    const result = tool(['restore', archive, ...confirm(otherDatabase), '--allow-different-source'], otherDatabase);
    assert.equal(result.status, 0, result.stderr);
    await using(otherDatabase, true, async (client) => {
      const restored = await snapshot(client);
      assert.deepEqual(restored[0].orders, original[0].orders);
      assert.deepEqual(restored[0].events, original[0].events);
    });
    await using(otherDatabase, false, async (client) => assert.deepEqual(await outside(client), neighbour));
  });
});
