/**
 * Database provisioning, both supported paths, on a real PostgreSQL server.
 *
 *   psql path          cms/deploy/provision-database.psql.sql, run by `psql`
 *                      with the password in the environment.
 *   SQL Editor path    cms/deploy/provision-database.supabase.sql, sent as one
 *                      plain-SQL string through an ordinary client — which is
 *                      what a web SQL editor does. No psql is involved, so a
 *                      meta-command in that file would fail here.
 *
 * Both are run as a MANAGED-STYLE ADMINISTRATOR: a role with CREATEROLE that
 * is not a superuser, which is what a hosted PostgreSQL gives you. A script
 * that only works as a superuser passes on a laptop and fails in the cloud.
 *
 * Needs TEST_DATABASE_URL (a disposable local server, superuser) and `psql`
 * on PATH. What this does NOT prove: that the Supabase dashboard accepts the
 * file. That needs a real project.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Client } = require('pg');

const URL_ = (process.env.TEST_DATABASE_URL || '').trim();
const deploy = (name) => path.join(__dirname, '..', 'deploy', name);
const PSQL_FILE = deploy('provision-database.psql.sql');
const EDITOR_FILE = deploy('provision-database.supabase.sql');
const body = (text) => text.slice(text.indexOf('-- >>> provision body'), text.indexOf('-- <<< provision body'));

describe('provisioning files', () => {
  const psqlText = fs.readFileSync(PSQL_FILE, 'utf8');
  const editorText = fs.readFileSync(EDITOR_FILE, 'utf8');

  it('the SQL Editor file is plain SQL: no psql meta-commands or client variables', () => {
    const code = editorText.split('\n').filter((line) => !line.trim().startsWith('--'));
    assert.deepEqual(code.filter((line) => /^\s*\\/.test(line)), []);
    assert.deepEqual(code.filter((line) => /:'[a-z_]+'|:\{\?/.test(line)), []);
  });

  it('both files carry the same provisioning logic', () => {
    assert.ok(body(psqlText).length > 1000);
    assert.equal(body(psqlText), body(editorText));
  });

  it('neither sets an attribute only a superuser may set', () => {
    for (const text of [psqlText, editorText]) {
      const code = text.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
      assert.doesNotMatch(code, /alter role[^;]*\b(no)?(superuser|replication|bypassrls)\b/i);
    }
  });
});

describe('provisioning on PostgreSQL', { skip: URL_ ? false : 'TEST_DATABASE_URL is not set' }, () => {
  const base = URL_ ? new URL(URL_) : undefined;
  const suffix = String(process.pid);
  const admin = `prov_admin_${suffix}`;
  const adminPassword = `admin-${suffix}-local-only`;
  const PASSWORD = `cms-${suffix}-AbCdEfGhIjKlMnOpQrStUv`;
  const databases = { psql: `prov_psql_${suffix}`, editor: `prov_editor_${suffix}`, refuse: `prov_refuse_${suffix}` };
  const createdApiRoles = [];
  let preexisting = false;

  const connect = async (database, user, password) => {
    const url = new URL(URL_);
    url.pathname = `/${database}`;
    if (user) {
      url.username = user;
      url.password = password;
    }
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    return client;
  };
  const using = async (database, user, password, fn) => {
    const client = await connect(database, user, password);
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  };
  const root = (fn) => using(base.pathname.slice(1), undefined, undefined, fn);
  const one = async (client, sql) => (await client.query(sql)).rows[0];

  const runPsql = (database, env) =>
    spawnSync('psql', ['-X', '-h', base.hostname, '-p', base.port || '5432', '-U', admin, '-d', database, '-f', PSQL_FILE], {
      env: { ...process.env, PGPASSWORD: adminPassword, ...env },
      encoding: 'utf8',
    });

  before(async () => {
    await root(async (client) => {
      preexisting = (await client.query("select 1 from pg_roles where rolname = 'store_cms'")).rowCount > 0;
      if (preexisting) return;
      await client.query(`create role ${admin} login createrole nosuperuser password '${adminPassword}'`);
      for (const database of Object.values(databases)) await client.query(`create database ${database} owner ${admin}`);
      // The roles a Supabase project exposes through its public API.
      for (const role of ['anon', 'authenticated', 'service_role']) {
        if ((await client.query('select 1 from pg_roles where rolname = $1', [role])).rowCount === 0) {
          await client.query(`create role ${role} nologin`);
          createdApiRoles.push(role);
        }
      }
    });
  });

  after(async () => {
    if (preexisting) return;
    await root(async (client) => {
      for (const database of Object.values(databases)) await client.query(`drop database if exists ${database} with (force)`);
      await client.query('drop role if exists store_cms');
      await client.query(`drop role if exists ${admin}`);
      for (const role of createdApiRoles) await client.query(`drop role if exists ${role}`);
    });
  });

  const assertProvisioned = async (database) => {
    await using(database, admin, adminPassword, async (client) => {
      const role = await one(client, "select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolcanlogin, rolconnlimit from pg_roles where rolname = 'store_cms'");
      assert.deepEqual(role, { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false, rolcanlogin: true, rolconnlimit: 20 });
      const schema = await one(client, "select pg_get_userbyid(nspowner) as owner, nspacl::text as acl from pg_namespace where nspname = 'store'");
      assert.equal(schema.owner, 'store_cms');
      assert.equal(schema.acl, '{store_cms=UC/store_cms}', 'nobody but the CMS role is granted the schema');
      const memberships = await one(client, "select count(*)::int as n from pg_auth_members m join pg_roles c on c.oid = m.member where c.rolname = 'store_cms'");
      assert.equal(memberships.n, 0);
      for (const role of ['anon', 'authenticated', 'service_role']) {
        assert.equal((await one(client, `select has_schema_privilege('${role}', 'store', 'USAGE') as ok`)).ok, false, role);
      }
      // The administrator does not keep a way to act as the CMS role.
      assert.equal((await one(client, `select pg_has_role('${admin}', 'store_cms', 'SET') as ok`)).ok, false);
    });
    // As the CMS role itself: its own schema and nothing else.
    await using(database, 'store_cms', PASSWORD, async (client) => {
      assert.equal((await one(client, 'show search_path')).search_path, 'store');
      await client.query('create table if not exists probe (id int primary key)');
      assert.equal((await one(client, "select schemaname from pg_tables where tablename = 'probe'")).schemaname, 'store');
      for (const forbidden of ['create table public.nope (id int)', 'create schema elsewhere', 'create role intruder', `set role ${admin}`]) {
        await assert.rejects(client.query(forbidden), /permission denied/, forbidden);
      }
      await assert.rejects(client.query(`create database nope_${suffix}`), /permission denied/);
    });
  };

  it('psql path: refuses to run without a password, and changes nothing', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    const result = runPsql(databases.psql, { STORE_CMS_PASSWORD: undefined });
    assert.match(result.stdout, /STORE_CMS_PASSWORD is not set/);
    const short = runPsql(databases.psql, { STORE_CMS_PASSWORD: 'too-short' });
    assert.notEqual(short.status, 0);
    assert.match(short.stderr, /shorter than 24 characters/);
    await root(async (client) => assert.equal((await client.query("select 1 from pg_roles where rolname = 'store_cms'")).rowCount, 0));
  });

  it('psql path: provisions as a non-superuser administrator, twice, without printing the password', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    for (let run = 0; run < 2; run++) {
      const result = runPsql(databases.psql, { STORE_CMS_PASSWORD: PASSWORD });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /provision: committed/);
      assert.ok(!(result.stdout + result.stderr).includes(PASSWORD), 'the password appears in psql output');
    }
    await assertProvisioned(databases.psql);
  });

  it('SQL Editor path: refuses the placeholder, and changes nothing', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    const before = await root((client) => one(client, "select rolpassword is not null as set from pg_authid where rolname = 'store_cms'"));
    await using(databases.editor, admin, adminPassword, async (client) => {
      await assert.rejects(client.query(fs.readFileSync(EDITOR_FILE, 'utf8')), /still the placeholder/);
      await client.query('rollback');
      assert.equal((await client.query("select 1 from pg_namespace where nspname = 'store'")).rowCount, 0);
    });
    assert.ok(before.set);
  });

  it('SQL Editor path: takes over an existing, over-shared schema and closes it', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    const sql = fs.readFileSync(EDITOR_FILE, 'utf8').replace('REPLACE_WITH_GENERATED_PASSWORD', PASSWORD);
    await using(databases.editor, admin, adminPassword, async (client) => {
      // The state a careless first attempt leaves behind.
      await client.query('create schema store');
      await client.query('grant usage on schema store to public, anon, authenticated, service_role');
      for (let run = 0; run < 2; run++) await client.query(sql);
    });
    await assertProvisioned(databases.editor);
  });

  it('refuses a role that already holds elevated attributes, without printing the password', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    await root((client) => client.query('alter role store_cms createdb'));
    try {
      const result = runPsql(databases.refuse, { STORE_CMS_PASSWORD: PASSWORD });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /elevated attributes/);
      assert.ok(!(result.stdout + result.stderr).includes(PASSWORD));
      await using(databases.refuse, admin, adminPassword, async (client) => {
        assert.equal((await client.query("select 1 from pg_namespace where nspname = 'store'")).rowCount, 0, 'the failed run left a schema behind');
      });
    } finally {
      await root((client) => client.query('alter role store_cms nocreatedb'));
    }
  });

  it('a failure to set the password never echoes it', async (t) => {
    if (preexisting) return t.skip('a store_cms role already exists on this server');
    // Another administrator, who did not create the role, cannot alter it.
    const other = `prov_other_${suffix}`;
    await root(async (client) => {
      await client.query(`create role ${other} login createrole nosuperuser password '${adminPassword}'`);
      await client.query(`grant connect on database ${databases.refuse} to ${other}`);
    });
    try {
      const result = spawnSync('psql', ['-X', '-h', base.hostname, '-p', base.port || '5432', '-U', other, '-d', databases.refuse, '-f', PSQL_FILE], {
        env: { ...process.env, PGPASSWORD: adminPassword, STORE_CMS_PASSWORD: `other-${PASSWORD}` },
        encoding: 'utf8',
      });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /could not create role store_cms or set its password/);
      assert.ok(!(result.stdout + result.stderr).includes(`other-${PASSWORD}`));
    } finally {
      await root(async (client) => {
        await client.query(`revoke all on database ${databases.refuse} from ${other}`);
        await client.query(`drop role if exists ${other}`);
      });
    }
  });
});
