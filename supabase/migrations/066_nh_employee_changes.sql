-- Thay đổi hợp đồng nhân viên (giờ/ngày, ngày/tuần, giờ/tuần, lương, phép năm) sửa từ bảng Lịch làm nhân viên.
-- valid_from = ngày bắt đầu áp dụng (ngày 1 của tháng sửa), dùng để làm Nachtrag zum Arbeitsvertrag.
-- Hồ sơ nhân viên luôn giữ giá trị mới nhất; tháng trước valid_from dùng old_value.
create table if not exists public.nh_employee_changes (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.nh_restaurants(id) on delete cascade,
  employee_id uuid not null references public.nh_employees(id) on delete cascade,
  field text not null check (field in ('daily_hours', 'work_days', 'weekly_hours', 'gross_monthly', 'hourly_wage', 'vacation_year')),
  old_value numeric,
  new_value numeric,
  valid_from date not null,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  unique (employee_id, field, valid_from)
);
create index if not exists nh_employee_changes_emp on public.nh_employee_changes(employee_id, valid_from);
alter table public.nh_employee_changes enable row level security;
grant select, insert, update, delete on public.nh_employee_changes to authenticated;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'nh_employee_changes' and policyname = 'nh_employee_changes_all') then
    create policy nh_employee_changes_all on public.nh_employee_changes for all to authenticated
      using (public.nh_can_manage(restaurant_id)) with check (public.nh_can_manage(restaurant_id));
  end if;
end $$;
