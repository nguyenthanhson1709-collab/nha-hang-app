-- 058: Nhóm mặt hàng do người dùng gom (05.12.2026): cùng một loại hàng nhưng mỗi nhà cung cấp viết tên khác nhau.
-- members = khoá tên hàng đã chuẩn hoá (itemKey trong Reports.tsx). Dùng chung cả chuỗi. Chạy lại an toàn, không DROP.
create table if not exists public.nh_item_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  members text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists nh_item_groups_name on public.nh_item_groups (lower(name));
alter table public.nh_item_groups enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'nh_item_groups' and policyname = 'nh_ig_sel') then
    create policy nh_ig_sel on public.nh_item_groups for select to authenticated using (public.nh_any_member());
    create policy nh_ig_ins on public.nh_item_groups for insert to authenticated with check (public.nh_any_manager());
    create policy nh_ig_upd on public.nh_item_groups for update to authenticated using (public.nh_any_manager()) with check (public.nh_any_manager());
    create policy nh_ig_del on public.nh_item_groups for delete to authenticated using (public.nh_any_manager());
  end if;
end $$;
grant select, insert, update, delete on public.nh_item_groups to authenticated;
notify pgrst, 'reload schema';
