-- 060: Chi trả Trinkgeld tiền mặt: không chặn khi tồn quỹ không đủ (người dùng chốt 06.12.2026: Kassenbuch được âm khi chưa khoá,
-- app chỉ cảnh báo; giống Quittung lương, migration 059). Tháng đã khoá Kassenbuch vẫn bị trigger chặn. Chạy lại an toàn, không DROP.
create or replace function public.nh_tg_pay(p_line uuid, p_amount bigint, p_date date, p_method text, p_receipt text, p_ref text,
  p_by text, p_remarks text, p_kassenbuch boolean) returns uuid
language plpgsql security invoker set search_path = public as $$
declare l record; s record; paid bigint; due bigint; mv uuid; pid uuid; amt numeric; konto text; txt text;
begin
  select * into l from public.nh_tg_lines where id = p_line;
  if l.id is null then raise exception 'NH_TG_NOTFOUND'; end if;
  select * into s from public.nh_tg_settlements where id = l.settlement_id;
  if not public.nh_can_manage(s.restaurant_id) then raise exception 'NH_TG_ROLE'; end if;
  if s.status not in ('festgeschrieben','teilweise','ausgezahlt') then raise exception 'NH_TG_STATE: Auszahlungen erst nach dem Festschreiben'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'NH_TG_AMOUNT: Betrag muss größer als 0 sein'; end if;
  if p_date is null or p_date > current_date then raise exception 'NH_TG_DATE: Tatsächliches Auszahlungsdatum angeben (nicht in der Zukunft)'; end if;
  -- bereits gezahlt für diese Person in der ganzen Belegkette (Ursprungsbeleg + Korrekturen)
  select coalesce(sum(p.amount_cents), 0) into paid from public.nh_tg_payments p
    join public.nh_tg_lines pl on pl.id = p.line_id
    join public.nh_tg_settlements ps on ps.id = p.settlement_id
   where p.cancelled_at is null
     and (pl.id = l.id or (l.employee_id is not null and pl.employee_id = l.employee_id))
     and coalesce(ps.ref_id, ps.id) = coalesce(s.ref_id, s.id);
  due := l.amount_cents - paid;
  if p_amount > due then raise exception 'NH_TG_OVERPAY: Betrag übersteigt den offenen Betrag (% Cent offen)', greatest(due, 0); end if;
  insert into public.nh_tg_payments(settlement_id, line_id, restaurant_id, employee_id, amount_cents, paid_on, method, receipt_no, booking_ref, paid_by, remarks)
  values (s.id, l.id, s.restaurant_id, l.employee_id, p_amount, p_date, p_method, nullif(btrim(p_receipt),''), nullif(btrim(p_ref),''), nullif(btrim(p_by),''), nullif(btrim(p_remarks),''))
  returning id into pid;
  if p_method = 'bar' and p_kassenbuch then
    amt := p_amount / 100.0;
    select st.konto_trinkgeld into konto from public.nh_tg_settings st where st.restaurant_id = s.restaurant_id;
    txt := 'Trinkgeld-Auszahlung ' || substr(s.period, 6, 2) || '/' || substr(s.period, 1, 4) || ' – ' || btrim(l.first_name || ' ' || l.last_name) || ' – ' || s.beleg_no;
    insert into public.nh_cash_moves(restaurant_id, move_date, period, type, amount, description, channel, konto)
    values (s.restaurant_id, p_date, to_char(p_date, 'YYYY-MM'), 'sonstige_ausgabe', amt, txt, 'trinkgeld', nullif(konto, ''))
    returning id into mv;
    update public.nh_tg_payments set cash_move_id = mv where id = pid;
  end if;
  perform public.nh_tg_refresh_status(s.id);
  return pid;
end $$;

notify pgrst, 'reload schema';
