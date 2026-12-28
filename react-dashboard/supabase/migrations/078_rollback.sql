begin;

-- =====================================================================
-- 078_rollback.sql   Removes what 078_supervisor_names_and_list.sql added.
-- * Revert the screens first: the admin list needs supervisor_admin_unsent().
-- * Invoices, submissions, supervisors and accounts are not touched.  The only data dropped is
--   the count of the last 24 hours' name lookups.
-- * Run this before 077_rollback.sql, if 077 goes too.
-- ONE transaction.
-- =====================================================================

do $$
begin
  if to_regclass('public.supervisor_name_lookups') is null then
    raise exception 'STOP: 078 is not installed.';
  end if;
end $$;
drop function public.supervisor_portal_driver_name(uuid, text);
drop function private.portal_invoice_holder(uuid);
drop function public.supervisor_admin_unsent();
drop table public.supervisor_name_lookups;
alter table public.supervisor_portal_settings drop column name_lookups_per_day;
notify pgrst, 'reload schema';
commit;
