# LAPFIRE migration runbook

The executable manual for taking LAPFIRE Parts from a tested codebase to a
staging deployment, then to production infrastructure, a new domain and a
commercial launch — and for backing out of each.

**Nothing in this document has been executed against a cloud account.** Every
command was run against disposable local PostgreSQL and Docker (see
[BACKEND_RELEASE_GATE.md](BACKEND_RELEASE_GATE.md) for what that proved and what
it did not). Where a step depends on a cloud console behaving as its
documentation says, the step says so.

## How to read a step

Every step has the same seven parts:

- **Action** — exactly what to do.
- **Where** — the console, shell or file.
- **Permission** — who must do it.
- **Expected** — what you see when it worked.
- **Verify** — an independent check.
- **If it fails** — what the failure means and what to do.
- **Rollback** — how to undo this step alone.

Placeholders are written `<LIKE_THIS>` and are listed below. Never paste a real
value into a file in the repository, an issue, a chat or a commit message.

## Two migrations that must not be confused

| | Database migration | Domain migration |
|---|---|---|
| What moves | Nothing. The store's database is **new and empty**; the store has never taken an order | The public hostname of the existing website |
| What it touches | A new, dedicated Supabase project | DNS, Vercel domains, canonical URLs, redirects, third-party callback URLs |
| The existing shared Supabase project | **Not touched. No store table is ever created in it** | Only its Auth redirect allow-list gains the new hostname (D7) |
| Sections | B, C | D |

The existing shared Supabase project holds the website's and the studio's
content. It keeps doing exactly that. **Do not run any file from `cms/deploy/`
against it, and do not point `DATABASE_URL` at it.**

## Placeholders

| Placeholder | Meaning |
|---|---|
| `<STG_REF>`, `<PROD_REF>` | Project reference of the staging / production commerce Supabase project |
| `<STG_DB_ADMIN_URL>`, `<PROD_DB_ADMIN_URL>` | Connection string of that project's `postgres` administrator |
| `<STG_DB_HOST>`, `<PROD_DB_HOST>` | Hostname the CMS connects to (direct or session pooler; see B3) |
| `<STG_CMS_DB_PASSWORD>`, `<PROD_CMS_DB_PASSWORD>` | Generated password of the `store_cms` role, 24+ characters |
| `<STG_CMS_ORIGIN>`, `<PROD_CMS_ORIGIN>` | `https://…` origin of the CMS, no trailing slash |
| `<STG_SITE_ORIGIN>` | The fixed Vercel branch address of the staging site |
| `<NEW_ORIGIN>` | `https://<the LAPFIRE domain>` — **not known to this repository; never guess it** |
| `<OLD_ORIGIN>` | The current production origin of the website |
| `<CA_FILE>` | Path of the database CA certificate downloaded from the Supabase dashboard |

---

# A. Prerequisites

### A1. Accounts and access

- **Action** Confirm each row, with the named person able to sign in.

| Service | Needed for | Who must hold it | Free tier enough? |
|---|---|---|---|
| GitHub (`daineku/kanjo`) | Code, CI | Developer: write. Owner: admin (to merge) | Yes |
| Vercel (existing project) | Website, staging site | Project owner: environment variables, domains, deployment protection | Yes for staging |
| Supabase organization | Two **new** projects (staging, production) | Owner of the organization | Staging: yes. Production: no — see A4 |
| Container host | The CMS (an always-on process) | Owner | Depends on the host; see A4 |
| Cloudflare | R2 buckets, later DNS | Account owner; R2 must be enabled | Yes for staging volumes |
| Stripe | Payments | **The Thai operating partner's own account.** Not the website owner's | Test mode is free |
| Email provider (Resend or Postmark) | Transactional email | Owner | Yes for staging volumes |
| Domain registrar / DNS | The LAPFIRE domain | Whoever owns the domain | — |

- **Where** Each service's console.
- **Permission** As in the table.
- **Expected** Every row is confirmed by a named person.
- **Verify** Each person opens the relevant settings page listed in later steps.
- **If it fails** The corresponding section is blocked. Do not work around a
  missing permission with someone else's credentials.
- **Rollback** None.

### A2. Local tools

- **Action** Install on the operator's machine: Git, Node.js 24, Docker, and
  PostgreSQL client tools (`psql`, `pg_dump`, `pg_restore`) **of the same major
  version as the Supabase project or newer**.
- **Where** Operator's shell.
- **Expected**
  ```bash
  node --version      # v24.x
  docker --version
  psql --version      # 15 or newer (the provisioning script needs \getenv)
  pg_dump --version   # >= the server's major version
  ```
- **Verify** `git clone` the repository, `git checkout feat/kanjo-parts-store`,
  then `bash cms/deploy/rehearse-container.sh`. It ends with `REHEARSAL PASSED`.
  This is the whole of sections B2–B6 run against local containers.
- **If it fails** Fix the local tools before touching any cloud account. The
  script prints the failing check and the container's last log lines.
- **Rollback** The script removes everything it creates.

### A3. Existing production baseline

- **Action** Record the state to return to.
  1. `git rev-parse origin/main` — the commit production runs.
  2. In Vercel → Deployments: the current Production deployment's URL.
  3. In Vercel → Settings → Environment Variables: export the **names** (not
     values) of the Production variables. No `STORE_*` variable should exist.
  4. `curl -s -o /dev/null -w '%{http_code}\n' <OLD_ORIGIN>/` → `200`.
     `curl -s -o /dev/null -w '%{http_code}\n' <OLD_ORIGIN>/parts` → `404`
     (the store is off in production).
- **Where** Operator's shell; Vercel dashboard.
- **Permission** Vercel project member.
- **Expected** As stated.
- **Verify** Keep the four results in the operator's private notes (not in the
  repository).
- **If it fails** If `/parts` is not 404, the store is already enabled in
  production: stop and find out why before going further.
- **Rollback** None.

### A4. Cost decisions to make before starting

Decide these explicitly. Prices change; read the provider's current page.

| Decision | Facts (provider documentation, checked 2026-12-06) |
|---|---|
| Staging database plan | Supabase Free: one project of up to 500 MB, **no automated backups**, and projects with low activity over 7 days may be paused. Enough for staging |
| Production database plan | Automated daily backups exist only on paid plans (Pro: 7 days retained). Point-in-time recovery is a paid add-on. **Do not take real orders on a plan without backups** |
| CMS host size | Strapi documents a **minimum of 1 CPU core and 2 GB RAM, and recommends 2+ cores and 4 GB+**. See [the measured figures](BACKEND_RELEASE_GATE.md#container-and-resources). Start staging at the minimum; start production at the recommendation |
| Media | Two R2 buckets (staging, production). R2 has no object versioning; decide whether to add a bucket lock or an off-site copy (C5) |

---

# B. Staging deployment

Staging uses **test** payment keys, **staging** products and its own database,
bucket, secrets and CMS. It shares nothing with production except the code.

### B1. Create the staging commerce database project

- **Action** Supabase dashboard → New project. Name it so it cannot be mistaken
  (`lapfire-commerce-staging`). Choose the region closest to the CMS host.
  Generate the database password in a password manager. **Do not reuse the
  existing shared project.**
- **Where** Supabase dashboard.
- **Permission** Supabase organization owner. Creating a project on the Free
  plan costs nothing; if the organization has no free project slot left this
  step needs a paid project and therefore a cost decision — stop and decide.
- **Expected** A project with a reference `<STG_REF>` and an empty `public`
  schema.
- **Verify** Dashboard → Database → Tables shows no store tables. Settings →
  General shows the PostgreSQL version; write it down (the backup tools must be
  that major version or newer).
- **If it fails** Nothing else has changed; retry.
- **Rollback** Delete the project (it is empty).

### B2. Harden the project before anything connects

- **Action**
  1. Settings → API (Data API) → **Exposed schemas**: confirm it lists only
     `public` (and `graphql_public` if shown). **Never add `store`.**
  2. Settings → Database → SSL Configuration: turn on **Enforce SSL on incoming
     connections**, and download the server root certificate to `<CA_FILE>`.
  3. Settings → Database → Network restrictions: if the CMS host has fixed
     egress addresses, restrict to them. Otherwise leave open and rely on TLS
     and the role's password.
- **Where** Supabase dashboard.
- **Permission** Project owner.
- **Expected** SSL enforcement on; a `.crt` file on the operator's machine.
- **Verify**
  ```bash
  psql "host=<STG_DB_HOST> port=5432 dbname=postgres user=postgres sslmode=verify-full sslrootcert=<CA_FILE>" -c "select ssl from pg_stat_ssl where pid = pg_backend_pid()"
  # t
  psql "host=<STG_DB_HOST> port=5432 dbname=postgres user=postgres sslmode=disable" -c "select 1"
  # must FAIL
  ```
- **If it fails** `certificate verify failed` means the wrong CA file or the
  wrong hostname. **Do not fix it with `sslmode=require`, `sslmode=no-verify` or
  `DATABASE_SSL_REJECT_UNAUTHORIZED=false`** — those accept any server.
- **Rollback** Turn enforcement off (not recommended).

### B3. Choose the connection: direct or session pooler

- **Action** Decide which hostname the CMS will use.

| Option | Host | Port | Username | When |
|---|---|---|---|---|
| Direct | `db.<STG_REF>.supabase.co` | 5432 | `store_cms` | The CMS host has IPv6, or the project has the IPv4 add-on |
| Session pooler | `aws-0-<region>.pooler.supabase.com` | **5432** | `store_cms.<STG_REF>` | The CMS host is IPv4-only |
| Transaction pooler | port **6543** | — | — | **Never.** It does not keep a session, so prepared statements and the role's `search_path` are lost |

- **Where** Supabase dashboard → Connect.
- **Permission** Project member.
- **Expected** One of the first two rows.
- **Verify** After B4, B5's connection test proves it.
- **If it fails** If neither is reachable from the CMS host, the host has no
  route to Supabase: choose another host or add the IPv4 add-on (a cost).
- **Rollback** Change `DATABASE_URL` and restart the CMS.

> **Not verified against Supabase.** Supabase documents that a custom role
> connects through the pooler as `<role>.<project-ref>` and that session mode
> "behaves nearly identically to a standard direct connection", but does not
> state that a role's `ALTER ROLE … SET search_path` survives it. The CMS does
> not rely on it alone (Strapi is told the schema through `DATABASE_SCHEMA`),
> and B5 checks the result. If B5 shows tables in `public`, stop.

### B4. Provision the CMS role and schema

Two supported ways. Use one. **Both are run in the NEW staging project only.**

**Path 1 — psql (preferred: the password never appears on screen or in history)**

- **Action**
  ```bash
  # The password comes from a password manager into the environment of this
  # one command; it is not typed on the command line.
  read -rs STORE_CMS_PASSWORD && export STORE_CMS_PASSWORD
  psql "host=<STG_DB_HOST> port=5432 dbname=postgres user=postgres sslmode=verify-full sslrootcert=<CA_FILE>" \
    -f cms/deploy/provision-database.psql.sql
  unset STORE_CMS_PASSWORD
  ```
  `provision-database.psql.sql` is a **psql script** (it uses `\getenv`); it
  cannot be pasted into the SQL Editor.
- **Where** Operator's shell.
- **Permission** The project's `postgres` administrator password.
- **Expected** `NOTICE: provision: role store_cms and schema store are ready …`
  then `provision: committed.`

**Path 2 — Supabase SQL Editor**

- **Action**
  1. Open `cms/deploy/provision-database.supabase.sql`. This file is **plain
     SQL** with no psql commands.
  2. Copy all of it into Dashboard → SQL Editor → New query.
  3. Replace the one occurrence of `REPLACE_WITH_GENERATED_PASSWORD` with the
     generated password, keeping the quotes.
  4. Run.
  5. **Delete the query without saving it as a snippet.** The SQL Editor has no
     secret input, so the password is in the text that was run. This is the
     owner-only manual step that makes this path weaker than path 1.
- **Where** Supabase dashboard, staging project.
- **Permission** Project owner (the editor runs as `postgres`).
- **Expected** `Success. No rows returned` and the same NOTICE in the result
  panel. With the placeholder left in place the script stops with
  `still the placeholder. Nothing was changed.`

**Both paths**

- **Verify** (as the administrator)
  ```sql
  select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolconnlimit
  from pg_roles where rolname = 'store_cms';            -- f f f f f 20
  select pg_get_userbyid(nspowner), nspacl from pg_namespace where nspname = 'store';
                                                        -- store_cms  {store_cms=UC/store_cms}
  select has_schema_privilege('anon', 'store', 'USAGE'),
         has_schema_privilege('authenticated', 'store', 'USAGE');   -- f f
  select has_schema_privilege('store_cms', 'public', 'CREATE');     -- f
  ```
- **If it fails** The script runs in one transaction: a failure changes
  nothing, and its message says what to do. The two most likely:
  - `store_cms can create objects in schema public` — this database grants
    CREATE on `public` to everyone. In a project used by the store alone, run
    `revoke create on schema public from public;` and run the script again.
  - `could not create role store_cms or set its password` — the role exists and
    was created by a different administrator. Drop it or run as that role.
- **Rollback**
  ```sql
  drop schema store cascade;   -- only while it holds nothing you need
  drop role store_cms;
  ```

**What differs from ordinary PostgreSQL.** Supabase's `postgres` role is an
administrator but **not a superuser**. It cannot set the `SUPERUSER`,
`REPLICATION` or `BYPASSRLS` attributes of a role, even to switch them off, and
it must be a member of a role to create a schema owned by it. The scripts
therefore create `store_cms` with no attributes, **verify** rather than set
them, and grant themselves membership only for the length of the transaction.
This was tested locally as a non-superuser role with `CREATEROLE`, which
reproduces those restrictions; it was not run on Supabase itself. Supabase also
does not show or reset a custom role's password in the dashboard, and its daily
backups do not store custom-role passwords: after a platform restore or a major
upgrade, run the provisioning script again to set it.

### B5. Prove the role, before deploying anything

- **Action**
  ```bash
  psql "host=<STG_DB_HOST> port=5432 dbname=postgres user=<store_cms or store_cms.<STG_REF>> sslmode=verify-full sslrootcert=<CA_FILE>" \
    -c "show search_path" -c "create table probe (id int)" \
    -c "select schemaname from pg_tables where tablename = 'probe'" -c "drop table probe" \
    -c "create table public.nope (id int)"
  ```
- **Where** Operator's shell.
- **Permission** The `store_cms` password.
- **Expected** `store`, `CREATE TABLE`, `store`, `DROP TABLE`, then
  `ERROR: permission denied for schema public`.
- **Verify** That output.
- **If it fails** `probe` landing in `public` means the session did not keep
  the role's `search_path` (see the note in B3): use the direct connection.
- **Rollback** None needed.

### B6. Staging media bucket

- **Action** Cloudflare → R2 → Create bucket `lapfire-media-staging`. Then:
  1. Bucket → Settings → Public access → connect a **custom domain** (for
     staging the `r2.dev` development URL is acceptable; it is rate-limited and
     must not be used in production).
  2. R2 → Manage API tokens → Create token: permission **Object Read & Write**,
     scoped to **this bucket only**. Record the access key id and secret.
  3. Bucket → Settings → CORS: none needed (the browser never uploads).
- **Where** Cloudflare dashboard.
- **Permission** Cloudflare account owner with R2 enabled.
- **Expected** A bucket, a public base URL, one bucket-scoped token.
- **Verify** After B8: upload an image in the CMS admin and open its URL.
- **If it fails** Staging may instead mount a persistent volume at
  `/app/public/uploads` on the CMS host. That is acceptable for staging only.
- **Rollback** Delete the token, then the bucket.

All five `R2_*` variables are set, or none: the CMS refuses to start on a
partly configured bucket rather than silently writing to local disk.

### B7. Build and publish the CMS image

- **Action**
  ```bash
  git checkout feat/kanjo-parts-store && git pull
  docker build -t <REGISTRY>/lapfire-cms:<GIT_SHA> cms
  docker push <REGISTRY>/lapfire-cms:<GIT_SHA>
  ```
  Tag with the commit, never `latest`: the tag is what a rollback names.
- **Where** Operator's shell or the host's own build from the repository
  (`cms/` as the build context, `cms/Dockerfile`).
- **Permission** Push access to the registry.
- **Expected** An image of about 1.4 GB on disk (roughly 250 MB compressed in a registry).
- **Verify** `docker run --rm <image> node --version` prints `v24.…`.
- **If it fails** `npm ci` errors mean a Node version other than 24 was used to
  build; use the Dockerfile unchanged.
- **Rollback** Delete the tag.

### B8. Deploy the CMS

- **Action** Create one service on the container host with:

| Setting | Value |
|---|---|
| Image | the tag from B7 |
| Instances | **exactly 1** (scheduled jobs and rate limits live in the process) |
| Memory / CPU | at least 2 GB / 1 core |
| Port | 1337 |
| Health check | HTTP `GET /_ready`, expect 200; grace period 90 s |
| Restart policy | always |
| Stop signal / timeout | SIGTERM, 30 s |
| HTTPS | terminated by the host; note the origin as `<STG_CMS_ORIGIN>` |
| Persistent disk | none needed when R2 is configured |

  and these variables (generate each secret separately: `openssl rand -base64 32`):

```dotenv
NODE_ENV=production
PUBLIC_URL=<STG_CMS_ORIGIN>
IS_PROXIED=true
PROXY_TRUSTED_HOPS=1
APP_KEYS=<generated>,<generated>
API_TOKEN_SALT=<generated>
ADMIN_JWT_SECRET=<generated>
TRANSFER_TOKEN_SALT=<generated>
JWT_SECRET=<generated>
ENCRYPTION_KEY=<generated>
DATABASE_CLIENT=postgres
DATABASE_URL=postgres://<store_cms or store_cms.<STG_REF>>:<STG_CMS_DB_PASSWORD>@<STG_DB_HOST>:5432/postgres
DATABASE_SCHEMA=store
DATABASE_SSL=true
DATABASE_SSL_CA=<base64 of <CA_FILE>>
DATABASE_POOL_MIN=0
DATABASE_POOL_MAX=10
STOREFRONT_API_TOKEN=<generated, 32+ characters>
STOREFRONT_ORIGIN=<STG_SITE_ORIGIN>
STOREFRONT_REVALIDATE_URL=<STG_SITE_ORIGIN>/api/store/revalidate
STOREFRONT_REVALIDATE_SECRET=<generated>
STORE_NAME=LAPFIRE Parts (staging)
ORDER_REFERENCE_PREFIX=ST
R2_BUCKET_NAME=lapfire-media-staging
R2_ACCOUNT_ID=<cloudflare account id>
R2_ACCESS_KEY_ID=<from B6>
R2_SECRET_ACCESS_KEY=<from B6>
R2_PUBLIC_BASE_URL=<bucket public origin>
ADMIN_BOOTSTRAP_EMAIL=<owner's address>
ADMIN_BOOTSTRAP_PASSWORD=<generated, 12+ chars, mixed case and a digit>
```

  Do **not** put `sslmode=` in `DATABASE_URL`: it overrides the verified TLS
  settings. `base64 -w0 <CA_FILE>` produces the single-line CA value.
- **Where** The container host's console.
- **Permission** Host account owner.
- **Expected** In the log, in this order: a `[seed] created: …` line (first
  boot only), `[admin] Created the first Super Admin (o***@…)`, and one
  `[store]` line:
  `storefront API: token set | storefront origin: <STG_SITE_ORIGIN> | payments: off (…) | checkout: closed (…) | email: off (…) | media: bucket lapfire-media-staging`.
  No line at `error` level.
- **Verify**
  ```bash
  curl -s <STG_CMS_ORIGIN>/_ready                               # {"status":"ready"}
  curl -s -o /dev/null -w '%{http_code}\n' <STG_CMS_ORIGIN>/api/storefront/catalog          # 403
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' \
    -d '{}' <STG_CMS_ORIGIN>/admin/Register-Admin                # 403
  ```
  and, as the database administrator:
  ```sql
  select count(*) from pg_tables where schemaname = 'public';                    -- unchanged from B1
  select count(*) from pg_indexes where schemaname = 'store' and indexname like 'store_uq_%';   -- 7
  ```
- **If it fails**

| Log line | Meaning | Action |
|---|---|---|
| `self-signed certificate in certificate chain` | No CA, or the wrong one | Fix `DATABASE_SSL_CA`. Do not disable verification |
| `permission denied for schema public` | `DATABASE_SCHEMA` is not `store` | Set it |
| `[integrity] … Refusing to start` | A financial unique index could not be created or is wrong | Follow the message; never start with it bypassed |
| `[media] … partly configured` | Some `R2_*` variables are missing | Set all five or none |
| `[roles] … Revoking` | The partner role held more than its definition | It has been revoked; see SECURITY.md |
| The container restarts repeatedly | Out of memory or failing health check | Check the host's memory graph; do not lower the limit below 2 GB |

- **Rollback** Stop the service. The database holds only seed data: `drop
  schema store cascade` and re-run B4 to start clean.

### B9. First sign-in and removal of the bootstrap credentials

- **Action**
  1. Open `<STG_CMS_ORIGIN>/admin`, sign in with the bootstrap address and
     password.
  2. Profile → change the password to one from a password manager.
  3. **Delete `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_PASSWORD` from the
     host** and redeploy.
  4. Settings → Administration panel → Users → invite the partner with the role
     **Fulfillment Partner** (never Super Admin).
- **Where** CMS admin; host console.
- **Permission** Owner.
- **Expected** After the redeploy the log has no `[admin]` line at all.
- **Verify** If the variables are still set the log says
  `ADMIN_BOOTSTRAP_EMAIL / ADMIN_BOOTSTRAP_PASSWORD are still set although an administrator exists`.
  Audit log (Content Manager → Audit log) shows `admin.user.created`.
- **If it fails** If the bootstrap password is lost before first sign-in: as the
  database administrator `delete from store.admin_users;` is **not** the fix on
  a database with data. Use Strapi's `admin:reset-user-password` command in the
  container instead.
- **Rollback** None.

### B10. Connect the Vercel staging site

- **Action** In the **existing** Vercel project:
  1. Settings → Deployment Protection: confirm Vercel Authentication is on for
     Preview deployments. Under **Protection Bypass for Automation**, generate a
     secret.
  2. Settings → Environment Variables → add for **Preview** only, limited to the
     branch `feat/kanjo-parts-store`. **Do not select Production.**

     | Variable | Value |
     |---|---|
     | `STORE_CMS_URL` | `<STG_CMS_ORIGIN>` |
     | `STORE_CMS_TOKEN` | the CMS's `STOREFRONT_API_TOKEN` |
     | `STORE_REVALIDATE_SECRET` | the CMS's `STOREFRONT_REVALIDATE_SECRET` |
     | `STORE_MEDIA_URL` | the bucket's public origin |
     | `NEXT_PUBLIC_SITE_URL` | `<STG_SITE_ORIGIN>` |

  3. On the CMS host add `STOREFRONT_PROTECTION_BYPASS=<the secret from 1>` and
     redeploy the CMS.
  4. Redeploy the branch (Deployments → the latest Preview → Redeploy) so the
     build sees the variables.
- **Where** Vercel dashboard; CMS host console.
- **Permission** Vercel project owner.
- **Expected** `<STG_SITE_ORIGIN>` is the branch address
  (`<project>-git-feat-kanjo-parts-store-<team>.vercel.app`): it does not change
  between deployments. It asks for a Vercel sign-in.
- **Verify** Signed in: `<STG_SITE_ORIGIN>/parts` shows the store with no
  products; `<STG_SITE_ORIGIN>/` and the game pages look as on production.
  `curl -sI <STG_SITE_ORIGIN>/ | grep -i x-robots-tag` → `noindex`.
  Then `curl -s -o /dev/null -w '%{http_code}\n' <OLD_ORIGIN>/parts` → still
  `404`: production was not changed.
- **If it fails** `/parts` is 404 on staging: the variables were not present at
  build time; redeploy. "Temporarily unavailable": the site cannot reach the
  CMS or the token differs.
- **Rollback** Delete the five Preview variables and redeploy the branch.

### B11. Staging products, shipping and the fulfillment flow

- **Action** In the CMS admin:
  1. Store settings: leave **Checkout enabled** off for now.
  2. Shipping zones → enable one zone; Shipping rates → create one rate with
     **Verified** on and a source written `STAGING — not a real tariff`.
  3. Products → create three products whose names start with `STAGING`, each
     with an image (image rights `cleared`), weight, HS code, price; set review
     status `approved`; publish. Stock → set quantities.
- **Where** CMS admin.
- **Permission** Super Admin.
- **Expected** Within about two seconds of publishing, the product is on
  `<STG_SITE_ORIGIN>/parts` (the CMS told the site to refresh).
- **Verify** The product image URL starts with the bucket's public origin, and
  still loads after the CMS is redeployed.
- **If it fails** A product that takes five minutes to appear means the cache
  refresh did not get through: the CMS log shows
  `[revalidate] storefront answered 302|401` — check
  `STOREFRONT_PROTECTION_BYPASS` and the revalidate secret.
- **Rollback** Unpublish or delete the products.

### B12. Stripe test mode

- **Action** In the **partner's** Stripe account, **Test mode** switched on:
  1. Developers → API keys → create a **restricted** key with write access to
     Checkout Sessions and Refunds and read access to PaymentIntents, Charges
     and Balance transactions (or use the test secret key).
  2. Developers → Webhooks → Add endpoint
     `<STG_CMS_ORIGIN>/api/storefront/payments/webhook/stripe`, events:
     `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
     `checkout.session.async_payment_failed`, `checkout.session.expired`,
     `refund.created`, `refund.updated`, `refund.failed`, `charge.updated`,
     `charge.dispute.created`. Copy its signing secret.
  3. On the CMS host set `STRIPE_SECRET_KEY=<sk_test_… or rk_test_…>`,
     `STRIPE_WEBHOOK_SECRET=<whsec_…>`, `STORE_ALLOW_TEST_PAYMENTS=true`;
     redeploy.
  4. CMS admin → Store settings → **Checkout enabled** on.
- **Where** Stripe dashboard (partner); CMS host; CMS admin.
- **Permission** The partner, in their own account. The developer never holds
  the partner's live keys.
- **Expected** The `[store]` log line reads `payments: stripe, TEST mode |
  checkout: open when the owner enables it`, with one warning that this
  production process uses TEST keys.
- **Verify** Place an order with card `4242 4242 4242 4242`. In the admin the
  order is `paid`, flagged **Is test**, stock fell by the quantity, and
  Payment events shows `checkout.session.completed` as `processed`. In Stripe →
  Webhooks the delivery shows `200`.
- **If it fails**

| Symptom | Meaning |
|---|---|
| Webhook `400` | Wrong signing secret (each endpoint has its own) |
| Webhook `409` | The same event is still being handled; Stripe retries by itself |
| Webhook `500` | A real failure; nothing was committed; read the CMS log, then "Resend" in Stripe |
| Order stays `pending_payment` | The webhook never arrived: check the endpoint URL |

- **Rollback** Store settings → Checkout enabled off. Remove the three
  variables and redeploy: checkout is closed and says so.

> **Never verified.** No request has ever been sent to Stripe by this code
> outside mocked tests. This step is the first real one; treat any deviation as
> a finding, not as a configuration slip.

### B13. Transactional email on staging

- **Action** Only when a sending domain can be verified (it needs DNS records
  on a domain the owner controls):
  1. In the provider, add and verify the sending domain (SPF, DKIM).
  2. On the CMS host set `EMAIL_PROVIDER=resend` (or `postmark`),
     `EMAIL_API_KEY`, `EMAIL_FROM=orders@<verified domain>`,
     `EMAIL_ADMIN_TO=<the developer's own address>`; redeploy.
- **Where** Email provider console; DNS; CMS host.
- **Permission** Owner of the sending domain.
- **Expected** `[store]` line: `email: resend, from orders@…`.
- **Verify** Place a test order **with your own address as the customer**. One
  confirmation arrives; Content Manager → Email log shows it `sent`, once.
  Mark it shipped with a tracking number: one shipping email.
- **If it fails** Email log shows `failed` with the provider's reason and is
  retried by the scheduled job; a failure never changes an order.
- **Rollback** Remove `EMAIL_PROVIDER`: nothing is sent.

Staging can only email addresses typed into a staging checkout. It has no
access to any production customer record, because there is no shared database.

### B14. Staging acceptance

All of these, on the deployed pair, by a person, in a browser on a phone and a
desktop. Record pass/fail per line.

| # | Check | Pass when |
|---|---|---|
| 1 | Store landing, category, search, chassis filter | Products appear; no horizontal scroll; header does not overlap |
| 2 | Product page | Image, price, stock state, structured data present (view source: `"@type":"Product"`) |
| 3 | Cart: add, change quantity, remove | Totals follow |
| 4 | Destination with a verified rate / without one | Rate shown / "we cannot ship there yet", no checkout button |
| 5 | Checkout with a test card | Stripe page, return to the order page, order `paid` |
| 6 | Stock | On-hand fell once; reserved is 0 |
| 7 | Order status page on a second device via the email link | Shows the order without email or street address |
| 8 | Partial refund in the admin | Order `partially_refunded`; one refund in Stripe; one refund email |
| 9 | Ship with tracking | Status `shipped`; shipping email; tracking on the order page |
| 10 | Review from the order page | Listed as pending; after approval shows **Verified Purchase** |
| 11 | Review using only the buyer's email and reference from another browser | Not verified |
| 12 | Sign in as the Fulfillment Partner | Sees orders, stock, products; no refunds, settings, analytics, cost price or customer email |
| 13 | Redeploy the CMS | Everything above is still there; images still load |
| 14 | Backup, then restore into a scratch project (F3) | `RESTORED AND VERIFIED` |
| 15 | Lighthouse (mobile) on the store landing and a product page | Accessibility ≥ 95; no layout shift |
| 16 | `curl -sI <STG_SITE_ORIGIN>/ \| grep -i x-robots-tag` | `noindex` |
| 17 | Homepage and game pages | Identical to production |

**Staging is deployed only when all 17 pass.**

---

# C. Production infrastructure

Do not start C until B14 has passed. Production repeats B with **new** values
for everything. Nothing is copied from staging except the image tag.

### C1. Production commerce database

- **Action** As B1–B5 with a second new project (`lapfire-commerce-prod`), on a
  **paid plan with daily backups**. Different administrator password, different
  `store_cms` password, different CA download.
- **Permission** Supabase organization owner; this **creates a paid resource**
  and needs an explicit decision by the person who pays.
- **Expected / Verify** As B1–B5. Additionally Dashboard → Database → Backups
  lists a scheduled backup within 24 hours.
- **If it fails** As B.
- **Rollback** Delete the project while it is empty.

Supabase's own backups cover the whole project and do not store custom-role
passwords. They are the platform-level safety net. The store's own
`db-backup.js` archives (C4) are the operator-level one: taken before each
deploy, verifiable and restorable into any PostgreSQL.

### C2. Production secrets

- **Action** Generate every secret again. None may equal a staging value:
  the six Strapi secrets, `STOREFRONT_API_TOKEN`,
  `STOREFRONT_REVALIDATE_SECRET`, the database password, the R2 token.
- **Where** A password manager shared by the owner and, for Stripe keys only,
  the partner.
- **Verify** Compare fingerprints (first 4 characters) of staging and
  production values; none match.
- **Rollback** Rotate again.

**Rotation.** Any secret can be replaced by setting the new value and
redeploying, with these consequences:

| Secret | Effect of rotating |
|---|---|
| `ADMIN_JWT_SECRET`, `JWT_SECRET` | Everyone is signed out of the admin |
| `APP_KEYS` | Sessions end. **Order links in emails already sent stop opening** (the link token is derived from it) unless `ORDER_LINK_SECRET` is set separately — set `ORDER_LINK_SECRET` at first production deploy and leave it alone |
| `ENCRYPTION_KEY`, `TIKTOK_TOKEN_ENCRYPTION_KEY` | Stored TikTok tokens can no longer be read: reconnect the shop |
| `STOREFRONT_API_TOKEN` | Change on the CMS and on Vercel together; the store shows "unavailable" in between |
| `STRIPE_WEBHOOK_SECRET` | Roll it in Stripe (it keeps the old one valid for a period), then update the host |
| Database password | Run the provisioning script again with the new password, update `DATABASE_URL`, redeploy |

### C3. Production CMS

- **Action** As B8 with production values, `STORE_NAME` and
  `ORDER_REFERENCE_PREFIX` unset (defaults `LAPFIRE Parts`, `LF`),
  `STORE_ALLOW_TEST_PAYMENTS` **unset**, `STOREFRONT_PROTECTION_BYPASS` unset,
  `ORDER_LINK_SECRET=<generated>`, no Stripe variables yet, at least 2 cores and
  4 GB. Then B9.
- **Expected** `[store]` line: `payments: off | checkout: closed`.
- **Verify** As B8. The storefront is not connected yet, so nothing is public.
- **Rollback** Stop the service.

### C4. Backups

- **Action** On a machine with the client tools and the production `store_cms`
  URL in its environment (never on a command line):
  ```bash
  export DATABASE_URL='postgres://store_cms…@<PROD_DB_HOST>:5432/postgres' DATABASE_SCHEMA=store \
         DATABASE_SSL=true DATABASE_SSL_CA_FILE=<CA_FILE>
  node cms/scripts/db-backup.js backup /secure/backups/store-$(date +%F-%H%M).dump --label production
  node cms/scripts/db-backup.js verify /secure/backups/<file>.dump
  ```
  Schedule it daily, and run it by hand before every CMS deploy. Keep the
  `.dump` and its `.manifest.json` together, encrypted, off the CMS host.
- **Expected** `FILE OK — checksum matches, N tables and M rows read back …`
  followed by `this is a file check, not a restore test`.
- **Verify** Once a month, F3 into a scratch database. **A backup is proven
  only by restoring it.**
- **If it fails** `pg_dump is older than the server`: install matching tools.
- **Rollback** None.

### C5. Production media

- **Action** As B6 with `lapfire-media-prod`, a **custom domain** (not
  `r2.dev`), and its own bucket-scoped token. Decide the copy strategy: R2 has
  no versioning or replication, so either add a bucket lock rule (objects cannot
  be deleted or overwritten for a period) or schedule an `rclone sync` to a
  second bucket or provider.
- **Verify** Upload, redeploy the CMS, the image still loads. Check its
  `cache-control` header: the upload is configured to set
  `public, max-age=31536000, immutable` (not yet verified against R2).
- **Rollback** Point `R2_*` back; existing images keep their old URLs only if
  the old bucket still exists.

What the upload path enforces, whatever the bucket: allowed types are images,
video, audio, PDF, Office documents, plain text and CSV; SVG, HTML and
executables are refused; 25 MB per file; filenames are generated. Deleting a
file in the Media Library deletes the object.

### C6. Monitoring

- **Action** Configure on the host and in an uptime monitor:

| Signal | Source | Alert when |
|---|---|---|
| Readiness | `GET <PROD_CMS_ORIGIN>/_ready` every minute | 2 consecutive failures |
| Restarts | Host | Any unexpected restart |
| Memory | Host | Above 80% of the limit for 10 minutes |
| Errors | Host log search for `error` level | Any `[integrity]`, `[roles]`, `[webhook] … failed` |
| Payment problems | Email to `EMAIL_ADMIN_TO` (sent by the CMS) | Any: amount mismatch, failed refund, dispute, oversell |
| Webhooks | Stripe → Developers → Webhooks | Any delivery failing for more than an hour |
| Failed emails | Content Manager → Email log, status `failed` | More than a few |
| Stuck payment events | Content Manager → Payment events, outcome `processing` older than 5 minutes | Any |
| Database connections | Supabase → Reports | Above 80% of the compute's limit |

- **Verify** Stop the CMS for two minutes; the readiness alert fires.
- **Rollback** None.

Logs are written to standard output as one line per event; the host keeps
them. They contain order references and event ids, never card data, passwords,
tokens or full customer addresses.

### C7. Production admin access

- **Action** Owner: Super Admin, password manager, unique password. Partner:
  Fulfillment Partner role only. No shared accounts. Remove the bootstrap
  variables (B9). Restrict `<PROD_CMS_ORIGIN>/admin` by network (host firewall
  or access proxy) if the host offers it.
- **Verify** Signed in as the partner, opening
  `<PROD_CMS_ORIGIN>/admin/content-manager/collection-types/api::refund.refund`
  shows no permission.
- **Rollback** Deactivate the account in Settings → Users.

---

# D. LAPFIRE domain migration

The domain is not known to this repository. Nothing in the code contains a
hostname, so the migration is settings and DNS. It does **not** move any
database.

Prepare everything (D1–D4) while the old domain keeps working, switch (D5–D6),
then update third parties (D7–D10).

### D1. Prove domain ownership and lower the TTL

- **Action** At the DNS provider for `<the LAPFIRE domain>`: confirm you can
  add records; set the TTL of the records you will change to 300 s, 24 hours
  before the switch.
- **Permission** Domain owner.
- **Verify** `dig +short NS <domain>` matches the provider you edited.
- **Rollback** None.

### D2. Add the domain to the existing Vercel project

- **Action** Vercel → Project → Settings → Domains → add `<domain>` and
  `www.<domain>`. Create the DNS records Vercel displays. **Do not** make it
  the primary domain yet, and do not remove the old one.
- **Permission** Vercel project owner; DNS editor.
- **Expected** Both show "Valid Configuration" and a certificate is issued.
- **Verify** `curl -sI https://<domain>/ | head -1` → `200`. The old origin
  still answers.
- **If it fails** "Invalid Configuration": the DNS record is wrong or has not
  propagated. No visitor is affected, because nothing points here yet.
- **Rollback** Remove the domain from the project.

### D3. CMS and media hostnames

- **Action** Add `cms.<domain>` to the container host's custom domains and
  `media.<domain>` to the R2 bucket's custom domains; create the DNS records
  each asks for.
- **Verify** `curl -s https://cms.<domain>/_ready` → ready.
  An existing image opens at `https://media.<domain>/<its path>`.
- **Rollback** Remove the custom domains.

### D4. Email sender on the new domain

- **Action** In the email provider add `<domain>` as a sending domain; create
  the SPF and DKIM records it shows, and a DMARC record
  (`v=DMARC1; p=none; rua=mailto:<mailbox>` to start).
- **Verify** The provider shows the domain verified. Send a test to a mailbox
  you control and read the headers: `spf=pass`, `dkim=pass`.
- **Rollback** Keep sending from the old domain.

### D5. Switch the website's canonical origin

- **Action**, in this order, in one sitting:
  1. Vercel → Environment Variables → **Production**:
     `NEXT_PUBLIC_SITE_URL=<NEW_ORIGIN>`, `STORE_MEDIA_URL=https://media.<domain>`,
     `STORE_CMS_URL=https://cms.<domain>`.
  2. CMS host: `STOREFRONT_ORIGIN=<NEW_ORIGIN>`,
     `STOREFRONT_REVALIDATE_URL=<NEW_ORIGIN>/api/store/revalidate`,
     `PUBLIC_URL=https://cms.<domain>`, `R2_PUBLIC_BASE_URL=https://media.<domain>`,
     `EMAIL_FROM=orders@<domain>`. Redeploy the CMS.
  3. Vercel → Domains: set `<domain>` as primary. Redeploy production.
- **Permission** Vercel project owner; host owner. **This changes production**
  and needs its own approval.
- **Expected** `<NEW_ORIGIN>` serves the site.
- **Verify**
  ```bash
  curl -s <NEW_ORIGIN>/ | grep -o '<link rel="canonical"[^>]*>'   # href=<NEW_ORIGIN>/
  curl -s <NEW_ORIGIN>/robots.txt                                   # Sitemap: <NEW_ORIGIN>/sitemap.xml
  curl -s <NEW_ORIGIN>/sitemap.xml | grep -c '<loc><NEW_ORIGIN>'    # > 0, and no <OLD_ORIGIN>
  ```
  A product page's `og:url` and JSON-LD `url` use `<NEW_ORIGIN>`.
- **If it fails** Checkout answers "not open yet": `STOREFRONT_ORIGIN` does not
  equal the site's origin **exactly** (scheme, host, no path, no trailing
  slash). This is the designed fail-closed behaviour; fix the value.
- **Rollback** Reverse the three sub-steps in reverse order.

`STOREFRONT_ORIGIN` and `NEXT_PUBLIC_SITE_URL` must change together. While they
differ, checkout is closed. Do the switch at a quiet hour.

### D6. Redirect the old domain

The redirect is done **by the website**, not by Vercel's domain-level
"Redirect to" setting. A domain-level redirect also redirects `/api/…`, and the
services that call those addresses (the payment processor's webhook, the CMS's
revalidation hook) do not follow redirects: orders would stop being confirmed.
The website's rules (`lib/seo/domain.ts`) redirect pages and leave those routes
answering on the old host until D7-D9 have re-pointed their callers.

- **Action**
  1. Vercel → Domains: keep the old domain(s) attached to the project as
     ordinary domains (no "Redirect to").
  2. Vercel → Environment Variables → **Production**:
     `LEGACY_HOSTS=<old-host>,www.<old-host>` and `LEGACY_REDIRECT_ENABLED=true`.
     Optionally `LEGACY_ROOT_TARGET=/the-kanjo` to send the old homepage - which
     was the game's page - to the game's page rather than to the new homepage.
  3. Redeploy production. The rules are compiled at build time.
- **Permission** Vercel project owner. **This changes production** and needs
  its own approval. Do it only after D5 verifies.
- **Expected** Every page on the old host answers **308** to the same path on
  `<NEW_ORIGIN>`, query string included. `/api/…`, `/admin…` and `/_next/…` are
  served on the old host as before.
- **Verify**
  ```bash
  curl -sI <OLD_ORIGIN>/updates | grep -iE '^(HTTP|location)'
  # 308, location: <NEW_ORIGIN>/updates
  curl -sI '<OLD_ORIGIN>/orders/LF-XXXXXXXX?t=abc' | grep -i location
  # location keeps the path AND the ?t= token
  curl -s -o /dev/null -w '%{http_code}\n' -X POST <OLD_ORIGIN>/api/store/revalidate
  # 401 or 403 from the application - NOT 308
  curl -sI <NEW_ORIGIN>/ | grep -i '^HTTP'      # 200: the new host is never redirected
  ```
- **If it fails** Nothing redirects: one of the three variables is missing or
  `NEXT_PUBLIC_SITE_URL` is not a plain `https://` origin (the rules switch
  themselves off rather than guess). A loop is not possible: a rule is never
  generated for the canonical host.
- **Rollback** Remove `LEGACY_REDIRECT_ENABLED` and redeploy. The old domain
  serves the site again, with canonicals pointing at the new one.

**URL mapping.** Paths do not change, so the mapping is one line per family:

| Old URL | New URL |
|---|---|
| `<OLD_ORIGIN>/` | `<NEW_ORIGIN>/` (or `<NEW_ORIGIN>/the-kanjo` with `LEGACY_ROOT_TARGET`) |
| `<OLD_ORIGIN>/updates`, `/updates/<slug>` | same path on `<NEW_ORIGIN>` |
| `<OLD_ORIGIN>/privacy`, `/terms` | same path |
| `<OLD_ORIGIN>/parts…`, `/builds`, `/policies…` | same path |
| `<OLD_ORIGIN>/orders/<ref>?t=<token>` | same path and query |
| `<OLD_ORIGIN>/api/…`, `/admin…` | **not redirected** |

The game's own page, `/the-kanjo`, is new in this release and exists on both
hosts before the cutover.

**Old order links.** An order link is `<origin>/orders/<reference>?t=<token>`.
The token depends only on the reference and the CMS's secret, not on the
domain, so a redirected link opens the same order. Order references themselves
are unchanged.

### D7. Supabase Auth redirect URLs (the website's own admin sign-in)

- **Action** In the **existing shared** Supabase project → Authentication → URL
  Configuration: **add** `<NEW_ORIGIN>/**` to the redirect allow-list. After D5
  is verified, change Site URL to `<NEW_ORIGIN>`. Leave the old entries in
  place until D6 has been live for a week.
- **Permission** Owner of the shared project. This is the **only** change this
  runbook makes to that project, it is additive, and it is done with its owner.
- **Verify** Sign in to `<NEW_ORIGIN>/admin` (the website's content admin).
- **If it fails** "Redirect URL not allowed": the allow-list entry is missing
  or misspelled.
- **Rollback** Set Site URL back.

### D8. Stripe webhook

- **Action** In Stripe add a **second** endpoint at
  `https://cms.<domain>/api/storefront/payments/webhook/stripe` with the same
  events. It has its **own** signing secret: set `STRIPE_WEBHOOK_SECRET` to it
  and redeploy the CMS **at the same moment** you disable the old endpoint.
- **Verify** Stripe → the new endpoint → "Send test webhook" → `200`.
- **If it fails** `400`: the CMS still holds the old endpoint's secret.
- **Rollback** Re-enable the old endpoint and restore its secret.

Until D8, the old CMS hostname must keep answering, or payments made in the gap
are not recorded until Stripe's retries reach a working endpoint.

### D9. TikTok Shop (only if connected)

- **Action** Partner Center → the app → set Redirect URL to
  `https://cms.<domain>/api/integrations/tiktok/oauth/callback` and the webhook
  URL to `https://cms.<domain>/api/integrations/tiktok/webhook`. Set
  `TIKTOK_CALLBACK_BASE_URL=https://cms.<domain>` if it was set.
- **Verify** CMS admin → Store Ops → TikTok shows the same two URLs.
- **Rollback** Restore the previous URLs.

### D10. Search engines

Nothing here can be done before D5 and D6, and none of it is instant. The site
makes no claim about indexing or ranking; this is the checklist that lets
Google carry the old site's standing across.

- **Before the cutover (any time)**
  1. Search Console: confirm the **old** property is verified and export its
     Pages and Performance reports as the baseline.
  2. Add and verify the **new** domain as a Domain property (DNS TXT record).
- **At the cutover, after D6 verifies**
  3. `curl -s <NEW_ORIGIN>/robots.txt` allows crawling and names
     `<NEW_ORIGIN>/sitemap.xml`. A production deployment is indexable only when
     `VERCEL_ENV=production` and `NEXT_PUBLIC_NOINDEX` is unset.
  4. Submit `<NEW_ORIGIN>/sitemap.xml` in the new property.
  5. Old property → Settings → **Change of address** → the new property.
     Google validates the 308 from the old homepage itself.
  6. URL Inspection → request indexing for `<NEW_ORIGIN>/`,
     `<NEW_ORIGIN>/the-kanjo` and `<NEW_ORIGIN>/parts` (once it holds products).
  7. Update the links the project controls: the TikTok, YouTube and Patreon
     profile links, and the publisher's site.
- **After**
  8. Weekly for a month: the new property's Pages report gains indexed pages;
     the old one shows "Page with redirect", not errors. Rich results report:
     Product and Breadcrumb items valid.
  9. Keep the old domain registered and the redirect in place for **at least a
     year**. Do not let the old domain lapse.
- **Verify** `site:<domain>` returns pages; the old domain's results are
  replaced over the following weeks. Record dates; do not report rankings that
  were not measured.
- **Rollback** Cancel the change of address, then F5.

**What the site publishes for search, and from where.** The name
*LAPFIRE Motorsport*, the title template and the default description are in
`lib/brand.ts`, in code. The content document in the shared Supabase project
still says THE KANJO in its `title` and `seo` fields; those are now read as the
**game's** name and description and used on `/the-kanjo` only. Nothing in that
project needs editing for the rebrand to hold, and nothing in it can undo it.
Two stored items are worth the owner's attention, in the site's own admin, when
convenient: the article *site-foundation* describes the previous design, and
the privacy and terms texts name thekanjo.com.

---

# E. Commercial launch

Only after C and (if the domain is changing first) D.

| # | Step | Owner | Verify |
|---|---|---|---|
| E1 | Stripe account fully activated in the partner's legal name; payouts enabled | Partner | Stripe shows "Payments enabled" |
| E2 | Policies (terms, returns, shipping, privacy) reviewed by counsel; each page marked **Legal reviewed** with the reviewer's name | Owner | The admin refuses the tick without a name |
| E3 | Real carrier rates entered per zone with **Verified** and the tariff source | Partner | A country without a verified rate cannot check out |
| E4 | Real products: photos with cleared rights, weights, HS codes, true stock counts; every `STAGING`/sample product absent | Partner | Catalogue shows only real products; sample products cannot be enabled in production |
| E5 | Live keys: as B12 with **Live mode** on, `sk_live_…`/`rk_live_…`, the live endpoint's secret, and `STORE_ALLOW_TEST_PAYMENTS` **unset** | Partner enters the keys | `[store]` line: `payments: stripe, LIVE mode` and no test-key warning |
| E6 | Email: `EMAIL_ADMIN_TO` = owner and partner; sender on the verified domain | Owner | A real order sends one confirmation |
| E7 | One real purchase of the cheapest product by the owner with a real card, then a **full refund** from the admin | Owner | Order `paid` → `refunded`; money returned; both emails; stock restored if restocked |
| E8 | Store settings → **Checkout enabled** on | Owner | The audit log records `settings.update` with `checkoutEnabled` false → true |

- **If E7 fails** Turn checkout off (F4) and investigate. Do not open the store
  on an untested refund path.
- **Rollback** F4.

Test and live never cross: a live process ignores test events, an order
remembers the mode it was created in, and test orders are excluded from
reports.

---

# F. Rollback and disaster recovery

### F1. Frontend

- **Action** Vercel → Deployments → the previous Production deployment →
  **Promote to Production** (instant rollback).
- **Verify** `curl -s <origin>/` returns the earlier build.
- **To switch the store off without a rollback** Delete `STORE_CMS_URL` from
  Production and redeploy: every store route becomes 404 and the rest of the
  site is unaffected.

### F2. CMS

- **Action** Take a backup (C4). Deploy the previous image tag.
- **Verify** `/_ready`; the `[store]` log line.
- **Caveat** Strapi adds columns and tables for a newer version's schema and
  **removes** ones a release no longer defines. Rolling the image back does not
  bring removed columns back: that is what the pre-deploy backup is for.

### F3. Database restore

Rehearse this monthly into a scratch database; perform it for real only with
the CMS stopped.

- **Action**
  ```bash
  # 1. Stop the CMS (scale to 0).
  # 2. Same environment as C4, pointing at the TARGET database.
  node cms/scripts/db-backup.js verify  <file>.dump
  node cms/scripts/db-backup.js restore <file>.dump --confirm <database>@<host>
  # 3. Start the CMS.
  ```
- **Permission** The `store_cms` credential. No administrator is needed.
- **Expected** `RESTORED AND VERIFIED — N tables, M rows, K indexes …`.
- **What it guarantees** In **one transaction**: every object in the `store`
  schema is dropped, including tables, functions and types created after the
  backup; the archive is replayed; and before the commit the schema must hold
  exactly the archive's relations with exactly the manifest's row counts, every
  index valid, and no object in any other schema created or dropped. If any of
  that fails, the transaction rolls back and the database is as it was.
- **What it refuses**

| Message | Meaning | Action |
|---|---|---|
| `REPLACES every object …` | No or wrong `--confirm` | Read the target it names; pass exactly that |
| `NOT taken from this database` | The archive is from another project or environment | Intended (rehearsal, move): add `--allow-different-source`. Otherwise you are aimed at the wrong database |
| `holds N object(s) that are NOT in the archive` | Objects were added after the backup; they are listed | Intended: add `--drop-extra` |
| `objects in other schemas depend on schema "store"` | A restore would cascade outside the schema | Remove that dependency first |
| `does not match its manifest checksum` | The file is damaged or paired with the wrong manifest | Use another backup |
| `Restoring into an older major version` | Archive newer than the target server | Restore into the same or a newer version |

- **Verify** Start the CMS. It re-creates and re-verifies the seven financial
  unique indexes at boot and refuses to start without them. Then read an order
  in the admin and a product on the site.
- **Rollback** A restore first writes `pre-restore-<database>-<time>.dump` next
  to the archive. Restore that file to undo the restore.

`verify` proves the file is intact and readable end to end. **It does not prove
the backup restores.** Only a restore into a scratch database does; schedule
it.

Restoring into a **new** project (the old one is lost): B1–B5 on the new
project, then F3 with `--allow-different-source`, then point `DATABASE_URL` at
it.

### F4. Payment shutdown

Fastest first:

| Action | Where | Effect | Takes |
|---|---|---|---|
| Store settings → Checkout enabled off | CMS admin | New checkouts refused with the configured message; browsing continues | Seconds |
| Remove `STRIPE_SECRET_KEY` and redeploy | CMS host | Checkout closed regardless of the switch | A deploy |
| Disable the webhook endpoint | Stripe | **Do not** unless the CMS is compromised: payments already in progress would not be recorded | — |
| Roll the API key | Stripe | The old key stops working everywhere | Minutes |

Orders already paid are unaffected by all four.

### F5. Domain rollback

- **Action** Reverse D6, then D5 (in reverse order), then D8. DNS changes take
  up to the TTL set in D1.
- **Verify** As D5 with the old origin.
- **Caveat** Emails sent while the new domain was live contain new-domain
  links. Keep the new domain attached to the project with a redirect to the old
  one until those orders are complete.

### F6. Data reconciliation after any incident

After a rollback, an outage or a restore, compare the processor with the store:

1. Stripe → Payments, filtered to the incident window. For each succeeded
   payment, the order with that reference (in the payment's metadata) must be
   `paid`. One that is not: Stripe → the event → **Resend**. The handler is
   idempotent; resending an event already processed changes nothing.
2. Stripe → Developers → Webhooks → failed deliveries → Resend each.
3. CMS → Payment events with outcome `failed` or `processing`: resend the event
   from Stripe. A `processing` entry older than two minutes is taken over by
   the next delivery.
4. CMS → Refunds versus Stripe → Refunds for the window: each Stripe refund has
   exactly one record. A refund made during an outage is recorded when its
   webhook is resent.
5. CMS → Stock: for products sold in the window, on-hand equals the count on
   the shelf; reserved is 0 when no checkout is open. Correct on-hand in the
   admin (the change is logged).
6. If a database restore lost orders that were paid after the backup: they
   exist in Stripe with their order reference, email and amount. Resending
   their events cannot recreate them (the order row is gone). Refund them in
   Stripe and contact the customers, or re-enter them as `manual` orders.

That last case is why production needs frequent backups and, ideally,
point-in-time recovery: an operator backup restores to the moment it was
taken, not to the moment before the failure.
