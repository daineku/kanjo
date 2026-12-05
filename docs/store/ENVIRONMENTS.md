# Environment templates: staging and production

Names and shapes only — no real value belongs in the repository. `<…>` marks a
value the repository does not know. The full annotated list is
`cms/.env.example` and `.env.example`.

**Two deployments, never one.** Staging and production are separate CMS
processes with separate databases, separate secrets and separate webhook
endpoints. Test keys and live keys must never share a database.

## CMS

| Variable | Staging | Production |
|---|---|---|
| `NODE_ENV` | `production` | `production` |
| `PUBLIC_URL` | `https://<staging-cms-domain>` | `https://<cms-domain>` |
| `IS_PROXIED` | `true` | `true` |
| `APP_KEYS`, `API_TOKEN_SALT`, `ADMIN_JWT_SECRET`, `TRANSFER_TOKEN_SALT`, `JWT_SECRET`, `ENCRYPTION_KEY` | generated, **different from production** | generated |
| `DATABASE_CLIENT` | `postgres` | `postgres` |
| `DATABASE_URL` | staging database, as the `store_cms` role | production database, as the `store_cms` role |
| `DATABASE_SCHEMA` | `store` | `store` |
| `DATABASE_SSL` | `true` | `true` |
| `DATABASE_POOL_MIN` | `0` | `0` |
| `STOREFRONT_API_TOKEN` | generated (≥ 32 chars) | generated, different |
| `STOREFRONT_ORIGIN` | the preview site's origin | `https://<store-domain>` |
| `STOREFRONT_REVALIDATE_URL` | `<preview origin>/api/store/revalidate` | `https://<store-domain>/api/store/revalidate` |
| `STOREFRONT_REVALIDATE_SECRET` | generated | generated, different |
| `STOREFRONT_PROTECTION_BYPASS` | Vercel's Protection Bypass for Automation token | unset |
| `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD` | first boot only, then removed | first boot only, then removed |
| `STORE_NAME` | `LAPFIRE Parts (staging)` | unset (defaults to `LAPFIRE Parts`) |
| `ORDER_REFERENCE_PREFIX` | `ST` | unset (defaults to `LF`) |
| `STRIPE_SECRET_KEY` | `sk_test_…` | `sk_live_…` or `rk_live_…` — **entered by the merchant** |
| `STRIPE_WEBHOOK_SECRET` | the **test** endpoint's secret | the **live** endpoint's secret |
| `STORE_ALLOW_TEST_PAYMENTS` | `true` | **unset** |
| `STORE_ALLOW_SAMPLE_CATALOG` | unset (ignored in production mode anyway) | unset |
| `PAYMENT_PROVIDER` | unset | unset |
| `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` | provider test/sandbox or a staging sender | production sender on a verified domain |
| `EMAIL_ADMIN_TO` | the developer | the owner and the partner |
| `R2_*` | staging bucket | production bucket |
| `TIKTOK_*` | unset until an app exists | from Partner Center |

Using a distinct staging name and order prefix means a staging email or order
number can never be mistaken for a real one.

## Website (Vercel)

| Variable | Preview (staging) | Production |
|---|---|---|
| `STORE_CMS_URL` | `https://<staging-cms-domain>` — **never the production CMS** | `https://<cms-domain>` |
| `STORE_CMS_TOKEN` | = staging `STOREFRONT_API_TOKEN` | = production `STOREFRONT_API_TOKEN` |
| `STORE_REVALIDATE_SECRET` | = staging secret | = production secret |
| `STORE_MEDIA_URL` | staging media origin | `https://<media-domain>` |
| `NEXT_PUBLIC_SITE_URL` | unset on previews, or the fixed staging domain | the site's canonical origin; must equal the CMS's `STOREFRONT_ORIGIN` |

A Vercel preview's address changes per deployment, and `STOREFRONT_ORIGIN` must
match it exactly. For checkout testing give staging a **fixed** domain (a
Vercel branch domain is enough) and set both sides to it.

## First boot checklist

1. The boot log prints one `[store]` line: storefront API, origin, payments,
   checkout, email. Read it — it states what this process will and will not do.
2. Sign in as the administrator created from `ADMIN_BOOTSTRAP_*`, change the
   password and remove both variables from the host. Registration through the
   admin page is closed in production.
3. `[roles]` and `[integrity]` messages: none is the expected state. Either one
   at error level means the CMS found something unsafe; see
   [SECURITY.md](SECURITY.md).

## CI

`.github/workflows/ci.yml` runs on every pull request and push to `main`:

| Job | What it runs |
|---|---|
| Website | `npm run check` (typecheck, lint, unit tests, build), then a build with the store on and the backend unreachable |
| CMS (SQLite) | `npm run check` in `cms/` (typecheck, all suites, admin build) |
| CMS (PostgreSQL) | `npm run test:postgres` against a `postgres:17` service container |
| CMS (production image) | Builds `cms/Dockerfile`, provisions the least-privilege role, boots in production mode, checks that first-admin registration is closed, restarts and checks nothing is lost |

No job deploys and no job needs a secret.
