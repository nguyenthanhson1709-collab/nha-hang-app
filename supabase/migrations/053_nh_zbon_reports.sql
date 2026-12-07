-- Z tổng (Z-Bericht nhiều ngày / cả tháng): chỉ lưu vào thư mục Z-Bon để đối chiếu, KHÔNG vào Kassenbuch (chủ quán 03.12.2026).
create table if not exists public.nh_zbon_reports (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.nh_restaurants(id) on delete restrict,
  period text not null check (period ~ '^\d{4}-\d{2}$'),
  date_from date,
  date_to date,
  z_no text,
  gross7 numeric(12,2) not null default 0, gross19 numeric(12,2) not null default 0, gross0 numeric(12,2) not null default 0,
  total numeric(12,2) not null default 0,
  cash_pos numeric(12,2) not null default 0, card_pos numeric(12,2) not null default 0, tip numeric(12,2) not null default 0,
  data jsonb not null default '{}',
  files text[] not null default '{}',
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists nh_zbon_reports_rid on public.nh_zbon_reports(restaurant_id, period);
alter table public.nh_zbon_reports enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where policyname = 'nh_zr_sel') then
    create policy nh_zr_sel on public.nh_zbon_reports for select to authenticated using (public.nh_can_manage(restaurant_id));
    create policy nh_zr_ins on public.nh_zbon_reports for insert to authenticated with check (public.nh_can_manage(restaurant_id));
    create policy nh_zr_del on public.nh_zbon_reports for delete to authenticated using (public.nh_can_manage(restaurant_id));
  end if;
end $$;
grant select, insert, delete on public.nh_zbon_reports to authenticated;

notify pgrst, 'reload schema';
