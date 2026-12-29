-- =====================================================================
-- 081_emergency.sql   Emergency only: the dashboard is locked, or shows a database error, after 081.
--
-- Paste ALL of it in the SQL Editor and run it.  It needs nothing from 081, deletes nothing, and
-- applies at once: roles come from the sign-in token again, exactly as before 081.
-- While it is on, an account that was stopped, or has a temporary password, is limited only by
-- Supabase's own sign-in, as before 081.
-- =====================================================================
create or replace function private.app_role() returns text
language sql stable
as $$
  select coalesce((select auth.jwt()) -> 'app_metadata' ->> 'role', '')
$$;

do $$ begin
  if to_regprocedure('public.my_account()') is not null then      -- no open page is signed out by mistake
    execute 'create or replace function public.my_account() returns jsonb language sql stable set search_path = '''' as ''select ''''{"state": "ok"}''''::jsonb''';
  end if;
end $$;

select 'app_role is the old version again' as what, not prosecdef and md5(btrim(regexp_replace(prosrc, '\s+', ' ', 'g'))) = 'a689efce2f27228ee83a084e6db46212' as ok
from pg_proc where oid = 'private.app_role()'::regprocedure;
