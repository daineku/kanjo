/**
 * Backup and restore of the store's PostgreSQL schema.
 *
 *   node scripts/db-backup.js backup  [file] [--label <environment>]
 *   node scripts/db-backup.js verify  <file>
 *   node scripts/db-backup.js restore <file> --confirm <database>@<host>
 *                                     [--drop-extra] [--allow-different-source] [--no-safety-backup]
 *
 * Reads DATABASE_URL and DATABASE_SCHEMA (default `store`) — the variables the
 * CMS uses — and needs psql, pg_dump and pg_restore of the server's major
 * version or newer on PATH. It runs as the CMS's own least-privilege role; it
 * needs no administrator.
 *
 * ── WHAT EACH COMMAND PROVES ────────────────────────────────────────────────
 *
 *   backup   writes a custom-format archive of ONE schema and, next to it, a
 *            manifest (<file>.manifest.json): where it came from, when, the
 *            server version, a SHA-256 of the archive, every relation in it
 *            and the exact row count of every table — counted by reading the
 *            archive back, not by asking the database.
 *
 *   verify   a FILE check. The archive matches its checksum, decompresses end
 *            to end, and holds the tables and row counts the manifest lists.
 *            It does NOT prove the backup restores: only a restore does.
 *
 *   restore  REPLACES the schema with the archive, in ONE transaction:
 *              1. every object in the schema is dropped — including tables,
 *                 functions and types created after the backup. (A plain
 *                 `pg_restore --clean` only drops what the archive knows
 *                 about, so later additions would survive it.)
 *              2. the archive is replayed;
 *              3. before the commit, the schema must contain exactly the
 *                 archive's relations with exactly the manifest's row counts,
 *                 every index must be valid, and no object in any OTHER
 *                 schema may have been created or dropped.
 *            If any step fails the transaction rolls back and the database is
 *            exactly as it was. Stop the CMS first.
 *
 * ── WHAT RESTORE REFUSES ────────────────────────────────────────────────────
 *
 *   - no `--confirm <database>@<host>` naming the target in DATABASE_URL;
 *   - an archive taken from a DIFFERENT database than the target (another
 *     project or environment), unless `--allow-different-source`;
 *   - an archive from a newer PostgreSQL major version than the target, or
 *     client tools older than the archive;
 *   - a schema name different from the archive's;
 *   - objects in the target that are not in the archive, unless `--drop-extra`
 *     (they are listed, so nothing disappears unannounced);
 *   - objects in the schema the connecting role does not own, or objects in
 *     another schema that depend on this one (dropping would reach outside).
 *
 * Before replacing anything it takes a safety backup of the target as it is
 * (skip with `--no-safety-backup`).
 *
 * No password is printed, written to the manifest or passed on a command
 * line: connection details go to the client tools through the environment.
 */
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const MANIFEST_VERSION = 1;

class Refusal extends Error {}
const refuse = (message) => {
  throw new Refusal(message);
};

function target() {
  const raw = (process.env.DATABASE_URL || '').trim();
  if (!raw) refuse('DATABASE_URL is not set.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    refuse('DATABASE_URL is not a URL.');
  }
  const schema = (process.env.DATABASE_SCHEMA || 'store').trim();
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) refuse('DATABASE_SCHEMA must be a plain lower-case identifier.');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const env = {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database,
    PGAPPNAME: 'store-db-backup',
    PGCONNECT_TIMEOUT: process.env.PGCONNECT_TIMEOUT || '20',
  };
  // The same TLS decision as the CMS (config/database.ts): verify when a CA is given.
  const caFile = (process.env.DATABASE_SSL_CA_FILE || '').trim();
  if (caFile) {
    env.PGSSLROOTCERT = path.resolve(caFile);
    env.PGSSLMODE = 'verify-full';
  } else if (process.env.DATABASE_SSL === 'true' && !env.PGSSLMODE) {
    env.PGSSLMODE = 'require';
  }
  return { env, schema, database, host: url.hostname, port: env.PGPORT };
}

function tool(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.error) refuse(`${command} could not be started (${result.error.code}). Install the PostgreSQL client tools.`);
  return result;
}

const majorOf = (versionText) => Number((/(\d+)(?:\.\d+)?/.exec(versionText || '') || [])[1] || 0);
// "pg_dump (PostgreSQL) 17.5 (Ubuntu 17.5-1.pgdg24.04+1)": the number right after the first parenthesis.
const toolMajor = (command) => majorOf((/\)\s*(\d+)/.exec(tool(command, ['--version']).stdout || '') || [])[1]);

/** Runs SQL through psql on stdin (never on the command line) and returns rows of fields. */
function query(env, sql) {
  const result = tool('psql', ['-X', '-At', '-F', '\x1f', '-v', 'ON_ERROR_STOP=1', '-f', '-'], { env, input: `set statement_timeout = 0;\n${sql}\n` });
  if (result.status !== 0) refuse(`the database refused a query: ${(result.stderr || '').trim().split(/\r?\n/)[0]}`);
  return result.stdout.split(/\r?\n/).filter((line) => line !== '' && line !== 'SET').map((line) => line.split('\x1f'));
}

function identity(t) {
  const [[versionNum, version, database, user]] = query(t.env, "select current_setting('server_version_num'), current_setting('server_version'), current_database(), current_user;");
  // The cluster's own identifier: the same on every connection to this server,
  // different on every other server, whatever hostname was used to reach it.
  let systemIdentifier = null;
  const control = tool('psql', ['-X', '-At', '-f', '-'], { env: t.env, input: 'select system_identifier from pg_control_system();\n' });
  if (control.status === 0 && /^\d+$/.test(control.stdout.trim())) systemIdentifier = control.stdout.trim();
  return { host: t.host, port: t.port, database, schema: t.schema, systemIdentifier, serverVersion: version, serverVersionNum: Number(versionNum), user };
}

const sameDatabase = (a, b) =>
  a.database === b.database && (a.systemIdentifier && b.systemIdentifier ? a.systemIdentifier === b.systemIdentifier : a.host === b.host && a.port === b.port);

function sha256(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(1024 * 1024);
  let read;
  while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  fs.closeSync(fd);
  return hash.digest('hex');
}

/** The archive's table of contents: which relations, functions and types it will create. */
function archiveContents(file, schema) {
  const result = tool('pg_restore', ['--list', file]);
  if (result.status !== 0) refuse('the file is not a readable PostgreSQL archive.');
  const contents = { tables: [], indexes: [], sequences: [], views: [], routines: [], types: [], archiveVersion: null };
  for (const line of result.stdout.split(/\r?\n/)) {
    const dumped = /^;\s+Dumped from database version:\s+(\S+)/.exec(line);
    if (dumped) contents.archiveVersion = dumped[1];
    const entry = /^\d+; \d+ \d+ (TABLE DATA|TABLE|SEQUENCE SET|SEQUENCE OWNED BY|SEQUENCE|INDEX|MATERIALIZED VIEW DATA|MATERIALIZED VIEW|VIEW|FK CONSTRAINT|CONSTRAINT|FUNCTION|PROCEDURE|AGGREGATE|TYPE|DOMAIN) (\S+) (.+) \S+$/.exec(line);
    if (!entry || entry[2] !== schema) continue;
    const [, kind, , name] = entry;
    if (kind === 'TABLE') contents.tables.push(name);
    else if (kind === 'INDEX') contents.indexes.push(name);
    else if (kind === 'CONSTRAINT') {
      // "table constraint_name": primary keys and unique constraints own an index of the same name.
      contents.indexes.push(name.split(' ').pop());
    } else if (kind === 'SEQUENCE') contents.sequences.push(name);
    else if (kind === 'VIEW' || kind === 'MATERIALIZED VIEW') contents.views.push(name);
    else if (kind === 'FUNCTION' || kind === 'PROCEDURE' || kind === 'AGGREGATE') contents.routines.push(name.replace(/\(.*$/, ''));
    else if (kind === 'TYPE' || kind === 'DOMAIN') contents.types.push(name);
  }
  for (const key of ['tables', 'indexes', 'sequences', 'views', 'routines', 'types']) contents[key] = [...new Set(contents[key])].sort();
  return contents;
}

const unquote = (identifier) => (identifier.startsWith('"') ? identifier.slice(1, -1).replace(/""/g, '"') : identifier);

/** Reads every row out of the archive and counts them per table. Proves the data decompresses. */
function countArchiveRows(file, schema) {
  return new Promise((resolve, reject) => {
    const child = spawn('pg_restore', ['--data-only', `--schema=${schema}`, '--file=-', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    const counts = {};
    let current = null;
    let stderr = '';
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', () => reject(new Refusal('pg_restore could not be started. Install the PostgreSQL client tools.')));
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (current === null) {
        const copy = /^COPY ("(?:[^"]|"")+"|[^\s."]+)\.("(?:[^"]|"")+"|[^\s."]+) \(.*\) FROM stdin;$/.exec(line);
        if (copy) {
          current = unquote(copy[2]);
          counts[current] = counts[current] || 0;
        }
      } else if (line === '\\.') current = null;
      else counts[current] += 1;
    });
    child.on('close', (code) => {
      if (code !== 0) reject(new Refusal(`the archive's data could not be read back (${stderr.trim().split(/\r?\n/)[0] || `pg_restore exited with ${code}`}).`));
      else resolve(counts);
    });
  });
}

const manifestPath = (file) => `${file}.manifest.json`;

function readManifest(file) {
  if (!fs.existsSync(file)) refuse(`no such file: ${file}`);
  if (!fs.existsSync(manifestPath(file))) refuse(`the manifest ${path.basename(manifestPath(file))} is missing. Without it the archive's origin and contents cannot be checked.`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath(file), 'utf8'));
  } catch {
    refuse('the manifest is not valid JSON.');
  }
  if (manifest.manifestVersion !== MANIFEST_VERSION || !manifest.source || !manifest.archive || !manifest.tables) refuse('the manifest is not one this tool wrote.');
  return manifest;
}

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);

/** FILE verification: checksum, readable contents, rows match the manifest. */
async function verifyFile(file) {
  const manifest = readManifest(file);
  const size = fs.statSync(file).size;
  if (size !== manifest.archive.bytes || sha256(file) !== manifest.archive.sha256) refuse('the archive does not match its manifest checksum. It was changed, truncated or paired with the wrong manifest.');
  const contents = archiveContents(file, manifest.source.schema);
  if (!sameList(contents.tables, manifest.relations.tables) || !sameList(contents.indexes, manifest.relations.indexes)) {
    refuse('the archive does not hold the tables and indexes its manifest lists.');
  }
  const counts = await countArchiveRows(file, manifest.source.schema);
  for (const table of manifest.relations.tables) {
    if ((counts[table] || 0) !== manifest.tables[table]) refuse(`table ${table} holds ${counts[table] || 0} rows in the archive, but the manifest says ${manifest.tables[table]}.`);
  }
  return manifest;
}

const totalRows = (manifest) => Object.values(manifest.tables).reduce((sum, rows) => sum + rows, 0);

async function backup(fileArg, label) {
  const t = target();
  const source = identity(t);
  delete source.user;
  if (toolMajor('pg_dump') < Math.floor(source.serverVersionNum / 10000)) refuse(`pg_dump is older than the server (PostgreSQL ${source.serverVersion}). Install matching client tools.`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.resolve(fileArg || `store-${stamp}.dump`);
  if (fs.existsSync(file)) refuse(`${file} already exists. Backups are never overwritten.`);
  const dump = tool('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--schema=${t.schema}`, `--file=${file}`], { env: t.env });
  if (dump.status !== 0) {
    fs.rmSync(file, { force: true });
    refuse(`pg_dump failed: ${(dump.stderr || '').trim().split(/\r?\n/)[0]}`);
  }
  const contents = archiveContents(file, t.schema);
  if (contents.tables.length === 0) {
    fs.rmSync(file, { force: true });
    refuse(`schema "${t.schema}" has no tables. Nothing was backed up.`);
  }
  const counts = await countArchiveRows(file, t.schema);
  const manifest = {
    manifestVersion: MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    label: label || null,
    source,
    archive: { file: path.basename(file), format: 'pg_dump custom', bytes: fs.statSync(file).size, sha256: sha256(file), dumpedFromVersion: contents.archiveVersion },
    relations: { tables: contents.tables, indexes: contents.indexes, sequences: contents.sequences, views: contents.views },
    routines: contents.routines,
    types: contents.types,
    tables: Object.fromEntries(contents.tables.map((table) => [table, counts[table] || 0])),
  };
  fs.writeFileSync(manifestPath(file), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  console.log(`db-backup: schema "${t.schema}" of ${source.database}@${t.host} (PostgreSQL ${source.serverVersion}) -> ${file}`);
  console.log(`db-backup: ${contents.tables.length} tables, ${totalRows(manifest)} rows, ${manifest.archive.bytes} bytes, sha256 ${manifest.archive.sha256.slice(0, 16)}…`);
  console.log(`db-backup: manifest ${manifestPath(file)}. Keep the two files together. A backup is proven only by restoring it.`);
  return file;
}

const literal = (value) => `'${String(value).replace(/'/g, "''")}'`;
const ident = (value) => `"${String(value).replace(/"/g, '""')}"`;

/** What is in the target schema now, and whether anything outside depends on it. */
function inventory(t) {
  const s = literal(t.schema);
  const rows = query(
    t.env,
    `select case c.relkind when 'r' then 'table' when 'p' then 'table' when 'i' then 'index' when 'I' then 'index' when 'S' then 'sequence' when 'v' then 'view' when 'm' then 'view' else 'other' end,
            c.relname, pg_get_userbyid(c.relowner) = current_user
     from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = ${s} and c.relkind in ('r','p','i','I','S','v','m')
     union all
     select 'routine', p.proname, pg_get_userbyid(p.proowner) = current_user from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ${s}
     union all
     select 'type', y.typname, pg_get_userbyid(y.typowner) = current_user from pg_type y join pg_namespace n on n.oid = y.typnamespace
     where n.nspname = ${s} and y.typtype in ('e','d','r') ;`,
  );
  const found = { table: [], index: [], sequence: [], view: [], routine: [], type: [] };
  const foreign = [];
  for (const [kind, name, owned] of rows) {
    if (!found[kind]) continue;
    found[kind].push(name);
    if (owned !== 't') foreign.push(`${kind} ${name}`);
  }
  const dependents = query(
    t.env,
    `select distinct dn.nspname || '.' || dc.relname
     from pg_constraint con
     join pg_class rc on rc.oid = con.confrelid join pg_namespace rn on rn.oid = rc.relnamespace
     join pg_class dc on dc.oid = con.conrelid join pg_namespace dn on dn.oid = dc.relnamespace
     where con.contype = 'f' and rn.nspname = ${s} and dn.nspname <> ${s}
     union
     select distinct vn.nspname || '.' || v.relname
     from pg_depend d
     join pg_rewrite rw on d.classid = 'pg_rewrite'::regclass and rw.oid = d.objid
     join pg_class v on v.oid = rw.ev_class join pg_namespace vn on vn.oid = v.relnamespace
     join pg_class sc on d.refclassid = 'pg_class'::regclass and sc.oid = d.refobjid join pg_namespace sn on sn.oid = sc.relnamespace
     where sn.nspname = ${s} and vn.nspname <> ${s};`,
  ).map(([name]) => name);
  return { found, foreign, dependents };
}

/** SQL that runs inside the restore transaction, before and after the archive is replayed. */
function restoreScript(schema, manifest) {
  const s = literal(schema);
  const fingerprint = `(select coalesce(md5(string_agg(n.nspname::text || '.' || c.relname::text || ':' || c.relkind::text, ',' order by n.nspname, c.relname, c.relkind)), 'none')
     from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
     where n.nspname <> ${s} and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)')`;
  const before = `
set statement_timeout = 0;
set lock_timeout = '30s';
set client_min_messages = warning;
select pg_catalog.set_config('store_restore.outside', ${fingerprint}, true) is not null;
do $restore$
declare
  r record;
  remaining int;
begin
  perform pg_catalog.set_config('search_path', 'pg_catalog', true);
  for r in select c.oid::regclass::text as name, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = ${s} and c.relkind in ('v', 'm') loop
    execute format('drop %s if exists %s cascade', case r.relkind when 'm' then 'materialized view' else 'view' end, r.name);
  end loop;
  for r in select c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = ${s} and c.relkind in ('r', 'p') and not c.relispartition loop
    execute format('drop table if exists %s cascade', r.name);
  end loop;
  for r in select c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = ${s} and c.relkind = 'S' loop
    execute format('drop sequence if exists %s cascade', r.name);
  end loop;
  for r in select p.oid::regprocedure::text as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ${s} loop
    execute format('drop routine if exists %s cascade', r.name);
  end loop;
  for r in select y.oid::regtype::text as name, y.typtype from pg_type y join pg_namespace n on n.oid = y.typnamespace where n.nspname = ${s} and y.typtype in ('e', 'd', 'r') loop
    execute format('drop %s if exists %s cascade', case r.typtype when 'd' then 'domain' else 'type' end, r.name);
  end loop;
  select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = ${s})
       + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = ${s}) into remaining;
  if remaining > 0 then
    raise exception 'restore: % objects in schema % could not be removed. Nothing was changed.', remaining, ${s};
  end if;
end
$restore$;
`;
  const expectedRelations = [
    ...manifest.relations.tables.map((name) => `t:${name}`),
    ...manifest.relations.indexes.map((name) => `i:${name}`),
    ...manifest.relations.sequences.map((name) => `s:${name}`),
    ...manifest.relations.views.map((name) => `v:${name}`),
  ].sort();
  const counts = manifest.relations.tables
    .map((table) => `  select count(*) into actual from ${ident(schema)}.${ident(table)};\n  if actual <> ${Number(manifest.tables[table])} then raise exception 'restore: table % holds % rows, the backup holds %. Rolled back.', ${literal(table)}, actual, ${Number(manifest.tables[table])}; end if;`)
    .join('\n');
  const after = `
set statement_timeout = 0;
do $verify$
declare
  actual bigint;
  found text[];
  expected text[] := array[${expectedRelations.map(literal).join(', ')}]::text[];
  broken text;
begin
  select coalesce(array_agg(k order by k), '{}') into found from (
    select case when c.relkind in ('r', 'p') then 't:' when c.relkind in ('i', 'I') then 'i:' when c.relkind = 'S' then 's:' else 'v:' end || c.relname as k
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = ${s} and c.relkind in ('r', 'p', 'i', 'I', 'S', 'v', 'm')
  ) relations;
  if exists (select 1 from unnest(found) k where k <> all (expected)) or exists (select 1 from unnest(expected) k where k <> all (found)) then
    raise exception 'restore: the schema does not hold exactly the relations of the backup (unexpected: %; missing: %). Rolled back.',
      coalesce((select string_agg(k, ', ') from (select k from unnest(found) k where k <> all (expected) limit 8) u), 'none'),
      coalesce((select string_agg(k, ', ') from (select k from unnest(expected) k where k <> all (found) limit 8) m), 'none');
  end if;
  select string_agg(c.relname, ', ') into broken
  from pg_catalog.pg_index i join pg_catalog.pg_class c on c.oid = i.indexrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where n.nspname = ${s} and not (i.indisvalid and i.indisready);
  if broken is not null then
    raise exception 'restore: invalid indexes after the restore: %. Rolled back.', broken;
  end if;
${counts}
  if ${fingerprint} <> pg_catalog.current_setting('store_restore.outside') then
    raise exception 'restore: an object outside schema % was created or dropped during the restore. Rolled back.', ${s};
  end if;
end
$verify$;
`;
  return { before, after };
}

/** One psql session, one transaction: drop, replay the archive, verify, commit. */
function replay(t, file, script) {
  return new Promise((resolve, reject) => {
    const psql = spawn('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', '-'], { env: t.env, stdio: ['pipe', 'ignore', 'pipe'] });
    const archive = spawn('pg_restore', ['--no-owner', '--no-privileges', `--schema=${t.schema}`, '--file=-', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    let psqlError = '';
    let archiveError = '';
    psql.stderr.on('data', (chunk) => (psqlError += chunk));
    archive.stderr.on('data', (chunk) => (archiveError += chunk));
    psql.on('error', () => reject(new Refusal('psql could not be started. Install the PostgreSQL client tools.')));
    archive.on('error', () => reject(new Refusal('pg_restore could not be started. Install the PostgreSQL client tools.')));
    psql.stdin.on('error', () => {}); // psql exits early on an error; its stderr says why.
    psql.stdin.write(script.before);
    archive.stdout.pipe(psql.stdin, { end: false });
    archive.on('close', (code) => {
      if (code !== 0) {
        // An unterminated stream never reaches COMMIT: abort the transaction explicitly.
        psql.stdin.end('\n\\.\nrollback;\n');
        archiveError = archiveError || `pg_restore exited with ${code}`;
        return;
      }
      psql.stdin.end(script.after);
    });
    psql.on('close', (code) => {
      if (archiveError) return reject(new Refusal(`the archive could not be replayed (${archiveError.trim().split(/\r?\n/)[0]}). The transaction was rolled back; the database is unchanged.`));
      if (code !== 0) {
        const reason = psqlError.split(/\r?\n/).find((line) => /ERROR|FATAL/.test(line)) || psqlError.trim().split(/\r?\n/)[0] || `psql exited with ${code}`;
        return reject(new Refusal(`${reason.replace(/^psql:[^:]*:\d+:\s*/, '').trim()} — the transaction was rolled back; the database is unchanged.`));
      }
      resolve();
    });
  });
}

async function restore(fileArg, flags) {
  if (!fileArg) refuse('restore needs an archive file.');
  const file = path.resolve(fileArg);
  // 1. The file, before the database is even contacted.
  const manifest = await verifyFile(file);
  // 2. The target.
  const t = target();
  const current = identity(t);
  const source = manifest.source;
  console.log(`db-backup: archive  ${source.database}@${source.host} schema "${source.schema}", PostgreSQL ${source.serverVersion}, taken ${manifest.createdAt}${manifest.label ? `, label "${manifest.label}"` : ''}`);
  console.log(`db-backup: target   ${current.database}@${t.host} schema "${t.schema}", PostgreSQL ${current.serverVersion}`);

  if (source.schema !== t.schema) refuse(`the archive holds schema "${source.schema}" but DATABASE_SCHEMA is "${t.schema}".`);
  const sourceMajor = Math.floor(source.serverVersionNum / 10000);
  const targetMajor = Math.floor(current.serverVersionNum / 10000);
  if (sourceMajor > targetMajor) refuse(`the archive comes from PostgreSQL ${sourceMajor}; the target is PostgreSQL ${targetMajor}. Restoring into an older major version is not supported.`);
  if (toolMajor('pg_restore') < sourceMajor) refuse(`pg_restore is older than the archive (PostgreSQL ${sourceMajor}). Install matching client tools.`);
  if (!sameDatabase(source, current) && !flags.has('--allow-different-source')) {
    refuse('the archive was NOT taken from this database (a different server, project or environment). If that is intended — a rehearsal, or a move to a new project — add --allow-different-source.');
  }
  const expected = `${current.database}@${t.host}`;
  if (flags.get('--confirm') !== expected) {
    refuse(`restore REPLACES every object in schema "${t.schema}" of ${expected}. Stop the CMS, then re-run with: --confirm ${expected}`);
  }

  // 3. What is there now.
  const { found, foreign, dependents } = inventory(t);
  if (foreign.length > 0) refuse(`schema "${t.schema}" holds objects that ${current.user} does not own and cannot replace: ${foreign.join(', ')}.`);
  if (dependents.length > 0) refuse(`objects in other schemas depend on schema "${t.schema}": ${dependents.join(', ')}. Replacing the schema would reach outside it. Nothing was changed.`);
  const extra = [
    ...found.table.filter((name) => !manifest.relations.tables.includes(name)).map((name) => `table ${name}`),
    ...found.view.filter((name) => !manifest.relations.views.includes(name)).map((name) => `view ${name}`),
    ...found.sequence.filter((name) => !manifest.relations.sequences.includes(name)).map((name) => `sequence ${name}`),
    ...found.index.filter((name) => !manifest.relations.indexes.includes(name)).map((name) => `index ${name}`),
    ...found.routine.filter((name) => !(manifest.routines || []).includes(name)).map((name) => `routine ${name}`),
    ...found.type.filter((name) => !(manifest.types || []).includes(name)).map((name) => `type ${name}`),
  ];
  if (extra.length > 0) {
    console.log(`db-backup: the target holds ${extra.length} object(s) that are NOT in the archive: ${extra.join(', ')}`);
    if (!flags.has('--drop-extra')) refuse('they would be dropped by the restore. If that is intended, add --drop-extra. Nothing was changed.');
  }

  // 4. A way back.
  if (found.table.length > 0 && !flags.has('--no-safety-backup')) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const safety = path.join(path.dirname(file), `pre-restore-${current.database}-${stamp}.dump`);
    await backup(safety, 'pre-restore safety backup');
  }

  // 5. Replace, in one transaction, verified before the commit.
  await replay(t, file, restoreScript(t.schema, manifest));

  // 6. Read back after the commit, on a new connection.
  const rows = Number(query(t.env, manifest.relations.tables.map((table) => `select count(*) from ${ident(t.schema)}.${ident(table)}`).join(' union all ') + ';').reduce((sum, [count]) => sum + Number(count), 0));
  if (rows !== totalRows(manifest)) refuse(`after the commit the schema holds ${rows} rows; the backup holds ${totalRows(manifest)}. Investigate before starting the CMS.`);
  const unique = query(t.env, `select count(*) from pg_indexes where schemaname = ${literal(t.schema)} and indexdef ilike 'create unique index%';`)[0][0];
  console.log(`db-backup: RESTORED AND VERIFIED — ${manifest.relations.tables.length} tables, ${rows} rows, ${manifest.relations.indexes.length} indexes (${unique} unique), no object outside "${t.schema}" created or dropped.`);
  console.log('db-backup: start the CMS and check GET /_ready. It re-verifies the financial unique indexes at boot and refuses to start without them.');
}

function parseFlags(args) {
  const flags = new Map();
  const positional = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--confirm' || arg === '--label') flags.set(arg, args[++index]);
    else if (arg.startsWith('--')) flags.set(arg, true);
    else positional.push(arg);
  }
  return { flags, positional };
}

async function main() {
  const [action, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);
  if (action === 'backup') {
    await backup(positional[0], flags.get('--label'));
  } else if (action === 'verify') {
    if (!positional[0]) refuse('verify needs an archive file.');
    const manifest = await verifyFile(path.resolve(positional[0]));
    console.log(`db-backup: FILE OK — checksum matches, ${manifest.relations.tables.length} tables and ${totalRows(manifest)} rows read back from the archive, as the manifest lists.`);
    console.log(`db-backup: from ${manifest.source.database}@${manifest.source.host} schema "${manifest.source.schema}", PostgreSQL ${manifest.source.serverVersion}, taken ${manifest.createdAt}.`);
    console.log('db-backup: this is a file check, not a restore test. Rehearse a restore into a disposable database to prove the backup.');
  } else if (action === 'restore') {
    await restore(positional[0], flags);
  } else {
    refuse('usage: db-backup.js backup [file] [--label <env>] | verify <file> | restore <file> --confirm <database>@<host> [--drop-extra] [--allow-different-source] [--no-safety-backup]');
  }
}

main().catch((error) => {
  if (error instanceof Refusal) console.error(`db-backup: REFUSED — ${error.message}`);
  else console.error(`db-backup: failed — ${error.message}`);
  process.exit(1);
});

// Not used at runtime; documents that nothing here writes outside the given paths.
void os;
