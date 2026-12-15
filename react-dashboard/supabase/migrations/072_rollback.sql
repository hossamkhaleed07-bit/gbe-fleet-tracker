begin;

-- =====================================================================
-- 072_rollback.sql   Removes what 072_da_directory_edit.sql added.
--
-- * The names added or changed through the page STAY in fuel_invoice_da_directory, and the
--   invoices keep the names they got.  The functions, the change log and the unique index
--   072 created on national_id go (a key the table had before 072 stays).
-- * If the log already has rows, this STOPS (the record of who changed what would be lost).
--   Export it first (072_verify.sql, query 3), uncomment the set_config line and run again.
-- ONE transaction.
-- =====================================================================

-- select set_config('da_directory.drop_history', 'yes', true);

do $$
begin
  if to_regclass('public.fuel_invoice_da_directory_history') is null then
    raise exception 'STOP: 072 is not installed (fuel_invoice_da_directory_history not found).';
  end if;
  if coalesce(current_setting('da_directory.drop_history', true), '') <> 'yes'
     and exists (select 1 from public.fuel_invoice_da_directory_history) then
    raise exception 'STOP: the change log has rows. Export it first, then see the top of this file.';
  end if;
end $$;

drop function if exists public.da_directory_import(jsonb, text);
drop function if exists public.da_directory_save(text, text, text, text, jsonb);
drop function if exists public.da_directory_rules();
drop function if exists private.da_directory_apply(text, text, text, text, text, uuid, text, jsonb);
drop function if exists private.da_directory_partner_ids(text, jsonb, text, text, uuid, text);
drop function if exists private.da_directory_arabic_required();
drop index if exists public.fuel_invoice_da_directory_national_id_uniq;
drop table if exists public.fuel_invoice_da_directory_history;
drop function if exists private.da_directory_append_only();

notify pgrst, 'reload schema';

commit;
