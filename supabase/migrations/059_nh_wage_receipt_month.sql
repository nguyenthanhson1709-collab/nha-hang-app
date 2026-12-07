-- 059: Quittung trả lương: không chặn khi tồn quỹ không đủ (người dùng chốt 06.12.2026: "vẫn cho phép âm, vì đã chốt sổ đâu").
-- App chỉ cảnh báo; tháng đã khoá Kassenbuch vẫn bị chặn. Chạy lại an toàn, không DROP.
create or replace function public.nh_wage_receipt_add(p_rid uuid, p_emp uuid, p_period text, p_paid_on date, p_amount numeric,
  p_note text, p_kassenbuch boolean, p_konto text default '1755') returns public.nh_wage_receipts
language plpgsql security invoker set search_path = public as $$
declare e record; n int; no text; mv uuid; rec public.nh_wage_receipts; txt text;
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

notify pgrst, 'reload schema';
