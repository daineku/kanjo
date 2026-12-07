# Staging: summary

The step-by-step procedure, with expected output, verification and rollback for
every step, is the runbook:
[`docs/migration/LAPFIRE_MIGRATION_RUNBOOK.md`](../migration/LAPFIRE_MIGRATION_RUNBOOK.md),
section B. This page is the short version and the reference for the pieces the
repository provides.

Nothing has been deployed. What is verified, and how, is in
[`BACKEND_RELEASE_GATE.md`](../migration/BACKEND_RELEASE_GATE.md).

## What the repository provides

| Piece | File | Proven by |
|---|---|---|
| Production container | `cms/Dockerfile` | CI job *CMS (production image)* |
| Database role and schema, psql | `cms/deploy/provision-database.psql.sql` | `cms/tests/provision.postgres.test.js` |
| Database role and schema, Supabase SQL Editor | `cms/deploy/provision-database.supabase.sql` | Same test, sent as plain SQL through an ordinary client. **Not run in the Supabase dashboard itself** |
| Backup, file check, verified restore | `cms/scripts/db-backup.js` | `cms/tests/backup.postgres.test.js` and the container rehearsal |
| The whole sequence, locally | `cms/deploy/rehearse-container.sh` | Runs in CI on every pull request |

The two provisioning files are different on purpose. The `.psql.sql` file uses
psql commands and reads the password from the environment. The `.supabase.sql`
file is plain SQL for a web editor; the password is typed into it once and the
query must then be deleted. Neither is ever run in the existing shared project.

## What needs an account holder

| # | Action | Who | Cost |
|---|---|---|---|
| 1 | A **new** Supabase project for staging commerce | Supabase organization owner | Free plan is enough for staging |
| 2 | A container host: one always-on instance, HTTPS, at least 1 core and 2 GB | Owner | Depends on the host; not estimated here |
| 3 | Preview-scope variables and a Protection Bypass token on the existing Vercel project | Vercel project owner | None |
| 4 | An R2 bucket and a bucket-scoped token | Cloudflare account owner | Free allowance covers staging |
| 5 | Stripe **test** keys and a test webhook endpoint | The partner, in their own account | None |
| 6 | Optional: an email provider and a verified sending domain | Owner | Free tiers exist |

## Sizing

Strapi documents a minimum of **1 CPU core and 2 GB RAM**, and recommends 2+
cores and 4 GB+. That is the baseline; the measurements below do not replace
it.

Measured with the production image under a 2 GB / 1 CPU limit, on an empty
catalogue (a local run and a GitHub Actions run agree):

| | |
|---|---|
| Ready after start | 4–9 s |
| Memory at readiness | about 270 MiB |
| Memory after 150 catalogue requests | about 270 MiB |
| Stop on SIGTERM | under 2 s, exit code 0 |
| Image size | 1.4 GB as a local Docker reports it; 249 MB as the CI runner reports it (different image stores) |

Those figures are an idle process with seed data. They say the minimum is
comfortable for staging; they say nothing about a full catalogue, the admin
panel in use, imports or image processing. Start staging at 2 GB / 1 core and
production at 4 GB / 2 cores, and watch the host's memory graph. Admin builds
happen when the image is built, not on the host.

Connections: the pool is at most 10 (`DATABASE_POOL_MAX`), the role allows 20,
and Supabase's smallest compute allows 60 direct connections. Persistent disk:
none when an R2 bucket is configured.

## Media

Uploads go to the R2 bucket when all five `R2_*` variables are set, and to
`/app/public/uploads` in the container otherwise. The rehearsal demonstrates
both halves: an uploaded image survives a container replacement when a volume
is mounted there, and returns 404 when it is not. R2 itself has not been
exercised — there are no credentials — so the bucket path is configuration
verified by unit tests, not an upload verified end to end.

## Backups

```bash
node scripts/db-backup.js backup  [file] [--label staging]
node scripts/db-backup.js verify  <file>
node scripts/db-backup.js restore <file> --confirm <database>@<host> [--drop-extra] [--allow-different-source]
```

`verify` is a file check. `restore` replaces the schema in one transaction and
verifies the result before committing. The guarantees and refusals are in the
runbook, F3.

## Domain cutover

Runbook, section D. Nothing in the commerce code contains a hostname.
