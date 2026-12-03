-- 056: Quittung trả lương tiền mặt (Barauszahlung Lohn) cho nhân viên (người dùng yêu cầu 03.12.2026).
-- Mỗi Quittung: số LQ-YYYY-###, nhân viên, tháng lương, ngày trả, số tiền; có thể tự ghi vào Kassenbuch
-- (Ausgabe, channel 'lohn', Konto 1755 Lohn- und Gehaltsverrechnung, SKR03). Không dùng DROP để chạy lại an toàn.

create table if not exists public.nh_wage_receipts (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.nh_restaurants(id) on delete restrict,
  employee_id uuid not null references public.nh_employees(id) on delete restrict,
  receipt_no text not null,
  lohn_period text not null check (lohn_period ~ '^\d{4}-\d{2}$'),
  paid_on date not null,
  amount numeric(12,2) not null check (amount > 0),
  note text,
  cash_move_id uuid references public.nh_cash_moves(id) on delete set null,
  doc_path text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (restaurant_id, receipt_no)
);
create index if not exists nh_wage_receipts_rest on public.nh_wage_receipts(restaurant_id, paid_on);

alter table public.nh_wage_receipts enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'nh_wage_receipts' and policyname = 'nh_wr_sel') then
    create policy nh_wr_sel on public.nh_wage_receipts for select to authenticated using (public.nh_can_manage(restaurant_id));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'nh_wage_receipts' and policyname = 'nh_wr_ins') then
    create policy nh_wr_ins on public.nh_wage_receipts for insert to authenticated with check (public.nh_can_manage(restaurant_id));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'nh_wage_receipts' and policyname = 'nh_wr_del') then
    create policy nh_wr_del on public.nh_wage_receipts for delete to authenticated using (public.nh_can_manage(restaurant_id));
  end if;
  if not exists (select 1 from pg_policies where tablename = 'nh_wage_receipts' and policyname = 'nh_wr_upd') then
    create policy nh_wr_upd on public.nh_wage_receipts for update to authenticated using (public.nh_can_manage(restaurant_id)) with check (public.nh_can_manage(restaurant_id));
  end if;
end $$;
grant select, insert, update, delete on public.nh_wage_receipts to authenticated;

-- Tạo Quittung (atomar): số mới, kiểm tra tồn quỹ, ghi Kassenbuch nếu chọn
create or replace function public.nh_wage_receipt_add(p_rid uuid, p_emp uuid, p_period text, p_paid_on date, p_amount numeric,
  p_note text, p_kassenbuch boolean, p_konto text default '1755') returns public.nh_wage_receipts
language plpgsql security invoker set search_path = public as $$
declare e record; n int; no text; mv uuid; bal numeric; lowest numeric; rec public.nh_wage_receipts; txt text;
begin
  if not public.nh_can_manage(p_rid) then raise exception 'NH_WR_ROLE: Keine Berechtigung'; end if;
  select * into e from public.nh_employees where id = p_emp and restaurant_id = p_rid;
  if e.id is null then raise exception 'NH_WR_EMP: Mitarbeiter nicht gefunden'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'NH_WR_AMOUNT: Betrag muss größer als 0 sein'; end if;
  if p_paid_on is null or p_paid_on > current_date then raise exception 'NH_WR_DATE: Auszahlungsdatum angeben (nicht in der Zukunft)'; end if;
  if p_period !~ '^\d{4}-\d{2}$' then raise exception 'NH_WR_PERIOD'; end if;
  perform pg_advisory_xact_lock(hashtext('nh-wr-' || p_rid::text));
  select coalesce(max(substring(receipt_no from '(\d+)$')::int), 0) + 1 into n from public.nh_wage_receipts where restaurant_id = p_rid and receipt_no like 'LQ-' || to_char(p_paid_on, 'YYYY') || '-%';
  no := 'LQ-' || to_char(p_paid_on, 'YYYY') || '-' || lpad(n::text, 3, '0');
  if p_kassenbuch then
    if public.nh_is_locked(p_rid, to_char(p_paid_on, 'YYYY-MM')) then raise exception 'NH_WR_LOCKED: Monat % ist abgeschlossen', to_char(p_paid_on, 'MM/YYYY'); end if;
    -- Kassenbestand am Auszahlungstag und an allen späteren Tagen darf nicht negativ werden
    select k.saldo into bal from public.nh_kassenbuch k where k.restaurant_id = p_rid and k.entry_date <= p_paid_on order by k.entry_date desc, k.nr desc limit 1;
    if bal is null then select coalesce(opening_cash, 0) into bal from public.nh_restaurants where id = p_rid; end if;
    select min(k.saldo) into lowest from public.nh_kassenbuch k where k.restaurant_id = p_rid and k.entry_date > p_paid_on;
    if least(bal, coalesce(lowest, bal)) - p_amount < 0 then
      raise exception 'NH_WR_CASH: Kassenbestand reicht nicht (Bestand % €)', to_char(least(bal, coalesce(lowest, bal)), 'FM999G999G990D00');
    end if;
    txt := 'Lohn bar ' || substr(p_period, 6, 2) || '/' || substr(p_period, 1, 4) || ' – ' || btrim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')) || ' – ' || no;
    insert into public.nh_cash_moves(restaurant_id, move_date, period, type, amount, description, channel, konto)
    values (p_rid, p_paid_on, to_char(p_paid_on, 'YYYY-MM'), 'sonstige_ausgabe', round(p_amount, 2), txt, 'lohn', nullif(btrim(coalesce(p_konto, '')), ''))
    returning id into mv;
  end if;
  insert into public.nh_wage_receipts(restaurant_id, employee_id, receipt_no, lohn_period, paid_on, amount, note, cash_move_id)
  values (p_rid, p_emp, no, p_period, p_paid_on, round(p_amount, 2), nullif(btrim(coalesce(p_note, '')), ''), mv)
  returning * into rec;
  return rec;
end $$;

-- Xoá Quittung viết nhầm: xoá cả dòng Kassenbuch, trừ khi tháng đã khoá sổ
create or replace function public.nh_wage_receipt_del(p_id uuid) returns void
language plpgsql security invoker set search_path = public as $$
declare w record; m record;
begin
  select * into w from public.nh_wage_receipts where id = p_id;
  if w.id is null then raise exception 'NH_WR_NOTFOUND'; end if;
  if not public.nh_can_manage(w.restaurant_id) then raise exception 'NH_WR_ROLE: Keine Berechtigung'; end if;
  if w.cash_move_id is not null then
    select * into m from public.nh_cash_moves where id = w.cash_move_id;
    if m.id is not null and public.nh_is_locked(m.restaurant_id, m.period) then raise exception 'NH_WR_LOCKED: Monat % ist abgeschlossen', m.period; end if;
  end if;
  delete from public.nh_wage_receipts where id = p_id;
  if w.cash_move_id is not null then delete from public.nh_cash_moves where id = w.cash_move_id; end if;
  if w.doc_path is not null then delete from public.nh_employee_docs where path = w.doc_path and employee_id = w.employee_id; end if;
end $$;

grant execute on function public.nh_wage_receipt_add(uuid, uuid, text, date, numeric, text, boolean, text) to authenticated;
grant execute on function public.nh_wage_receipt_del(uuid) to authenticated;

notify pgrst, 'reload schema';
