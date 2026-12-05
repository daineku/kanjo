/**
 * Backup and restore of the store's PostgreSQL schema.
 *
 *   node scripts/db-backup.js backup  [file]                 schema -> custom-format dump
 *   node scripts/db-backup.js restore <file> --confirm <db>  dump -> schema (REPLACES it)
 *   node scripts/db-backup.js verify  <file>                 lists the dump without touching a database
 *
 * Reads DATABASE_URL and DATABASE_SCHEMA (default `store`) from the
 * environment — the same variables the CMS uses — and needs `pg_dump` /
 * `pg_restore` of the server's major version or newer on PATH.
 *
 * Only the store's schema is dumped or replaced. Nothing else in the database
 * is read or written, and the connection string is passed in the environment,
 * never on a command line where a process list would show the password.
 *
 * `restore` DROPS the schema's current tables. It refuses to run unless
 * `--confirm` names the database in DATABASE_URL, so a restore aimed at the
 * wrong environment fails instead of succeeding. Stop the CMS first.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function fail(message) {
  console.error(`db-backup: ${message}`);
  process.exit(1);
}

function target() {
  const raw = (process.env.DATABASE_URL || '').trim();
  if (!raw) fail('DATABASE_URL is not set.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('DATABASE_URL is not a URL.');
  }
  const schema = (process.env.DATABASE_SCHEMA || 'store').trim();
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) fail('DATABASE_SCHEMA is not a plain identifier.');
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const env = {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database,
  };
  if (process.env.DATABASE_SSL === 'true' && !env.PGSSLMODE) env.PGSSLMODE = 'require';
  return { env, schema, database, host: url.hostname };
}

function run(command, args, env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.error) fail(`${command} could not be started (${result.error.code}). Install the PostgreSQL client tools.`);
  if (result.status !== 0) fail(`${command} exited with ${result.status}.`);
}

const [action, fileArg, ...rest] = process.argv.slice(2);

if (action === 'backup') {
  const { env, schema, database, host } = target();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.resolve(fileArg || `store-${stamp}.dump`);
  run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--schema=${schema}`, `--file=${file}`], env);
  console.log(`db-backup: schema "${schema}" of ${database}@${host} -> ${file} (${fs.statSync(file).size} bytes)`);
} else if (action === 'verify') {
  if (!fileArg || !fs.existsSync(fileArg)) fail('verify needs an existing dump file.');
  const result = spawnSync('pg_restore', ['--list', path.resolve(fileArg)], { encoding: 'utf8' });
  if (result.status !== 0) fail('the file is not a readable dump.');
  const tables = result.stdout.split('\n').filter((line) => / TABLE DATA /.test(line)).length;
  console.log(`db-backup: readable dump, ${tables} tables with data`);
} else if (action === 'restore') {
  if (!fileArg || !fs.existsSync(fileArg)) fail('restore needs an existing dump file.');
  const { env, schema, database, host } = target();
  const confirmed = rest[0] === '--confirm' ? rest[1] : undefined;
  if (confirmed !== database) {
    fail(`restore REPLACES schema "${schema}" in database "${database}" on ${host}. Re-run with: --confirm ${database}`);
  }
  run('pg_restore', ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--single-transaction', `--schema=${schema}`, `--dbname=${database}`, path.resolve(fileArg)], env);
  console.log(`db-backup: restored schema "${schema}" of ${database}@${host} from ${fileArg}`);
} else {
  fail('usage: db-backup.js backup [file] | restore <file> --confirm <database> | verify <file>');
}
