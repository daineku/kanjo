-- LAPFIRE Parts — database provisioning for ONE environment (staging or production).
--
-- Run ONCE, as the database owner, in a database that belongs to the store
-- alone. Never run it in a database another application uses.
--
--   psql "<owner connection string>" \
--     -v cms_password="'<generated password>'" \
--     -f cms/deploy/provision-database.sql
--
-- (In the Supabase SQL editor: replace :cms_password with the quoted password
-- and run the file. Generate the password; do not reuse one.)
--
-- What it sets up:
--
--   role  store_cms   the ONLY credential the CMS is given. It can log in and
--                     owns the `store` schema — Strapi creates and alters its
--                     own tables there at boot — and nothing else: no
--                     superuser, no role or database creation, no replication,
--                     no row-level-security bypass, nothing in `public`.
--   schema store      every store table. Set DATABASE_SCHEMA=store.
--
-- Running it twice is safe: it re-applies the same privileges and resets the
-- password to the one supplied.

\set ON_ERROR_STOP on

select format('create role store_cms login password %L', :cms_password)
where not exists (select 1 from pg_roles where rolname = 'store_cms') \gexec

alter role store_cms with login nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 20 password :cms_password;

-- A hosted owner role (Supabase's `postgres`) is not a superuser; it must be a
-- member of a role to create a schema owned by it.
grant store_cms to current_user;

create schema if not exists store authorization store_cms;
alter schema store owner to store_cms;

-- Only the CMS role enters the schema. In particular the roles a hosted
-- platform exposes over its public REST API get nothing.
revoke all on schema store from public;
grant usage, create on schema store to store_cms;

-- Nothing of the store's may land in `public`, by default or by mistake.
revoke create on schema public from store_cms;
select format('revoke all on schema store from %I', rolname)
from pg_roles where rolname in ('anon', 'authenticated') \gexec

select format('grant connect on database %I to store_cms', current_database()) \gexec

alter role store_cms set search_path = store;
-- A stuck request must not hold stock rows locked indefinitely.
alter role store_cms set statement_timeout = '60s';
alter role store_cms set idle_in_transaction_session_timeout = '60s';
