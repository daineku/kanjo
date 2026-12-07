# LAPFIRE Parts — CMS and commerce backend

Strapi 5 (Community Edition). The admin for the store, and the only process that
touches orders, stock, payments, reviews, imports and TikTok Shop. The website
in the repository root talks to it server-side through `/api/storefront/*`.

Full documentation: [`docs/store/`](../docs/store/README.md).

## Run it locally

```bash
cd cms
cp .env.example .env      # then generate the secrets it lists
npm install
npm run develop           # http://localhost:1337/admin — SQLite, no payments
```

The first visitor to an empty admin creates the Super Admin account. Do that
before exposing the instance to anything.

To see the storefront against it, set a `STOREFRONT_API_TOKEN` (32+ characters)
here, then run the website with `STORE_CMS_URL=http://localhost:1337` and
`STORE_CMS_TOKEN=<the same value>`.

## Scripts

| Script | What it does |
|---|---|
| `npm run develop` | Development server with admin rebuilds |
| `npm run build` / `npm start` | Production build and server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Compiles, then runs the unit, importer, TikTok, analytics and end-to-end suites on a throwaway SQLite database with the **mock** payment provider |
| `npm run test:postgres` | On PostgreSQL: the end-to-end suite, database provisioning by both paths, and the backup/restore rehearsal. Needs `TEST_DATABASE_URL` (a **disposable** local server, superuser) and `psql`/`pg_dump`/`pg_restore` on PATH |
| `bash deploy/rehearse-container.sh` | Builds the production image and operates it locally under a memory limit: admin lock-down, upload, backup, damage, restore, container replacement. Needs Docker |
| `npm run check` | typecheck + tests + admin build. Run before deploying |
| `node scripts/db-backup.js` | `backup`, `verify`, `restore` for the store's PostgreSQL schema — see `docs/migration/LAPFIRE_MIGRATION_RUNBOOK.md` (C4, F3) |
| `npm run seed:samples` | Loads eight clearly marked SAMPLE products for development. `-- --remove` deletes them |

## What is off until it is configured

| Feature | Needs |
|---|---|
| Storefront API | `STOREFRONT_API_TOKEN` — without it every storefront request is refused |
| Payments | `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` + a valid `STOREFRONT_ORIGIN`, and *Checkout enabled* in Store settings |
| Email | `EMAIL_PROVIDER`, `EMAIL_API_KEY`, `EMAIL_FROM` — see `docs/store/EMAIL.md` |
| TikTok Shop | `TIKTOK_SHOP_APP_KEY`, `TIKTOK_SHOP_APP_SECRET`, `TIKTOK_TOKEN_ENCRYPTION_KEY` |
| R2 uploads | `R2_BUCKET_NAME` and the other `R2_*` variables; otherwise uploads stay in `public/uploads` |

Sample products and the mock payment provider cannot be enabled when
`NODE_ENV=production`, whatever the environment says.
