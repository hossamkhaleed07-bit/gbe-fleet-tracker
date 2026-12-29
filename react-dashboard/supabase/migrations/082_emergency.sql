-- =====================================================================
-- 082_emergency.sql   Emergency only: the dashboard is locked, or shows a database error, after 082.
--
-- Paste ALL of it in the SQL Editor and run it.  It deletes nothing and applies at once: 082
-- answers "no" to everything, without reading any table, so the old roles work exactly as before
-- 082.  Until it is turned on again, checklist ("Custom access") accounts see no data.
-- If the dashboard is still locked after this, run the emergency block of 081 too.
-- =====================================================================
do $$ begin
  if to_regprocedure('private.can_any(text[],text)') is null then raise exception 'STOP: 082 is not installed. Use the emergency block of 081.'; end if;
end $$;
create or replace function private.can_any(p_modules text[], p_level text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.can(p_module text, p_level text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.can_driver(p_identity text) returns boolean language sql immutable set search_path = '' as $$ select false $$;
create or replace function private.my_scope() returns text language sql immutable set search_path = '' as $$ select ''::text $$;
create or replace function private.not_custom() returns boolean language sql stable set search_path = '' as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') <> 'custom'
$$;
create or replace function public.my_account() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('state', private.account_gate(auth.uid(), auth.jwt() -> 'app_metadata' ->> 'role', auth.jwt() -> 'app_metadata' ->> 'project', auth.jwt() ->> 'session_id'))
$$;

select '082 is switched off' as what, count(*) = 5 as ok from pg_proc
where oid in ('private.can_any(text[],text)'::regprocedure, 'private.can(text,text)'::regprocedure, 'private.can_driver(text)'::regprocedure, 'private.my_scope()'::regprocedure, 'private.not_custom()'::regprocedure)
  and prosrc !~ 'app_role|public\.';
