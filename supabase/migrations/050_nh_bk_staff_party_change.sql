-- Nhân viên đổi số khách của đơn đã đặt (cùng ngày, cùng giờ) không bị chặn bởi giới hạn giờ cao điểm, không cần chủ ghi đè (người dùng chốt 02.12.2026).
-- Thao tác đơn: như 021 nhưng dùng nh_bk_access / nh_bk_manage
create or replace function public.nh_bk_save_booking(
  p_rid uuid, p_id uuid, p_day date, p_slot time, p_party int, p_name text, p_phone text, p_email text,
  p_note text, p_source text, p_tables text[], p_override boolean default false)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare bid uuid; old public.nh_bk_bookings; oldt text;
begin
  if not public.nh_bk_access(p_rid) then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(p_party, 0) < 1 then raise exception 'party' using errcode = 'P0001'; end if;
  if length(trim(coalesce(p_name,''))) = 0 then raise exception 'name' using errcode = 'P0001'; end if;
  if p_id is not null then
    select * into old from public.nh_bk_bookings where id = p_id for update;
    if old.id is not null and old.restaurant_id <> p_rid then raise exception 'forbidden' using errcode = '42501'; end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('nh-bk-' || p_rid::text || '-' || p_day::text));
  if (old.id is null or old.status in ('pending','confirmed','seated'))
     and not (old.id is not null and old.day = p_day and old.slot = p_slot)
     and exists (select 1 from public.nh_bk_peak_violations(p_rid, p_day, p_slot, p_party, p_id)) then
    if not (coalesce(p_override, false) and public.nh_bk_manage(p_rid)) then
      raise exception 'full' using errcode = 'P0001';
    end if;
  end if;

  if old.id is null then
    insert into public.nh_bk_bookings (id, restaurant_id, code, day, slot, party, name, phone, email, note, status, source, created_by, created_by_name)
    values (coalesce(p_id, gen_random_uuid()), p_rid, public.nh_bk_new_code(), p_day, p_slot, p_party, trim(p_name),
            nullif(trim(coalesce(p_phone,'')),''), nullif(lower(trim(coalesce(p_email,''))),''), nullif(trim(coalesce(p_note,'')),''),
            'confirmed', case when p_source in ('phone','walkin') then p_source else 'phone' end, auth.uid(), public.nh_bk_my_name())
    returning id into bid;
  else
    update public.nh_bk_bookings set day = p_day, slot = p_slot, party = p_party, name = trim(p_name),
      phone = nullif(trim(coalesce(p_phone,'')),''), email = nullif(lower(trim(coalesce(p_email,''))),''),
      note = nullif(trim(coalesce(p_note,'')),''),
      source = case when old.source = 'online' then 'online' when p_source in ('phone','walkin') then p_source else old.source end
    where id = p_id;
    bid := p_id;
  end if;

  if p_tables is not null then
    oldt := public.nh_bk_table_list(bid);
    if oldt is not null then delete from public.nh_bk_booking_tables where booking_id = bid; end if;
    insert into public.nh_bk_booking_tables (booking_id, restaurant_id, table_id)
      select bid, p_rid, t from unnest(p_tables) t
      where exists (select 1 from public.nh_bk_tables x where x.restaurant_id = p_rid and x.id = t)
      on conflict do nothing;
    perform public.nh_bk_log_add(bid, 'tables', oldt, public.nh_bk_table_list(bid));
  end if;
  return bid;
end $$;


notify pgrst, 'reload schema';
