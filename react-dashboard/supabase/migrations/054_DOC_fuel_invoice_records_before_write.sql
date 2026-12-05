-- ============================================================
-- DOCUMENTATION ONLY. DO NOT RUN.
--
-- This is a copy of the trigger function that is live on the database
-- for public.fuel_invoice_records. It was read on 5 Dec 2026 with
-- pg_get_functiondef (query A2) and is copied here unchanged, so the repo
-- shows what fills DA Name.
--
-- It is already on the database. Running this file would only recreate
-- the same function, so there is no reason to run it.
--
-- Why "054": the code refers to a migration 054 (the invoices unique key
-- and the required data source / invoice number / date checks), and 055
-- already disables and re-enables this trigger. The 054 file itself was
-- never added to the repo. This file covers only the trigger, not the
-- rest of 054.
--
-- What it does, before every insert or update of an invoice row:
--   * trims data_source and invoice_number, and turns '' into null
--     (null then fails the required-field checks);
--   * DA Name: empty NID -> null; NID found in fuel_invoice_da_directory
--     -> that person's English name; NID not found -> 'N/A'.
--   It does NOT touch updated_at (the Invoices page sends updated_at
--   itself when it edits a saved row).
-- ============================================================

CREATE OR REPLACE FUNCTION private.fuel_invoice_records_before_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  new.data_source    := nullif(btrim(new.data_source), '');
  new.invoice_number := nullif(btrim(new.invoice_number), '');

  if nullif(btrim(new.nid), '') is null then
    new.da_name := null;
  else
    new.da_name := coalesce(
      (select d.english_name
         from public.fuel_invoice_da_directory d
        where d.national_id = btrim(new.nid)),
      'N/A');
  end if;

  return new;
end;
$function$;

-- The trigger itself (name and state from A2: fuel_invoice_records_before_write,
-- enabled). A2 does not show its timing; "before insert or update ... for each
-- row" is what the function needs and what the test stub uses. Not confirmed
-- from the database.
--
-- create trigger fuel_invoice_records_before_write
--   before insert or update on public.fuel_invoice_records
--   for each row execute function private.fuel_invoice_records_before_write();
