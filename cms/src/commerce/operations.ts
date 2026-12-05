import type { Core } from '@strapi/strapi';

import { env as processEnv, isProduction, type Env } from './config';

/**
 * What a hosted deployment needs that a laptop does not.
 *
 * ── THE FIRST ADMIN ─────────────────────────────────────────────────────────
 *
 * Strapi lets the FIRST VISITOR to an empty admin create the Super Admin
 * (`POST /admin/register-admin`). On a laptop that is convenient. On a public
 * HTTPS address it is a race between the owner and anyone who finds the URL,
 * and the winner owns orders, refunds and API tokens.
 *
 * So in production that endpoint is closed, always. The first Super Admin is
 * created by the process itself, at boot, from two environment variables that
 * only someone with access to the host can set:
 *
 *   ADMIN_BOOTSTRAP_EMAIL
 *   ADMIN_BOOTSTRAP_PASSWORD   (at least 12 characters, mixed case and a digit)
 *
 * They are read only while the admin table is empty. Once the account exists
 * they are ignored and should be removed from the host; the owner changes the
 * password in the admin on first sign-in. Further administrators are invited
 * from inside the admin, which is unaffected.
 *
 * ── READINESS ───────────────────────────────────────────────────────────────
 *
 * Strapi's own `/_health` says the HTTP server is up. `GET /_ready` also runs
 * a query, so a host's health check restarts a process that has lost its
 * database instead of routing customers to it. It returns no detail.
 */

export type AdminBootstrap =
  | { kind: 'none' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'create'; email: string; password: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function adminBootstrapFromEnv(env: Env): AdminBootstrap {
  const email = (env.ADMIN_BOOTSTRAP_EMAIL ?? '').trim().toLowerCase();
  const password = env.ADMIN_BOOTSTRAP_PASSWORD ?? '';
  if (!email && !password) return { kind: 'none' };
  if (!email || !password) return { kind: 'invalid', reason: 'ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD must be set together' };
  if (!EMAIL.test(email)) return { kind: 'invalid', reason: 'ADMIN_BOOTSTRAP_EMAIL is not an email address' };
  if (password.length < 12 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return { kind: 'invalid', reason: 'ADMIN_BOOTSTRAP_PASSWORD needs at least 12 characters with upper case, lower case and a digit' };
  }
  return { kind: 'create', email, password };
}

/** Open self-registration of the first admin is a development convenience only. */
export function openAdminRegistrationAllowed(env: Env): boolean {
  return !isProduction(env);
}

export type FirstAdminState = 'exists' | 'created' | 'missing';

/**
 * Creates the first Super Admin from the environment when there is none.
 * Never touches an existing account, never logs the password.
 */
export async function ensureFirstAdmin(strapi: Core.Strapi, env: Env = processEnv()): Promise<FirstAdminState> {
  const users = strapi.service('admin::user') as any;
  if (await users.exists()) return 'exists';

  const bootstrap = adminBootstrapFromEnv(env);
  if (bootstrap.kind === 'invalid') {
    strapi.log.error(`[admin] ${bootstrap.reason}. No administrator was created.`);
    return 'missing';
  }
  if (bootstrap.kind === 'none') {
    if (isProduction(env)) {
      strapi.log.warn('[admin] No administrator exists and registration is closed in production. Set ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD on the host and restart.');
    }
    return 'missing';
  }

  const superAdmin = await (strapi.service('admin::role') as any).getSuperAdmin();
  if (!superAdmin) {
    strapi.log.error('[admin] The Super Admin role does not exist yet. No administrator was created.');
    return 'missing';
  }
  await users.create({
    email: bootstrap.email,
    firstname: 'Store',
    lastname: 'Owner',
    password: bootstrap.password,
    registrationToken: null,
    isActive: true,
    roles: [superAdmin.id],
  });
  strapi.log.info(`[admin] Created the first Super Admin (${bootstrap.email}). Remove ADMIN_BOOTSTRAP_* from the host and change the password on first sign-in.`);
  return 'created';
}

const pathOf = (ctx: any): string => String(ctx.path || '').replace(/\/+$/, '');

/** Installed in `register`, before any route can answer. */
export function registerOperations(strapi: Core.Strapi, env: Env = processEnv()): void {
  strapi.server.use(async (ctx: any, next: () => Promise<void>) => {
    const path = pathOf(ctx);

    if (ctx.method === 'POST' && path.endsWith('/admin/register-admin') && !openAdminRegistrationAllowed(env)) {
      ctx.status = 403;
      ctx.body = { data: null, error: { status: 403, name: 'ForbiddenError', message: 'Registration is closed. The first administrator is created by the host.' } };
      return;
    }

    if ((ctx.method === 'GET' || ctx.method === 'HEAD') && path === '/_ready') {
      ctx.set('cache-control', 'no-store');
      try {
        await strapi.db.connection.raw('select 1');
        ctx.status = 200;
        ctx.body = { status: 'ready' };
      } catch {
        ctx.status = 503;
        ctx.body = { status: 'unavailable' };
      }
      return;
    }

    await next();
  });
}
