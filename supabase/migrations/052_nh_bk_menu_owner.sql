-- Ảnh thực đơn: chỉ chủ (và người phụ trách quán) được tải lên / xoá; nhân viên PIN chỉ xem (chủ quán 02.12.2026).
-- Không dùng DROP: thu hẹp policy và hàm cũ.
create or replace function public.nh_bk_set_menu(p_id uuid, p_files text[])
returns text[] language plpgsql volatile security definer set search_path = public as $$
declare b public.nh_bk_bookings; f text[];
begin
  select * into b from public.nh_bk_bookings where id = p_id for update;
  if not found then raise exception 'notfound' using errcode = 'P0001'; end if;
  if not public.nh_bk_manage(b.restaurant_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  select coalesce(array_agg(x order by o), '{}') into f
    from unnest(coalesce(p_files, '{}')) with ordinality u(x, o)
    where x like b.restaurant_id::text || '/' || b.id::text || '/%';
  update public.nh_bk_bookings set menu_files = f where id = p_id;
  return f;
end $$;

alter policy nh_bk_menu_ins on storage.objects
  with check (bucket_id = 'nh-bk-menus' and public.nh_bk_manage(((storage.foldername(name))[1])::uuid));
alter policy nh_bk_menu_del on storage.objects
  using (bucket_id = 'nh-bk-menus' and public.nh_bk_manage(((storage.foldername(name))[1])::uuid));

notify pgrst, 'reload schema';
