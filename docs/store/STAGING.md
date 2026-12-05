# Staging: runbook and domain cutover

How to stand up an access-protected staging copy of LAPFIRE Parts, in the
order the steps depend on each other. Every command here was rehearsed in
production mode against PostgreSQL, and the container steps run in CI on every
pull request (`CMS (production image)`).

No account, hostname or credential is written here. `<…>` is a value only the
owner of that account has.

## What needs an account holder

The repository cannot create these, and nobody should create them by guessing:

| # | Action | Who | Cost |
|---|---|---|---|
| 1 | A PostgreSQL database used by the store alone (a new Supabase project, or any managed PostgreSQL 15+) | Owner | Free tier is enough for staging |
| 2 | A container host with an always-on process and HTTPS (not a serverless function) | Owner | Depends on the host; the image needs about 512 MB of memory |
| 3 | Preview-scope environment variables on the existing Vercel project, and a Protection Bypass for Automation token | Vercel project owner | None |
| 4 | Stripe **test** keys and a test webhook endpoint | The merchant | None |
| 5 | Optional: a media bucket, an email provider with a verified sending domain | Owner | Free tiers exist for both |

Never use the database the studio site shares with another project. See
[SECURITY.md](SECURITY.md).

## 1. Database

In the new database, as its owner, once:

```bash
psql "<owner connection string>" \
  -v cms_password="'<generated password>'" \
  -f cms/deploy/provision-database.sql
```

It creates the role `store_cms` (login only: no superuser, no role or database
creation, no row-level-security bypass, nothing in `public`) and the schema
`store` that role owns. The CMS is given that role's connection string and no
other. Strapi creates its own tables on first boot and the unique indexes that
payments depend on straight after; if it cannot, it refuses to start.

With Supabase use the direct connection or the session pooler (port 5432), not
the transaction pooler.

## 2. CMS

```bash
docker build -t store-cms cms
```

Run the image on the host with the variables in
[ENVIRONMENTS.md](ENVIRONMENTS.md) (staging column) and:

| Setting | Value |
|---|---|
| Health check | `GET /_ready` — 200 only while the database answers |
| Port | `1337` (`PORT` to change it) |
| Instances | exactly one (scheduled jobs and rate limits are per process) |
| Restart policy | always |
| `ADMIN_BOOTSTRAP_EMAIL`, `ADMIN_BOOTSTRAP_PASSWORD` | first boot only — see below |

**The first administrator.** In production mode nobody can register through
the admin page: `POST /admin/register-admin` answers 403. The process creates
the first Super Admin at boot from `ADMIN_BOOTSTRAP_EMAIL` and
`ADMIN_BOOTSTRAP_PASSWORD` (12+ characters, mixed case, a digit), and only
while no administrator exists. After the first sign-in: change the password in
the admin and delete both variables from the host.

**First boot.** Read the `[store]`, `[admin]`, `[roles]` and `[integrity]`
lines in the log. Then, in the admin: Store settings (leave *Checkout enabled*
off), one shipping zone with a test rate, and a few products whose titles begin
with `STAGING`.

**Rollback.** Redeploy the previous image. Strapi never drops data on a
rollback, but take a backup before every deploy:

```bash
node scripts/db-backup.js backup                       # schema `store` only
node scripts/db-backup.js verify  <file>
node scripts/db-backup.js restore <file> --confirm <database name>   # stop the CMS first
```

`restore` replaces the schema and refuses to run unless `--confirm` names the
database in `DATABASE_URL`.

## 3. Website

The pull request already has a fixed address on Vercel — the branch domain,
which does not change between deployments — and Vercel keeps it behind its own
sign-in and marks it `noindex`. Use that as the staging origin; do not use the
per-deployment address.

In the Vercel project, **Preview** scope only (optionally limited to the
branch `feat/kanjo-parts-store`); do not touch Production:

`STORE_CMS_URL`, `STORE_CMS_TOKEN`, `STORE_REVALIDATE_SECRET`,
`STORE_MEDIA_URL`, `NEXT_PUBLIC_SITE_URL` (= the branch domain).

On the CMS: `STOREFRONT_ORIGIN` (= the same origin, exactly),
`STOREFRONT_REVALIDATE_URL`, `STOREFRONT_REVALIDATE_SECRET`, and
`STOREFRONT_PROTECTION_BYPASS` (= Vercel's Protection Bypass for Automation
token — without it Vercel answers the CMS's cache-refresh call with a login
redirect, and price or stock changes take five minutes to appear).

Redeploy the branch so the build sees the variables.

## 4. Payments on staging

`STRIPE_SECRET_KEY` (`sk_test_…`), `STRIPE_WEBHOOK_SECRET` (the test
endpoint's), `STORE_ALLOW_TEST_PAYMENTS=true`. Register
`<PUBLIC_URL>/api/storefront/payments/webhook/stripe` as the test endpoint.
Orders made this way are flagged as test orders and excluded from reports.
Until the keys exist, checkout stays closed; the mock provider cannot be
enabled in production mode.

## 5. Acceptance on the deployed pair

Browse, search and filter by chassis; product page; cart and quantity;
destination and shipping rate; checkout with a Stripe test card; the order
appears paid and stock falls; order status page; refund from the admin;
review from the order page shows *Verified Purchase* after shipping; moderate
it; set tracking; sign in as a Fulfillment Partner and confirm what is
hidden; restart the CMS and confirm nothing is lost.

## Domain cutover: what depends on a hostname

Nothing in the commerce code contains a hostname. When the LAPFIRE domain is
known, each of these is a setting, and they change together:

| Dependency | Where it is set | Note |
|---|---|---|
| Website origin | Vercel domain; `NEXT_PUBLIC_SITE_URL` | Canonicals, sitemap and `robots.txt` follow it |
| Checkout return URLs | CMS `STOREFRONT_ORIGIN` | Must equal the website origin exactly or checkout closes |
| Cache refresh | CMS `STOREFRONT_REVALIDATE_URL` | |
| CMS and admin | Host custom domain; `PUBLIC_URL` | |
| Media | Bucket custom domain; `R2_PUBLIC_BASE_URL`, `STORE_MEDIA_URL` | Existing image URLs are stored as paths, not hosts |
| Stripe webhook | Stripe dashboard endpoint | Add the new endpoint before removing the old; each has its own secret |
| TikTok Shop | Partner Center redirect and webhook URLs; `TIKTOK_CALLBACK_BASE_URL` | |
| Email sender | Provider domain verification (SPF, DKIM, DMARC); `EMAIL_FROM` | DNS records on the new domain |
| Links in sent emails | Built from `STOREFRONT_ORIGIN` | Old order links need the redirect below |
| Site admin sign-in | Supabase Auth site URL and redirect allow-list | The studio site's project: change only with its owner |
| Redirects | Old host → new host, path-preserving, permanent | Keeps `/orders/…` email links and indexed product URLs working |
| Search engines | Change of address in Search Console; resubmit sitemap | After the redirects are live |

Order references, storage keys and internal identifiers do not depend on the
domain ([BRAND.md](BRAND.md)).
