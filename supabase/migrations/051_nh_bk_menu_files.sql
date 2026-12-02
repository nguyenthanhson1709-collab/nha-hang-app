-- Ảnh thực đơn cho từng đơn đặt bàn (người dùng yêu cầu 02.12.2026): nhân viên và chủ tải ảnh/PDF thực đơn khách đã chọn lên đơn.
-- File nằm ở kho riêng tư nh-bk-menus, đường dẫn <restaurant_id>/<booking_id>/<tên file>.
alter table public.nh_bk_bookings add column if not exists menu_files text[] not null default '{}';

create or replace function public.nh_bk_set_menu(p_id uuid, p_files text[])
returns text[] language plpgsql volatile security definer set search_path = public as $$
declare b public.nh_bk_bookings; f text[];
begin
  select * into b from public.nh_bk_bookings where id = p_id for update;
  if not found then raise exception 'notfound' using errcode = 'P0001'; end if;
  if not public.nh_bk_access(b.restaurant_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  select coalesce(array_agg(x order by o), '{}') into f
    from unnest(coalesce(p_files, '{}')) with ordinality u(x, o)
    where x like b.restaurant_id::text || '/' || b.id::text || '/%';
  update public.nh_bk_bookings set menu_files = f where id = p_id;
  return f;
end $$;
revoke execute on function public.nh_bk_set_menu(uuid, text[]) from public, anon;
grant execute on function public.nh_bk_set_menu(uuid, text[]) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('nh-bk-menus', 'nh-bk-menus', false, 15728640)
on conflict (id) do nothing;

do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'nh_bk_menu_sel') then
    create policy nh_bk_menu_sel on storage.objects for select to authenticated
      using (bucket_id = 'nh-bk-menus' and public.nh_bk_access(((storage.foldername(name))[1])::uuid));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'nh_bk_menu_ins') then
    create policy nh_bk_menu_ins on storage.objects for insert to authenticated
      with check (bucket_id = 'nh-bk-menus' and public.nh_bk_access(((storage.foldername(name))[1])::uuid));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'nh_bk_menu_del') then
    create policy nh_bk_menu_del on storage.objects for delete to authenticated
      using (bucket_id = 'nh-bk-menus' and public.nh_bk_access(((storage.foldername(name))[1])::uuid));
  end if;
end $$;

notify pgrst, 'reload schema';
