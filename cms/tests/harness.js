/**
 * Test harness: a REAL Strapi instance, with its HTTP server, on a throwaway
 * database, with the MOCK payment provider.
 *
 * Everything below talks to the same code production runs — the Document
 * Service guards, the raw-SQL stock counters, the storefront routes and the
 * webhook signature check. The only substitution is the payment provider,
 * which is the mock (src/commerce/payments/mock.ts): these tests prove the
 * order/stock/refund logic, NOT that Stripe's API accepts our requests.
 *
 * ── TWO DATABASES ───────────────────────────────────────────────────────────
 *
 *   default               a throwaway SQLite file per suite (fast, no setup)
 *   TEST_DATABASE_URL     PostgreSQL — what production runs. Each suite gets
 *                         its OWN SCHEMA (`t_<name>_<pid>`), created here and
 *                         dropped afterwards, so the suite never touches
 *                         `public` or any other schema in that database.
 *
 * `npm run test:postgres` runs the same suites against PostgreSQL. Point it at
 * a disposable server (a local cluster or a CI service container) — never at
 * a database that holds anything.
 */
const fs = require('node:fs');
const path = require('node:path');
const { createStrapi } = require('@strapi/strapi');

const appDir = path.resolve(__dirname, '..');
const TOKEN = 'test-storefront-token-0123456789abcdef0123';
const WEBHOOK_SECRET = 'test-mock-webhook-secret';

const POSTGRES_URL = (process.env.TEST_DATABASE_URL || '').trim();
const DIALECT = POSTGRES_URL ? 'postgres' : 'sqlite';

/** Refuses anything that does not look like a throwaway test server. */
function assertDisposable(url) {
  const { hostname, pathname } = new URL(url);
  const local = ['localhost', '127.0.0.1', '::1', 'postgres'].includes(hostname);
  const named = /test/i.test(pathname);
  if (!local && !(named && process.env.TEST_DATABASE_ALLOW_REMOTE === 'true')) {
    throw new Error(`TEST_DATABASE_URL points at "${hostname}${pathname}". The test suites create and drop schemas; they only run against localhost (or, with TEST_DATABASE_ALLOW_REMOTE=true, a remote database whose name contains "test").`);
  }
}

async function withPg(fn) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: POSTGRES_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function startStrapi(name) {
  let cleanup;
  const database = {};
  if (DIALECT === 'postgres') {
    assertDisposable(POSTGRES_URL);
    const schema = `t_${name.replace(/[^a-z0-9]/gi, '_')}_${process.pid}`.toLowerCase();
    await withPg((client) => client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE; CREATE SCHEMA "${schema}";`));
    Object.assign(database, { DATABASE_CLIENT: 'postgres', DATABASE_URL: POSTGRES_URL, DATABASE_SCHEMA: schema, DATABASE_SSL: 'false', DATABASE_POOL_MIN: '0' });
    cleanup = () => withPg((client) => client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE;`));
  } else {
    const db = path.join(appDir, '.tmp', `test-${name}-${process.pid}.db`);
    fs.mkdirSync(path.dirname(db), { recursive: true });
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(db + suffix, { force: true });
    Object.assign(database, { DATABASE_CLIENT: 'sqlite', DATABASE_FILENAME: path.relative(appDir, db) });
    cleanup = async () => {
      for (const suffix of ['', '-wal', '-shm']) fs.rmSync(db + suffix, { force: true });
    };
  }

  Object.assign(process.env, {
    NODE_ENV: 'test',
    ...database,
    HOST: '127.0.0.1',
    PORT: '0',
    APP_KEYS: 'testKeyA,testKeyB',
    API_TOKEN_SALT: 'test-salt',
    ADMIN_JWT_SECRET: 'test-admin-secret',
    TRANSFER_TOKEN_SALT: 'test-transfer-salt',
    JWT_SECRET: 'test-jwt-secret',
    ENCRYPTION_KEY: 'test-encryption-key',
    PAYMENT_PROVIDER: 'mock',
    MOCK_PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STOREFRONT_API_TOKEN: TOKEN,
    STOREFRONT_ORIGIN: 'http://localhost:3000',
    CRON_ENABLED: 'false',
    STORE_ALLOW_SAMPLE_CATALOG: 'false',
    ORDER_REFERENCE_PREFIX: '',
    STORE_NAME: '',
    // Captured in memory; see src/email/providers.ts.
    EMAIL_PROVIDER: 'memory',
    EMAIL_FROM: 'Test Store <orders@store.test>',
    EMAIL_ADMIN_TO: 'ops@store.test',
  });

  const strapi = await createStrapi({ appDir, distDir: path.join(appDir, 'dist') }).load();
  strapi.log.level = 'error';
  // A suite that silently fell back to the other database proves nothing.
  const actual = strapi.db.config.connection.client;
  if (actual !== DIALECT) throw new Error(`Expected the ${DIALECT} client, but Strapi is running on ${actual}.`);
  await strapi.listen();
  const { port } = strapi.server.httpServer.address();
  const base = `http://127.0.0.1:${port}/api/storefront`;

  const api = async (method, route, body, headers = {}) => {
    const response = await fetch(base + route, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-store-client-ip': `10.0.0.${Math.floor(Math.random() * 250)}`, ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: response.status, body: json };
  };

  const stop = async () => {
    await strapi.destroy();
    await cleanup();
  };

  return { strapi, api, base, stop, TOKEN, WEBHOOK_SECRET, dialect: DIALECT };
}

const lib = (name) => require(path.join(appDir, 'dist', 'src', ...name.split('/')));

/** Runs `fn` as if it were a Content Manager request by `email` — i.e. through the admin guards. */
function asAdmin(strapi, fn, email = 'owner@example.test') {
  const ctx = { request: { url: '/content-manager/collection-types/x' }, state: { user: { email } } };
  return strapi.requestContext.run(ctx, fn);
}

module.exports = { startStrapi, lib, asAdmin, DIALECT };
