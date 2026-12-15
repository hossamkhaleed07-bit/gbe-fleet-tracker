begin;

-- =====================================================================
-- 073_rollback.sql   Puts back everything 073_security_hardening.sql changed.
--
-- 073 saved, for every change, the statement that undoes it in
-- private.hardening_073_undo.  This runs them newest first:
--   * the form column grants and the two anon policies go;
--   * anon's (and PUBLIC's) table, column and sequence privileges come back;
--   * the dropped / narrowed policies on stations, vehicles and shift-media come back;
--   * EXECUTE on rls_auto_enable comes back to PUBLIC and anon;
--   * the six tables get their authenticated privileges back;
--   * the default privileges of postgres come back;
--   * get_driver_name, submit_shift_entry and submit_reinforcement_request get their
--     exact definitions of before 073; the two helpers go.
-- Rows saved by the form in between stay (with the name from drivers).
-- ONE transaction.  After it, 073 can be run again.
-- =====================================================================

do $$
declare
  r record;
begin
  if to_regclass('private.hardening_073_undo') is null then
    raise exception 'STOP: 073 is not installed (private.hardening_073_undo not found).';
  end if;
  for r in select id, step, undo_sql from private.hardening_073_undo order by id desc loop
    execute r.undo_sql;
  end loop;
end $$;

drop table private.hardening_073_undo;

notify pgrst, 'reload schema';

commit;
