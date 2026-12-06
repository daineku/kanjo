-- LAPFIRE Parts — database provisioning, psql path.
--
-- THIS FILE IS A psql SCRIPT, NOT PLAIN SQL. It uses psql meta-commands
-- (\getenv, \if) and will not run in the Supabase SQL Editor or any other
-- client. For the SQL Editor use provision-database.supabase.sql instead.
--
-- Run ONCE per environment, as the database's administrator, in a database
-- that belongs to the store alone. Never in a database another application
-- uses.
--
--   STORE_CMS_PASSWORD='<generated, 24+ characters>' \
--   psql "<administrator connection string>" -f cms/deploy/provision-database.psql.sql
--
-- The password is read from the ENVIRONMENT, never from the command line, so
-- it does not appear in the process list or in shell history when it is
-- exported from a password manager. Needs psql 15 or newer (\getenv). Nothing
-- this script prints contains the password. (A server configured with
-- log_statement = 'all' records every statement, this one included; that is a
-- property of the server, not of this script.)
--
-- What it sets up, and verifies before it commits:
--
--   role  store_cms   the ONLY credential the CMS is given. Login, and owner of
--                     the `store` schema. Not a superuser; cannot create
--                     databases or roles, replicate, or bypass row security;
--                     member of no other role; cannot create in `public`.
--   schema store      every store table. Set DATABASE_SCHEMA=store.
--
-- It works as an ordinary PostgreSQL superuser AND as a managed service's
-- administrator (Supabase's `postgres`, which is not a superuser): it never
-- tries to SET the superuser, replication or bypass-RLS attributes — only a
-- superuser may — it creates the role without them and then CHECKS them.
--
-- Everything runs in one transaction: it either completes or changes nothing.
-- Running it again is safe; it re-applies the same state and sets the
-- password to the one supplied.

\set ON_ERROR_STOP on
\set QUIET on
\getenv cms_password STORE_CMS_PASSWORD
\if :{?cms_password}
\else
  \echo 'provision: STORE_CMS_PASSWORD is not set in the environment. Nothing was changed.'
  \quit
\endif

begin;
-- Transaction-local: gone at commit, never stored.
select set_config('store.provision_password', :'cms_password', true) is not null as password_received;
\unset cms_password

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
\echo 'provision: committed.'
