begin;

-- =====================================================================
-- 080_rollback.sql   Removes what 080_supervisor_changed_after_approval.sql added: three functions.
-- Revert the screens first: they need these functions.  No data is dropped.
-- Run before 077_rollback.sql, if 077 goes too.  ONE transaction.
-- =====================================================================

do $$
begin
  if to_regprocedure('private.portal_changed_after_approval(uuid)') is null then
    raise exception 'STOP: 080 is not installed.';
  end if;
end $$;

drop function public.supervisor_portal_changed();
drop function public.supervisor_admin_changed();
drop function private.portal_changed_after_approval(uuid);

notify pgrst, 'reload schema';

commit;
