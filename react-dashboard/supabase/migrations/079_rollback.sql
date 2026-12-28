begin;

-- =====================================================================
-- 079_rollback.sql   Removes what 079_supervisor_month_total.sql added: three functions.
-- Revert the screens first.  No data is dropped.  Run before 077_rollback.sql, if 077 goes too.
-- ONE transaction.
-- =====================================================================

do $$
begin
  if to_regprocedure('private.portal_month_totals(date, uuid)') is null then
    raise exception 'STOP: 079 is not installed.';
  end if;
end $$;

drop function public.supervisor_portal_month(boolean);
drop function public.supervisor_admin_month(date);
drop function private.portal_month_totals(date, uuid);

notify pgrst, 'reload schema';

commit;
