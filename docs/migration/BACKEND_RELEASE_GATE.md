# Backend release gate

What has been verified about the LAPFIRE Parts backend before any
infrastructure migration, with the evidence for each item.

| Status | Meaning |
|---|---|
| **PASS** | Verified; the evidence is named and can be re-run |
| **FAIL** | A known defect |
| **BLOCKED** | Cannot be verified without infrastructure or credentials this project does not have yet |
| **NOT APPLICABLE** | Justified in the row |

## Verdict

| Milestone | Status | Basis |
|---|---|---|
| **BACKEND READY FOR MIGRATION** | **YES** | Every mandatory item below is PASS on local PostgreSQL 18, CI PostgreSQL 17 and the production container. No item is FAIL |
| **STAGING DEPLOYED** | **NO** | No cloud resource has been created. Nothing is hosted. Runbook section B has not been started |
| **PRODUCTION READY FOR CUSTOMERS** | **NO** | Requires staging acceptance, production infrastructure, the merchant's Stripe account, a verified email domain, reviewed policies, real rates and real products |

"Ready for migration" is a statement about the code and its procedures. It is
not a statement about any cloud environment: none exists.

## What "verified" rests on

| Environment | What ran there |
|---|---|
| Local, Windows, PostgreSQL 18.4 | Every suite; both provisioning paths; backup/restore rehearsal; TLS with a private CA |
| Local, Docker, `postgres:17` | `cms/deploy/rehearse-container.sh` (production image, 2 GB / 1 CPU) |
| GitHub Actions, Ubuntu, `postgres:17` | The four CI jobs. Run 47641752939 on `e6c4582` is the first fully green run of this pass; every later commit on the branch runs the same four jobs |

Never contacted: Supabase, any container host, Cloudflare R2, Stripe, an email
provider, TikTok Shop. Anything that needs one of them is BLOCKED below, not
PASS.

## Mandatory gate items

| # | Item | Status | Evidence |
|---|---|---|---|
| 1 | All local and CI tests passing | **PASS** | Local: `npm test` in `cms/` 196/196 (SQLite); `npm run test:postgres` 95/95 (PostgreSQL 18). CI: Website, CMS (SQLite), CMS (PostgreSQL), CMS (production image) all green |
| 2 | Valid production Docker image | **PASS** | CI job *CMS (production image)* builds `cms/Dockerfile` and boots it in production mode; non-root user, no `.env` in the image, health check reports `healthy` |
| 3 | Verified database provisioning | **PASS** (local) / **BLOCKED** (Supabase) | `tests/provision.postgres.test.js`: both files run as a **non-superuser `CREATEROLE` administrator**, twice each; the SQL Editor file is sent as plain SQL through an ordinary client. Running it in the Supabase dashboard needs a project |
| 4 | Verified PostgreSQL constraints | **PASS** | `database integrity under concurrency` (10 tests): the seven unique indexes exist; the database itself refuses duplicates; a same-named non-unique index stops the boot. Container rehearsal: a dropped index is rebuilt at boot; a non-unique impostor makes the CMS refuse to run |
| 5 | Verified backup/restore behaviour | **PASS** | `tests/backup.postgres.test.js` (8 tests) and the container rehearsal: see [Backup and restore](#backup-and-restore) |
| 6 | Correct administrative bootstrap | **PASS** | Rehearsal: `POST /admin/register-admin` in three spellings → 403 with no administrator created; the administrator comes from the host's variables; password and full address absent from the log; a warning if the variables are left set |
| 7 | Least-privilege database role | **PASS** | Provisioning test: no superuser, createdb, createrole, replication or bypassrls; member of no role; cannot create in `public`, create a schema, a role or a database; schema ACL is the role alone. The CMS, the backup and the restore all run as this role in the rehearsal |
| 8 | Secure admin permissions | **PASS** | Rehearsal `rehearse-partner.mjs`: over HTTP on the production build the partner reads orders, stock, products and rates, and gets 403 on refunds, payment events, audit and email logs, reviews, suppliers, settings, analytics, imports, TikTok, administrators, roles and API tokens. Field-level rules: `fulfillment role` and `fulfillment role field coverage` tests |
| 9 | Safe payment processing | **PASS** (mock provider) / **BLOCKED** (Stripe) | See [Payments](#payments). No request has ever been sent to Stripe |
| 10 | Media persistence plan | **PASS** (plan, local volume) / **BLOCKED** (R2) | Rehearsal: an uploaded image survives a container replacement with a volume and is 404 without one; SVG and HTML uploads are refused. R2 configuration is unit-tested; no upload to R2 has been made |
| 11 | Environment separation | **PASS** | `test and live payments never cross` (3 tests); staging template uses a distinct store name, order prefix `ST`, its own database, bucket and secrets; the mock provider and sample catalogue cannot be enabled in production mode |
| 12 | No production data changes | **PASS** | This pass ran no command against any hosted service. `main` is unchanged at `63b8ef0`; PR #3 is not merged; no Vercel variable, DNS record or Supabase object was created or changed |
| 13 | Documented staging deployment | **PASS** | [Runbook](LAPFIRE_MIGRATION_RUNBOOK.md) section B, 14 steps |
| 14 | Documented domain migration | **PASS** | Runbook section D, 10 steps |
| 15 | Documented rollback | **PASS** | Runbook section F: frontend, CMS, database, payments, domain, reconciliation |

## Database provisioning

**Defect found and fixed.** The previous `provision-database.sql` was a psql
script presented as SQL, and it failed outright as a managed administrator:

```
ERROR:  permission denied to alter role
DETAIL: Only roles with the SUPERUSER attribute may change the SUPERUSER attribute.
```

It also printed the password in the error context when the role could not be
altered.

| Check | Status | Evidence |
|---|---|---|
| psql path as a non-superuser administrator, run twice | PASS | `psql path: provisions as a non-superuser administrator, twice, without printing the password` |
| SQL Editor path contains no psql meta-commands | PASS | `the SQL Editor file is plain SQL` |
| SQL Editor path refuses the unchanged placeholder | PASS | `SQL Editor path: refuses the placeholder, and changes nothing` |
| Takes over an existing over-shared `store` schema and closes it | PASS | `SQL Editor path: takes over an existing, over-shared schema …` |
| Refuses a pre-existing privileged `store_cms` | PASS | `refuses a role that already holds elevated attributes …` |
| A failure never prints the password | PASS | `a failure to set the password never echoes it` |
| Both files carry identical logic | PASS | `both files carry the same provisioning logic` |
| The same on a real Supabase project | **BLOCKED** | Needs a project. The local test reproduces the documented restrictions of Supabase's `postgres` role; it is not Supabase |

## Backup and restore

**Defect found and fixed.** `pg_restore --clean` drops only what the archive
lists. A table, function or index created after the backup survived the old
restore. The old `verify` was `pg_restore --list`, which reads the table of
contents and not the data.

| Check | Status | Evidence |
|---|---|---|
| Custom-format archive plus a manifest: origin, schema, server version, timestamp, SHA-256, row count per table; no credential or role name | PASS | `backs up one schema, with a manifest …` |
| `verify` reads every row back and compares with the manifest; catches a flipped byte, a doctored manifest, a missing manifest | PASS | `verify catches a damaged archive, a doctored manifest and a missing manifest` |
| `verify` states that it is not a restore test | PASS | `verify is a file check …` |
| Restore refuses without `--confirm <database>@<host>`, with another database's confirmation, with an archive from another database, with another schema name | PASS | `restore refuses without the exact confirmation …` |
| After changed rows, deleted rows, an added table, index, function and type, and a dropped financial index: the schema equals the backup **exactly** (rows, relations, routines, sequence position) | PASS | `after changes and additions, restores exactly the backed-up state …` |
| Extra objects are listed and block the restore until `--drop-extra` | PASS | Same test; rehearsal |
| A neighbouring schema is unchanged, row for row | PASS | Same test; rehearsal (`accounting.ledger`) |
| A dependency from another schema stops the restore instead of cascading | PASS | `refuses when another schema depends on this one …` |
| A restore that fails verification changes nothing | PASS | `a restore that fails its own verification changes nothing` |
| A safety backup of the pre-restore state is written | PASS | Same test as the exact restore |
| Strapi restarts on the restored database; application reads work; seven financial indexes present | PASS | Rehearsal: replacement container, admin sign-in, deleted record read back through the admin API, storefront catalogue 200, index count 7 |
| Runs as the least-privilege role, no administrator | PASS | Rehearsal |
| Restore into an older major version, or with older client tools, is refused | PASS (logic) | Code path; exercised in CI by accident when the version parser was wrong — fixed in `e6c4582` |
| Restore against a Supabase project; Supabase platform backups | **BLOCKED** | Needs a project |

File verification and restoration rehearsal are different claims and are
reported separately throughout: `verify` proves the file; only the rehearsal
proves the backup.

## Container and resources

Baseline (Strapi documentation, checked 2026-12-06): minimum 1 CPU core, 2 GB
RAM, 8 GB disk; recommended 2+ cores, 4 GB+ RAM, 32 GB+ disk. Node.js 22, 24 or
26; PostgreSQL 14 minimum, 17 recommended.

| Check | Status | Evidence |
|---|---|---|
| Builds on Node 24 from the lockfile | PASS | CI |
| Runs under the documented minimum (2 GB, 1 CPU) | PASS | Rehearsal sets `--memory 2g --cpus 1`; never OOM-killed |
| Startup time | PASS | 4–9 s to `/_ready` (local and CI) |
| Memory at readiness / after 150 catalogue requests | PASS (measured) | About 270 MiB in both, local and CI. **Empty catalogue, idle admin**: this is a floor, not a sizing result |
| Graceful shutdown | PASS | `docker stop` → exits in under 2 s with code 0 on SIGTERM |
| Restart and replacement | PASS | Rehearsal restarts three times and replaces the container; data and uploads persist |
| Health checks | PASS | `/_health` 204; `/_ready` 200, and 503 while the database is down (verified locally on 2026-12-05); Docker `HEALTHCHECK` reports `healthy` |
| Runs as non-root; no secrets or `.env` in the image | PASS | Rehearsal |
| Image size | PASS (measured) | 1.4 GB as reported by a local Docker, 249 MB as reported on the CI runner (different image stores report different sizes) |
| Database pool | PASS | Pool maximum 10 against a role limit of 20; rehearsal asserts the CMS holds ≤ 20 connections |
| Scheduled jobs | PASS (single instance) | Five in-process jobs; documented as one instance only. Running several instances would run each job several times |
| Memory under a real catalogue, admin use, imports | **BLOCKED** | Needs staging with real data |
| The chosen host's tier | **BLOCKED** | No host chosen; nothing here promises a tier is sufficient |

## Database integrity

| Check | Status | Evidence (`commerce.e2e.test.js`, on PostgreSQL 17 and 18) |
|---|---|---|
| Order reference, payment event, refund, SKU, marketplace order, email log, verified review: unique in the database | PASS | `has real unique indexes for every idempotency key`; `the database itself refuses a duplicate …` |
| Indexes created on first boot, persist across restart, re-verified at every boot | PASS | Rehearsal (7 after first boot, restart, restore, replacement) |
| A wrong or duplicate index cannot leave the store running unprotected | PASS | `refuses to start on an index that exists by name but does not enforce uniqueness`; rehearsal |
| Ten simultaneous deliveries of one payment event fulfil once | PASS | Test of that name |
| Different events for one payment, together | PASS | Test of that name |
| Several events for one refund, together | PASS | Test of that name |
| **An admin refund racing its own webhook** (defect fixed) | PASS | `a refund whose webhook arrives before the admin request finishes is deducted once` |
| **Failure injected between the refund row and the order update** | PASS | `the refund record and the order change together or not at all` |
| Twelve shoppers, three units | PASS | `many shoppers racing for the last three units` |
| Payment racing expiry; late successful payment | PASS | `a payment and an expiry racing …`; `releases stock when the checkout expires, and reinstates a late payment` |
| **A payment event interrupted mid-processing** (defect fixed) | PASS | `a payment event whose processing was interrupted is retried, not acknowledged` |
| Partial and full refunds; failed webhooks retried | PASS | `partial then full refund …`; the 500/409 paths |
| **Manual cancellation releases reserved stock** (defect fixed) | PASS | `cancelling an unpaid web order by hand returns the units its checkout held` |

## Supabase compatibility

| Check | Status | Evidence |
|---|---|---|
| Works as an administrator that is not a superuser | PASS (local emulation) | Provisioning test |
| Dedicated schema; nothing created in `public` | PASS | Rehearsal: 0 tables in `public` |
| No grant to `anon`, `authenticated`, `service_role` or `PUBLIC` | PASS | Provisioning test asserts the schema ACL and each role |
| Verified TLS with a private CA; verification never disabled | PASS (local) | Local PostgreSQL with a generated CA: connects with the CA (file or base64), TLS 1.3; **fails** with no CA or the wrong CA; an unreadable CA file is refused before connecting. Unit tests: `database certificate authority` |
| Connection pool within limits | PASS | Pool 10; role limit 20; smallest Supabase compute allows 60 direct connections (Supabase documentation) |
| Direct connection versus session pooler; custom role through the pooler | **BLOCKED** | Documented by Supabase (`<role>.<project-ref>`, port 5432); not exercised. Runbook B3 and B5 test it first |
| `search_path` behaviour through the pooler | **BLOCKED** | Not stated in Supabase's documentation. The CMS is also given the schema explicitly; runbook B5 checks the outcome |
| The SQL Editor accepting the provisioning file | **BLOCKED** | Needs a project |
| The `store` schema absent from the Data API | **BLOCKED** (procedure documented) | Runbook B2; it is a dashboard setting |
| Platform backups, pausing, plan limits | **BLOCKED** | Documented facts in runbook A4; not observed |

## Security

Findings of this pass, their fixes and their tests are listed in
[`docs/store/SECURITY.md`](../store/SECURITY.md), section 8, with the accepted
risks. Summary:

| Area | Status | Evidence |
|---|---|---|
| First-admin bootstrap, closed registration (case-insensitive) | PASS | Item 6 |
| Customer self-registration closed | PASS | `nobody can register a customer account`; rehearsal |
| Role-based permissions, PII, cost and payment identifiers | PASS | Item 8 |
| Refund authorization and atomicity | PASS | Partner 403 on refunds; refund tests |
| Audit logging of sensitive actions | PASS | `changes to settings, shipping rates, reviews and administrators are audited`; rehearsal finds the invitation in the audit log |
| Guards cover `clone`; staff reviews never verified | PASS | Two tests of those names |
| Proxy IP trust | PASS (configuration) | `PROXY_TRUSTED_HOPS`; behaviour behind a real load balancer is BLOCKED until a host exists |
| Order lookup, review verification, rate limits | PASS | `order lookup`, `reviews`, `security regressions` suites |
| Upload validation | PASS | Rehearsal: SVG and HTML refused; review photos sniffed by magic number (earlier suite) |
| Stripe signature, provider and mode isolation, replay | PASS (mock) | Webhook tests; real Stripe BLOCKED |
| TikTok state, signing, token encryption, connected-shop protection | PASS (unit) | `tiktok.test.js`; `a TikTok authorization link cannot replace a connected shop`; real TikTok BLOCKED |
| Secrets in logs | PASS | Boot report test; rehearsal greps the log for the bootstrap password and address |
| Secret scan of tracked files | PASS | `scripts/scan-secrets.mjs` in CI, with a self-test |
| Admin cookie flags | PASS (defaults kept) | Strapi sets `secure` automatically in production over HTTPS; behaviour behind the real proxy is BLOCKED until a host exists |
| Accepted risks | Listed | SECURITY.md section 8 |

## Payments

| Check | Status | Evidence |
|---|---|---|
| Secrets server-only | PASS | Site build with the store on; no key in any client bundle (earlier pass); secret scan |
| Fails closed on incomplete configuration | PASS | `checkout configuration fails closed` (3 tests) |
| Totals computed server-side | PASS | `prices from the database …`; `does not fulfil when the paid amount does not match` |
| Fulfilment at most once | PASS | Concurrency tests |
| Failed webhooks retried; unfinished events reported to staff | PASS | 500/409 paths; `a payment event that failed or never finished is reported to staff, once` |
| Disputes recorded and alerted; refunds reconciled | PASS (mock) | Dispute handler; refund tests |
| Staging cannot touch production orders | PASS | Separate databases by construction; mode isolation tests |
| **Any of the above against Stripe** | **BLOCKED** | No Stripe credentials. Mock results are not Stripe results |

## Email and shipping

| Check | Status | Evidence |
|---|---|---|
| Persistent queue, retry, idempotency, provider failure never breaks an order | PASS (memory provider) | `transactional email` (10 tests) |
| No customer data in staff alerts; safe order links | PASS | Same suite |
| Tests cannot email real customers | PASS | The memory provider is refused in production; staging has no production data |
| Real delivery through Resend or Postmark | **BLOCKED** | No provider account or verified domain |
| Countries without a verified rate cannot check out; unverified rates never quoted | PASS | `only lists countries with a VERIFIED rate`; `offers no rate for a country without a verified zone` |
| Tracking required before shipped; tracking page exposes no internal field | PASS | `requires tracking before shipped …`; order view field list |
| Oversell reported, never negative | PASS | `imports once, takes stock, and reports oversell …` |

## Operations

| Check | Status | Evidence |
|---|---|---|
| Create, publish and unpublish a product with rules enforced | PASS (service level) | `publication rules` (4 tests) |
| Stock updates logged | PASS | `records admin stock edits in the ledger …` |
| Order status, tracking, state machine | PASS | `admin guards: orders` |
| Review moderation | PASS | `reviews` suite |
| Analytics, imports, export | PASS (suite) | `analytics.test.js`, `importer.test.js`; owner reaches analytics over HTTP in the rehearsal |
| Images through the admin upload API | PASS | Rehearsal |
| The same tasks by a non-technical person in the admin **interface** | **BLOCKED** | Needs a hosted staging admin; it is acceptance step B14 of the runbook. A local browser run of the purchase flow was done in an earlier pass, not repeated on this commit |

## Observability

| Check | Status | Evidence |
|---|---|---|
| Readiness with a database check | PASS | `/_ready` |
| Logs | PASS | One line per event on standard output; no secrets (tests above). They are Strapi's text format, not JSON |
| Job and webhook failure visibility | PASS | Payment events, Email log and TikTok jobs are records in the admin; unfinished payment events are logged at error level and emailed to staff once |
| Alerting on payment and stock problems | PASS (memory provider) | Staff alerts for mismatch, failed refund, dispute, oversell, unresolved event |
| External error monitoring or metrics | **NOT APPLICABLE** | None is integrated, by decision: it would add a paid or third-party service. The host's log alerts cover it (runbook C6) |
| A per-job "last run" heartbeat | **NOT APPLICABLE** | Jobs log their work and their errors; a heartbeat was judged speculative for one instance |

## What is still open

Nothing is FAIL. Everything open is BLOCKED on access:

1. A new Supabase project (staging) — provisioning, pooler, TLS and backups against the real service.
2. A container host — proxy headers, cookies, memory under real use.
3. An R2 bucket and token — the upload path end to end.
4. The partner's Stripe test keys — every payment item.
5. An email provider and a verified domain — delivery.
6. The LAPFIRE domain — section D.
7. TikTok seller approval — optional.

The next action is runbook **A1**, then **B1**.
