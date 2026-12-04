-- Emula o essencial do ambiente Supabase num PostgreSQL local, para testes.
-- (papéis, schema auth, auth.uid() e os privilégios padrão PERMISSIVOS que o
-- Supabase concede a anon/authenticated — para provar que a migração os fecha.)
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login password 'authenticator' noinherit; end if;
end $$;
grant anon, authenticated, service_role to authenticator;
create schema if not exists extensions;
create schema if not exists auth;
grant usage on schema extensions, auth, public to anon, authenticated, service_role;
create table if not exists auth.users (id uuid primary key, email text unique, password text);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(coalesce(current_setting('request.jwt.claims', true), '{}')::json->>'sub', '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Padrões do Supabase: tudo em public é concedido a anon/authenticated/service_role
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
