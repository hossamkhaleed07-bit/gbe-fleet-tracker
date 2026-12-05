begin;

-- =====================================================================
-- 067_rollback.sql
-- Removes the "status is required" rule.  Works after step 1 alone or after
-- step 2 (validate).  No invoice changes: every status stays as it is.
-- The column had no default before 067, so none is put back.
--
-- Revert the app change too (the PR): with the rule gone the database would
-- accept an empty status again, but the page would still refuse one, which
-- is harmless.
-- =====================================================================

alter table public.fuel_invoice_records drop constraint if exists fuel_invoice_records_status_required;

commit;
