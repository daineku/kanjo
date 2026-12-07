-- LAPFIRE Parts — database provisioning, Supabase SQL Editor path.
--
-- PLAIN SQL: no psql meta-commands, no client-side variables. Paste the whole
-- file into the SQL Editor of the store's OWN Supabase project and run it once.
-- (It also runs unchanged in any other SQL client.) With psql, prefer
-- provision-database.psql.sql, which takes the password from the environment.
--
-- NEVER run it in a project another application uses.
--
-- BEFORE RUNNING — the one manual step:
--
--   1. Generate a password of 24+ characters in a password manager.
--   2. Replace the placeholder in the set_config line below with it (keep the quotes;
--      if the password contains a single quote, generate another).
--   3. Run. Then DELETE the query from the editor without saving it as a
--      snippet: the SQL Editor has no secret input, so the password is in the
--      text you ran. Supabase cannot show or reset a custom role's password
--      from the dashboard; to rotate it, run this file again with a new one.
--
-- The script refuses to run with the placeholder still in place.
--
-- The SQL Editor runs as the project's `postgres` role, which is an
-- administrator but NOT a superuser. This script needs nothing more: it never
-- sets the superuser, replication or bypass-RLS attributes; it creates the
-- role without them and verifies them. It all runs in one transaction — it
-- completes or changes nothing — and is safe to run again.
--
-- Afterwards, in the dashboard: leave `store` OUT of Settings > API > Exposed
-- schemas. The store's tables must never be reachable through the Data API.

begin;
-- Transaction-local: gone at commit, never stored.
select set_config('store.provision_password', 'REPLACE_WITH_GENERATED_PASSWORD', true) is not null as password_received;

-- >>> provision body (identical in both provisioning files; a test enforces it)
do $provision$
declare
  pw text := current_setting('store.provision_password', true);
  admin_role text := current_user;
  attrs record;
  leaked text;
begin
  if pw is null or length(pw) < 24 or pw like '%REPLACE_WITH%' then
    raise exception 'provision: the CMS password is missing, shorter than 24 characters, or still the placeholder. Nothing was changed.';
  end if;

  -- 1. The role. Created with no attribute beyond LOGIN. The handler re-raises
  --    without the statement text, so a failure cannot print the password in
  --    its error context.
  begin
    if not exists (select 1 from pg_roles where rolname = 'store_cms') then
      execute format('create role store_cms login password %L', pw);
    else
      execute format('alter role store_cms with login password %L', pw);
    end if;
  exception when others then
    raise exception 'provision: could not create role store_cms or set its password (%). If the role was created by a different administrator, run this as that administrator, or drop the role first. Nothing was changed.', sqlerrm;
  end;
  alter role store_cms connection limit 20;

  select rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls into attrs
  from pg_roles where rolname = 'store_cms';
  if attrs.rolsuper or attrs.rolcreatedb or attrs.rolcreaterole or attrs.rolreplication or attrs.rolbypassrls then
    raise exception 'provision: role store_cms already exists with elevated attributes (superuser, createdb, createrole, replication or bypassrls). Remove them as a superuser, or drop the role, then run this again. Nothing was changed.';
  end if;
  select string_agg(r.rolname, ', ') into leaked
  from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles c on c.oid = m.member
  where c.rolname = 'store_cms';
  if leaked is not null then
    raise exception 'provision: role store_cms is a member of other roles (%). It must be a member of none. Nothing was changed.', leaked;
  end if;

  -- 2. The schema, owned by the role. Creating a schema for another role needs
  --    membership in it; a managed administrator is not a superuser, so it is
  --    granted for the length of this transaction and removed again below.
  execute format('grant store_cms to %I', admin_role);
  if not exists (select 1 from pg_namespace where nspname = 'store') then
    create schema store authorization store_cms;
  else
    alter schema store owner to store_cms;
  end if;

  -- 3. Only the CMS role enters the schema.
  revoke all on schema store from public;
  grant usage, create on schema store to store_cms;
  for leaked in select rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role') loop
    execute format('revoke all on schema store from %I', leaked);
  end loop;
  execute format('revoke store_cms from %I', admin_role);

  -- 4. Session defaults for the role.
  execute format('grant connect on database %I to store_cms', current_database());
  alter role store_cms set search_path = store;
  -- A stuck request must not hold stock rows locked indefinitely.
  alter role store_cms set statement_timeout = '60s';
  alter role store_cms set idle_in_transaction_session_timeout = '60s';

  -- 5. Verify. Any failure here rolls the whole transaction back.
  if (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'store') <> 'store_cms' then
    raise exception 'provision: schema store is not owned by store_cms.';
  end if;
  if has_schema_privilege('store_cms', 'public', 'CREATE') then
    raise exception 'provision: store_cms can create objects in schema public (CREATE on public is granted to PUBLIC in this database). In a database used by the store alone, run "revoke create on schema public from public;" as its owner, then run this again. Nothing was changed.';
  end if;
  if has_database_privilege('store_cms', current_database(), 'CREATE') then
    raise exception 'provision: store_cms can create schemas in this database. Revoke CREATE on the database from PUBLIC, then run this again. Nothing was changed.';
  end if;
  select string_agg(rolname, ', ') into leaked from pg_roles
  where rolname in ('anon', 'authenticated') and has_schema_privilege(rolname, 'store', 'USAGE');
  if leaked is not null then
    raise exception 'provision: the public API roles (%) can still use schema store.', leaked;
  end if;
  if exists (
    select 1 from pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
    where n.nspname = 'store' and a.grantee = 0
  ) then
    raise exception 'provision: schema store is still granted to PUBLIC.';
  end if;
  select string_agg(distinct n.nspname, ', ') into leaked
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('auth', 'storage', 'vault', 'realtime') and c.relkind in ('r', 'p', 'v', 'm')
    and has_table_privilege('store_cms', c.oid, 'SELECT');
  if leaked is not null then
    raise exception 'provision: store_cms can read tables in the platform schemas (%). It must not.', leaked;
  end if;

  raise notice 'provision: role store_cms and schema store are ready in database "%". Set DATABASE_SCHEMA=store and connect the CMS as store_cms.', current_database();
end
$provision$;
-- <<< provision body

commit;
