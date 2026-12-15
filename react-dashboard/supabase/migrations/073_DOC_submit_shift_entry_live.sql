-- =====================================================================
-- 073_DOC_submit_shift_entry_live.sql   DOCUMENTATION ONLY.  Do not run.
--
-- public.submit_shift_entry exactly as it is on the live database on 15 Dec 2026
-- (pg_get_functiondef, check 9), before 073.  It was changed outside the repo after
-- 028: no duplicate check (shift_entry_exists does not exist live), and an inactive
-- driver is refused like in 037.  Fingerprint 2e2b1d81256487b79ab2ef4b4c5f25fb.
--
-- 073 rewrites it from this body; the tests install it as the starting point;
-- 073_rollback.sql puts it back.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.submit_shift_entry(p_identity_number text, p_full_name text, p_vehicle_plate text, p_station_name text DEFAULT NULL::text, p_shift_type text DEFAULT 'start'::text, p_odo_reading numeric DEFAULT NULL::numeric, p_odo_photo_url text DEFAULT NULL::text, p_condition_video_url text DEFAULT NULL::text, p_ofd_count integer DEFAULT NULL::integer, p_cod_delivered integer DEFAULT NULL::integer, p_ppd_delivered integer DEFAULT NULL::integer, p_picked_up integer DEFAULT NULL::integer, p_client_screenshot_url text DEFAULT NULL::text, p_email_address text DEFAULT NULL::text, p_area text DEFAULT NULL::text, p_shift_date date DEFAULT CURRENT_DATE)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid;
  v_driver_active boolean;
begin
  if p_shift_type not in ('start', 'end') then
    raise exception 'invalid shift_type: %', p_shift_type;
  end if;

  if coalesce(trim(p_identity_number), '') = '' then
    raise exception 'identity_number is required';
  end if;

  if coalesce(trim(p_full_name), '') = '' then
    raise exception 'full_name is required';
  end if;

  if coalesce(trim(p_vehicle_plate), '') = '' then
    raise exception 'vehicle_plate is required';
  end if;

  select is_active into v_driver_active
  from public.drivers
  where identity_number = p_identity_number;

  if v_driver_active is not null and v_driver_active = false then
    raise exception 'هذا السائق غير مفعّل حاليًا، تواصل مع الإدارة';
  end if;

  insert into public.shift_entries (
    identity_number, full_name, vehicle_plate, station_name, shift_type,
    odo_reading, odo_photo_url, condition_video_url, ofd_count,
    cod_delivered, ppd_delivered, picked_up, client_screenshot_url,
    email_address, area, shift_date
  ) values (
    p_identity_number, p_full_name, p_vehicle_plate, p_station_name, p_shift_type,
    p_odo_reading, p_odo_photo_url, p_condition_video_url, p_ofd_count,
    p_cod_delivered, p_ppd_delivered, p_picked_up, p_client_screenshot_url,
    p_email_address, p_area, coalesce(p_shift_date, current_date)
  )
  returning id into v_id;

  return v_id;
end;
$function$
;
