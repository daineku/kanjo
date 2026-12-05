/**
 * Guard for `npm run test:postgres`.
 *
 * The end-to-end suite creates and drops its own schema, so it must only ever
 * be pointed at a disposable server. Without TEST_DATABASE_URL the suite would
 * silently run on SQLite and report a PostgreSQL pass that never happened —
 * this makes that an error instead.
 *
 *   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/store_test npm run test:postgres
 */
const url = (process.env.TEST_DATABASE_URL || '').trim();

if (!url) {
  console.error('TEST_DATABASE_URL is not set. Point it at a DISPOSABLE PostgreSQL database (localhost or a CI service).');
  process.exit(1);
}
if (!/^postgres(ql)?:\/\//.test(url)) {
  console.error('TEST_DATABASE_URL must be a postgres:// URL.');
  process.exit(1);
}
