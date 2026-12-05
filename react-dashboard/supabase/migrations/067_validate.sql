begin;

-- =====================================================================
-- 067_validate.sql   (step 2 of 2)
-- Run ONLY after every invoice has a valid status (067_verify.sql query 3
-- shows nothing).  Postgres then checks every existing row once, and the
-- rule from step 1 covers the whole table.
--
-- If any invoice still has no status (or a value that is not one of the
-- three), this stops with a message and changes nothing.
-- Changes no data.  ONE transaction.
-- =====================================================================

do $$
declare
  v_bad bigint;
begin
  if not exists (select 1 from pg_constraint
                 where conrelid = 'public.fuel_invoice_records'::regclass
                   and conname = 'fuel_invoice_records_status_required') then
    raise exception 'STOP: run 067_invoice_status_required.sql first.';
  end if;

  select count(*) into v_bad
  from public.fuel_invoice_records
  where status is null or status not in ('Added', 'Being Processed', 'Not Required');

  if v_bad > 0 then
    raise exception 'STOP: % invoice(s) still have no valid status. Fix them on the Invoices page (Status filter: "No status"), then run this again.', v_bad;
  end if;
end $$;

alter table public.fuel_invoice_records validate constraint fuel_invoice_records_status_required;

commit;
