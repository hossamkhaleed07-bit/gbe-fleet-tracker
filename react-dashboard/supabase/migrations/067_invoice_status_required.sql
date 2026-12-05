begin;

-- =====================================================================
-- 067_invoice_status_required.sql   (step 1 of 2)
-- Every invoice in fuel_invoice_records must have a Status, and only one of
-- the three real values:  Added | Being Processed | Not Required.
-- No empty status and no default value.
--
-- The rule is added NOT VALID:
--   * from now on, every NEW invoice and every EDIT of an invoice must have a
--     valid status, or the database refuses it;
--   * the invoices that already have no status stay as they are for now.
--     NOTE: such an old invoice cannot be edited at all (not even another
--     column) until its status is set in the same save.
-- Once the old invoices are fixed, 067_validate.sql (step 2) checks every
-- row and makes the rule cover the whole table.
--
-- Changes no data.  ONE transaction.  Undo: 067_rollback.sql.
-- =====================================================================

do $$
begin
  if to_regclass('public.fuel_invoice_records') is null then
    raise exception 'STOP: public.fuel_invoice_records is missing (044 not run).';
  end if;
  if exists (select 1 from pg_constraint
             where conrelid = 'public.fuel_invoice_records'::regclass
               and conname = 'fuel_invoice_records_status_required') then
    raise exception 'STOP: 067 is already installed (constraint fuel_invoice_records_status_required exists).';
  end if;
end $$;

-- No default: a status is always chosen by a person (or pasted), never assumed.
alter table public.fuel_invoice_records alter column status drop default;

alter table public.fuel_invoice_records
  add constraint fuel_invoice_records_status_required
  check (status is not null and status in ('Added', 'Being Processed', 'Not Required'))
  not valid;

comment on constraint fuel_invoice_records_status_required on public.fuel_invoice_records is
  '067: status is required and must be Added, Being Processed or Not Required. Added NOT VALID; 067_validate.sql validates it once old rows are fixed.';

commit;
