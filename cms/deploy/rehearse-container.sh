#!/usr/bin/env bash
# LAPFIRE Parts — production container rehearsal.
#
# Builds the production image and runs it the way a host would: production
# mode, PostgreSQL, the least-privilege role, a memory and CPU limit, a volume
# for uploads. Then it does to it what operations will do to it: closes and
# checks first-admin registration, uploads an image, backs the database up,
# damages it, stops the container, restores, REPLACES the container, and
# checks that the data, the image and the financial indexes are all there.
#
# Everything is local and disposable: containers, network and volume are
# removed at the end. Nothing here contacts a cloud service.
#
#   bash cms/deploy/rehearse-container.sh
#
# Needs: docker, node 22+, and psql / pg_dump / pg_restore at least as new as
# POSTGRES_IMAGE. Environment:
#   CMS_MEMORY       container memory limit            (default 2g, Strapi's documented minimum)
#   CMS_CPUS         container CPU limit               (default 1)
#   POSTGRES_IMAGE   database image                    (default postgres:17)
#   SKIP_BUILD=1     reuse an existing store-cms:rehearsal image
set -euo pipefail
export MSYS_NO_PATHCONV=1

# On Windows (Git Bash) automatic path rewriting is off, above, because it
# mangles container paths; host paths are converted explicitly instead.
host() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf %s "$1"; fi; }
HERE="$(host "$(cd "$(dirname "$0")" && pwd)")"
CMS_DIR="$(host "$(cd "$(dirname "$0")/.." && pwd)")"
CMS_MEMORY="${CMS_MEMORY:-2g}"
CMS_CPUS="${CMS_CPUS:-1}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:17}"
IMAGE=store-cms:rehearsal
ID="rehearsal-$$"
NET="store-$ID"; PG="store-pg-$ID"; CMS="store-cms-$ID"; VOLUME="store-uploads-$ID"
PG_PORT="${PG_PORT:-55440}"; CMS_PORT="${CMS_PORT:-13390}"
URL="http://127.0.0.1:$CMS_PORT"
WORK="$(host "$(mktemp -d)")"
DATABASE=store_staging

say()  { printf '\n== %s\n' "$*"; }
ok()   { printf '   ok  %s\n' "$*"; }
fail() { printf '   FAIL  %s\n' "$*" >&2; docker logs --tail 40 "$CMS" 2>&1 | sed 's/^/   | /' >&2 || true; exit 1; }
expect() { local label="$1" want="$2" got="$3"; [ "$got" = "$want" ] && ok "$label ($got)" || fail "$label: expected $want, got $got"; }
rand() { node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))"; }
code() { curl -s -o /dev/null -m 20 -w '%{http_code}' "$@" || true; }

cleanup() {
  docker rm -f "$CMS" "$PG" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume rm "$VOLUME" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

PG_SUPER="$(rand)"; CMS_DB_PASSWORD="$(rand)"; TOKEN="$(rand)"; ADMIN_PASSWORD="Aa1$(rand)"
ADMIN_EMAIL="owner@staging.invalid"
psql_admin() { PGPASSWORD="$PG_SUPER" psql -X -q -h 127.0.0.1 -p "$PG_PORT" -U postgres -d "$DATABASE" "$@"; }
psql_cms()   { PGPASSWORD="$CMS_DB_PASSWORD" psql -X -q -h 127.0.0.1 -p "$PG_PORT" -U store_cms -d "$DATABASE" "$@"; }
sql() { psql_admin -At -c "$1" | tr -d '\r'; }

say "Image"
if [ "${SKIP_BUILD:-}" != "1" ]; then docker build -q -t "$IMAGE" "$CMS_DIR" >/dev/null; fi
SIZE_MB=$(( $(docker image inspect "$IMAGE" --format '{{.Size}}') / 1000000 ))
ok "built $IMAGE: ${SIZE_MB} MB, user $(docker image inspect "$IMAGE" --format '{{.Config.User}}'), node $(docker run --rm "$IMAGE" node --version)"
expect "runs as an unprivileged user" "node" "$(docker image inspect "$IMAGE" --format '{{.Config.User}}')"
expect "no .env file in the image" "absent" "$(docker run --rm "$IMAGE" sh -c 'ls -a /app | grep -qx .env && echo present || echo absent')"

say "Database ($POSTGRES_IMAGE) and the least-privilege role"
docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" -p "127.0.0.1:$PG_PORT:5432" -e POSTGRES_PASSWORD="$PG_SUPER" -e POSTGRES_DB="$DATABASE" "$POSTGRES_IMAGE" >/dev/null
for _ in $(seq 1 60); do PGPASSWORD="$PG_SUPER" pg_isready -q -h 127.0.0.1 -p "$PG_PORT" -U postgres && sql 'select 1' >/dev/null 2>&1 && break; sleep 1; done
STORE_CMS_PASSWORD="$CMS_DB_PASSWORD" psql_admin -f "$HERE/provision-database.psql.sql" >/dev/null
expect "role attributes (super, createdb, createrole, bypassrls)" "f|f|f|f" "$(sql "select rolsuper, rolcreatedb, rolcreaterole, rolbypassrls from pg_roles where rolname = 'store_cms'")"
# A neighbour that must never change.
psql_admin -c "create schema accounting; create table accounting.ledger (id int primary key, note text); insert into accounting.ledger values (1, 'untouched');"

cat > "$WORK/cms.env" <<EOF
APP_KEYS=$(rand),$(rand)
API_TOKEN_SALT=$(rand)
ADMIN_JWT_SECRET=$(rand)
TRANSFER_TOKEN_SALT=$(rand)
JWT_SECRET=$(rand)
ENCRYPTION_KEY=$(rand)
DATABASE_CLIENT=postgres
DATABASE_URL=postgres://store_cms:$CMS_DB_PASSWORD@$PG:5432/$DATABASE
DATABASE_SCHEMA=store
DATABASE_POOL_MIN=0
PUBLIC_URL=$URL
STOREFRONT_API_TOKEN=$TOKEN
STOREFRONT_ORIGIN=https://staging.invalid
EOF

run_cms() {
  docker run -d --name "$CMS" --network "$NET" -p "127.0.0.1:$CMS_PORT:1337" \
    --memory "$CMS_MEMORY" --memory-swap "$CMS_MEMORY" --cpus "$CMS_CPUS" \
    --env-file "$WORK/cms.env" -v "$VOLUME:/app/public/uploads" "$IMAGE" >/dev/null
}
wait_ready() {
  local started=$SECONDS
  for _ in $(seq 1 120); do
    [ "$(code "$URL/_ready")" = 200 ] && { BOOT_SECONDS=$((SECONDS - started)); return 0; }
    [ "$(docker inspect -f '{{.State.Running}}' "$CMS" 2>/dev/null)" = true ] || fail "the container exited during boot (OOMKilled=$(docker inspect -f '{{.State.OOMKilled}}' "$CMS"))"
    sleep 1
  done
  fail "not ready after 120 s"
}
memory() { docker stats --no-stream --format '{{.MemUsage}}' "$CMS" | sed 's/ \/.*//'; }

say "First boot: production mode, $CMS_MEMORY memory, $CMS_CPUS CPU, no administrator"
run_cms; wait_ready
ok "ready after ${BOOT_SECONDS}s; memory at readiness: $(memory)"
expect "liveness /_health" 204 "$(code "$URL/_health")"
for path in /admin/register-admin /admin/Register-Admin /ADMIN/REGISTER-ADMIN/; do
  expect "first-admin registration closed: POST $path" 403 "$(code -X POST -H 'content-type: application/json' -d '{"email":"x@example.com","firstname":"x","lastname":"x","password":"Passw0rdPassw0rd"}' "$URL$path")"
done
expect "no administrator was created" 0 "$(sql 'select count(*) from store.admin_users')"
expect "storefront API without its token" 403 "$(code "$URL/api/storefront/catalog")"
expect "storefront API with its token" 200 "$(code -H "authorization: Bearer $TOKEN" "$URL/api/storefront/catalog")"
REGISTER=$(code -X POST -H 'content-type: application/json' -d '{"username":"x","email":"x@example.com","password":"Passw0rdPassw0rd"}' "$URL/api/auth/local/register")
[ "$REGISTER" -ge 400 ] && ok "customer self-registration closed ($REGISTER)" || fail "customer self-registration answered $REGISTER"
expect "no customer account exists" 0 "$(sql 'select count(*) from store.up_users')"
expect "tables in the store schema only (public)" 0 "$(sql "select count(*) from pg_tables where schemaname = 'public'")"
expect "financial unique indexes" 7 "$(sql "select count(*) from pg_indexes where schemaname = 'store' and indexname like 'store_uq_%' and indexdef ilike 'create unique index%'")"

say "Graceful stop, then restart with the host-supplied administrator"
STOP_STARTED=$SECONDS
docker stop -t 30 "$CMS" >/dev/null
STOP_SECONDS=$((SECONDS - STOP_STARTED))
EXIT_CODE=$(docker inspect -f '{{.State.ExitCode}}' "$CMS")
[ "$STOP_SECONDS" -lt 25 ] && [ "$EXIT_CODE" != 137 ] && ok "stopped on SIGTERM in ${STOP_SECONDS}s, exit code $EXIT_CODE (not killed)" || fail "did not stop on SIGTERM (took ${STOP_SECONDS}s, exit code $EXIT_CODE)"
docker rm "$CMS" >/dev/null
printf 'ADMIN_BOOTSTRAP_EMAIL=%s\nADMIN_BOOTSTRAP_PASSWORD=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >> "$WORK/cms.env"
run_cms; wait_ready
expect "one administrator after the bootstrap" 1 "$(sql 'select count(*) from store.admin_users')"
if docker logs "$CMS" 2>&1 | grep -q "$ADMIN_PASSWORD"; then fail "the bootstrap password is in the log"; else ok "the bootstrap password is not in the log"; fi
if docker logs "$CMS" 2>&1 | grep -q "$ADMIN_EMAIL"; then fail "the full administrator address is in the log"; else ok "the administrator address is masked in the log"; fi

login() {
  curl -s -m 20 -H 'content-type: application/json' -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" "$URL/admin/login" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).data.token||'')}catch{}})"
}
JWT="$(login)"; [ -n "$JWT" ] && ok "administrator can sign in" || fail "administrator cannot sign in"

say "Role boundary over HTTP: the Fulfillment Partner"
CMS_URL="$URL" ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" node "$HERE/rehearse-partner.mjs" || fail "the partner role reaches something it must not (or cannot do its job)"

say "Application data and an uploaded image"
expect "create a marker category through the admin API" 201 "$(code -X POST -H "authorization: Bearer $JWT" -H 'content-type: application/json' -d '{"name":"STAGING rehearsal marker","slug":"staging-rehearsal-marker"}' "$URL/content-manager/collection-types/api::category.category")"
node -e "require('fs').writeFileSync(process.argv[1], Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64'))" "$WORK/staging-test.png"
UPLOAD_PATH=$(curl -s -m 30 -H "authorization: Bearer $JWT" -F "files=@$WORK/staging-test.png;type=image/png" "$URL/upload" \
  | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s)[0].url||'')}catch{}})")
[ -n "$UPLOAD_PATH" ] && ok "uploaded an image: $UPLOAD_PATH" || fail "the upload was refused"
expect "the image is served" 200 "$(code "$URL$UPLOAD_PATH")"
expect "an SVG upload is refused" 400 "$(printf '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' > "$WORK/x.svg"; code -H "authorization: Bearer $JWT" -F "files=@$WORK/x.svg;type=image/svg+xml" "$URL/upload")"
expect "an HTML upload is refused" 400 "$(printf '<script>alert(1)</script>' > "$WORK/x.html"; code -H "authorization: Bearer $JWT" -F "files=@$WORK/x.html;type=text/html" "$URL/upload")"

say "Backup"
export DATABASE_URL="postgres://store_cms:$CMS_DB_PASSWORD@127.0.0.1:$PG_PORT/$DATABASE" DATABASE_SCHEMA=store
node "$CMS_DIR/scripts/db-backup.js" backup "$WORK/store.dump" --label rehearsal | sed 's/^/   /'
node "$CMS_DIR/scripts/db-backup.js" verify "$WORK/store.dump" | sed 's/^/   /'
ROWS_BEFORE=$(sql "select sum(n) from (select (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from store.%I', tablename), false, true, '')))[1]::text::bigint as n from pg_tables where schemaname = 'store') t")

say "Damage after the backup: deleted rows, a dropped financial index, an extra table"
psql_cms -c "delete from store.categories where slug = 'staging-rehearsal-marker'; drop index store.store_uq_orders_reference; create table store.added_after_backup (id int primary key); insert into store.added_after_backup values (1);"
docker stop -t 30 "$CMS" >/dev/null; docker rm "$CMS" >/dev/null

say "A CMS started on the damaged database repairs the index, or refuses"
run_cms; wait_ready
expect "the dropped unique index was rebuilt at boot" 7 "$(sql "select count(*) from pg_indexes where schemaname = 'store' and indexname like 'store_uq_%' and indexdef ilike 'create unique index%'")"
docker stop -t 30 "$CMS" >/dev/null; docker rm "$CMS" >/dev/null
psql_cms -c "drop index store.store_uq_orders_reference; create index store_uq_orders_reference on store.orders (reference);"
docker run -d --name "$CMS" --network "$NET" --env-file "$WORK/cms.env" "$IMAGE" >/dev/null
for _ in $(seq 1 90); do [ "$(docker inspect -f '{{.State.Running}}' "$CMS")" = false ] && break; sleep 1; done
expect "with a same-named NON-unique index the CMS refuses to run" false "$(docker inspect -f '{{.State.Running}}' "$CMS")"
docker logs "$CMS" 2>&1 | grep -q 'is not UNIQUE' && ok "and says why in its log" || fail "the refusal is not explained in the log"
docker rm -f "$CMS" >/dev/null

say "Restore (CMS stopped)"
if node "$CMS_DIR/scripts/db-backup.js" restore "$WORK/store.dump" --confirm "$DATABASE@127.0.0.1" > "$WORK/refused.txt" 2>&1; then fail "restore ran without acknowledging the extra table"; fi
grep -q 'table added_after_backup' "$WORK/refused.txt" && ok "the extra table is listed and blocks the restore until acknowledged" || fail "the extra table was not reported"
node "$CMS_DIR/scripts/db-backup.js" restore "$WORK/store.dump" --confirm "$DATABASE@127.0.0.1" --drop-extra | sed 's/^/   /'
expect "the extra table is gone" 0 "$(sql "select count(*) from pg_tables where schemaname = 'store' and tablename = 'added_after_backup'")"
expect "row total equals the backup's" "$ROWS_BEFORE" "$(sql "select sum(n) from (select (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from store.%I', tablename), false, true, '')))[1]::text::bigint as n from pg_tables where schemaname = 'store') t")"
expect "the neighbouring schema is untouched" "1|untouched" "$(sql 'select id, note from accounting.ledger')"
expect "restored tables belong to the CMS role" "store_cms" "$(sql "select string_agg(distinct tableowner, ',') from pg_tables where schemaname = 'store'")"

say "A REPLACEMENT container on the restored database and the same uploads volume"
run_cms; wait_ready
ok "ready after ${BOOT_SECONDS}s"
expect "financial unique indexes after restore and restart" 7 "$(sql "select count(*) from pg_indexes where schemaname = 'store' and indexname like 'store_uq_%' and indexdef ilike 'create unique index%'")"
expect "the same two accounts (owner, partner) after the restore" 2 "$(sql 'select count(*) from store.admin_users')"
JWT="$(login)"; [ -n "$JWT" ] && ok "the administrator can still sign in" || fail "the administrator cannot sign in after the restore"
MARKER=$(curl -s -m 20 -H "authorization: Bearer $JWT" "$URL/content-manager/collection-types/api::category.category?pageSize=100" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s).results||[];process.stdout.write(String(r.filter(x=>x.slug==='staging-rehearsal-marker').length))})")
expect "the deleted record is back, read through the application" 1 "$MARKER"
expect "storefront catalogue read" 200 "$(code -H "authorization: Bearer $TOKEN" "$URL/api/storefront/catalog")"
expect "the uploaded image survived the container replacement" 200 "$(code "$URL$UPLOAD_PATH")"

say "Memory under a short burst of requests"
for _ in $(seq 1 150); do curl -s -o /dev/null -m 20 -H "authorization: Bearer $TOKEN" "$URL/api/storefront/catalog" || true; done
ok "memory after 150 catalogue requests: $(memory) (limit $CMS_MEMORY)"
expect "never killed for memory" false "$(docker inspect -f '{{.State.OOMKilled}}' "$CMS")"
expect "container health check" healthy "$(for _ in $(seq 1 60); do s=$(docker inspect -f '{{.State.Health.Status}}' "$CMS"); [ "$s" != starting ] && break; sleep 2; done; echo "$s")"
expect "database connections held by the CMS role are within its limit of 20" yes "$([ "$(sql "select count(*) from pg_stat_activity where usename = 'store_cms'")" -le 20 ] && echo yes || echo no)"

say "Without a volume, uploads do not survive (why production uses a bucket)"
docker rm -f "$CMS" >/dev/null
docker run -d --name "$CMS" --network "$NET" -p "127.0.0.1:$CMS_PORT:1337" --memory "$CMS_MEMORY" --cpus "$CMS_CPUS" --env-file "$WORK/cms.env" "$IMAGE" >/dev/null
wait_ready
expect "the same image on a container with no volume" 404 "$(code "$URL$UPLOAD_PATH")"

printf '\nREHEARSAL PASSED  image=%sMB  memory-limit=%s  cpus=%s  postgres=%s\n' "$SIZE_MB" "$CMS_MEMORY" "$CMS_CPUS" "$(sql 'show server_version')"
