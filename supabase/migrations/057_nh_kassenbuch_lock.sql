-- 057: Bỏ "khoá sổ tháng", thay bằng khoá Kassenbuch theo tháng (người dùng yêu cầu 03.12.2026).
-- nh_periods giờ nghĩa là "Kassenbuch tháng này đã khoá". Chủ khoá và mở khoá lại được.
-- Khi khoá: không thêm/sửa/xoá Z-Bon, Bargeld-Bewegung, Kassenzählung của tháng đó, và không thêm/sửa/xoá
-- hoá đơn trả tiền mặt (đã duyệt) trong tháng đó. Hoá đơn thẻ/chuyển khoản và phần không thuộc Kassenbuch vẫn sửa được.
-- Chứng từ không còn bị dời sang tháng mở kế tiếp: kỳ = tháng của ngày chứng từ. Chạy lại an toàn, không DROP.

-- Mở khoá: chỉ chủ (hoặc SQL editor, không có auth.uid())
create or replace function public.nh_no_unlock() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' and (auth.uid() is null or public.nh_is_owner()) then return old; end if;
  raise exception 'NH_LOCKED: Chỉ chủ mới mở khoá được Kassenbuch';
end $$;

do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'nh_periods' and policyname = 'nh_per_del') then
    create policy nh_per_del on public.nh_periods for delete to authenticated using ((select public.nh_is_owner()));
  end if;
end $$;
grant select, insert, delete on public.nh_periods to authenticated;

-- Nhật ký khoá / mở khoá
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'nh_periods_audit') then
    create trigger nh_periods_audit after insert or delete on public.nh_periods
      for each row execute function public.nh_audit_fn();
  end if;
end $$;

create or replace function public.nh_kb_locked_msg(p text) returns text language sql immutable as $$
  select 'NH_LOCKED: Kassenbuch tháng ' || substr(p, 6, 2) || '/' || substr(p, 1, 4) || ' đã khoá – mở khoá trong Kassenbuch rồi thử lại'
$$;

create or replace function public.nh_doc_has_cash(did uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.nh_document_payments where document_id = did and method = 'cash' and amount <> 0)
$$;
revoke execute on function public.nh_doc_has_cash(uuid) from public, anon;
grant execute on function public.nh_doc_has_cash(uuid) to authenticated;

create or replace function public.nh_guard_period() returns trigger
language plpgsql security definer set search_path = public as $$
declare d date; np text; cash boolean;
begin
  if tg_op <> 'DELETE' then
    if tg_table_name = 'nh_documents' then d := new.doc_date;
    elsif tg_table_name = 'nh_zbons' then d := new.z_date;
    elsif tg_table_name = 'nh_cash_moves' then d := new.move_date;
    elsif tg_table_name = 'nh_cash_counts' then d := new.count_date;
    end if;
    np := to_char(d, 'YYYY-MM');
    new.period := np;
  end if;

  if tg_table_name = 'nh_documents' then
    -- Chỉ hoá đơn có trả tiền mặt và đã duyệt mới nằm trong Kassenbuch
    if tg_op = 'DELETE' then
      if old.status = 'reviewed' and public.nh_is_locked(old.restaurant_id, old.period) and public.nh_doc_has_cash(old.id) then
        raise exception '%', public.nh_kb_locked_msg(old.period);
      end if;
      return old;
    end if;
    if tg_op = 'UPDATE' and (new.doc_date, new.period, new.status, new.kind, coalesce(new.is_credit, false), coalesce(new.supplier, ''), coalesce(new.invoice_no, ''))
        is distinct from (old.doc_date, old.period, old.status, old.kind, coalesce(old.is_credit, false), coalesce(old.supplier, ''), coalesce(old.invoice_no, '')) then
      cash := public.nh_doc_has_cash(old.id);
      if cash and old.status = 'reviewed' and public.nh_is_locked(old.restaurant_id, old.period) then
        raise exception '%', public.nh_kb_locked_msg(old.period);
      end if;
      if cash and new.status = 'reviewed' and public.nh_is_locked(new.restaurant_id, np) then
        raise exception '%', public.nh_kb_locked_msg(np);
      end if;
    end if;
    if tg_op = 'UPDATE' then new.updated_by := auth.uid(); new.updated_at := now(); end if;
    return new;
  end if;

  -- Z-Bon, Bargeld-Bewegungen, Kassenzählung: tháng đã khoá thì không đổi gì
  if tg_op in ('UPDATE', 'DELETE') and public.nh_is_locked(old.restaurant_id, old.period) then
    raise exception '%', public.nh_kb_locked_msg(old.period);
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if public.nh_is_locked(new.restaurant_id, np) then
    raise exception '%', public.nh_kb_locked_msg(np);
  end if;
  if tg_table_name = 'nh_zbons' and tg_op = 'UPDATE' then
    new.updated_by := auth.uid(); new.updated_at := now();
  end if;
  return new;
end $$;
revoke execute on function public.nh_guard_period() from public, anon, authenticated;

-- Thanh toán tiền mặt và thuế suất (cột MwSt trong Kassenbuch) của hoá đơn đã duyệt trong tháng đã khoá
create or replace function public.nh_guard_child() returns trigger
language plpgsql security definer set search_path = public as $$
declare did uuid; d record; cash boolean;
begin
  if tg_table_name = 'nh_document_lines' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then did := old.document_id; else did := new.document_id; end if;
  select id, restaurant_id, period, status into d from public.nh_documents where id = did;
  if d.id is not null and d.status = 'reviewed' and public.nh_is_locked(d.restaurant_id, d.period) then
    if tg_table_name = 'nh_document_payments' then
      cash := (tg_op <> 'INSERT' and old.method = 'cash' and old.amount <> 0) or (tg_op <> 'DELETE' and new.method = 'cash' and new.amount <> 0);
      if tg_op = 'UPDATE' and old.method = new.method and old.amount = new.amount then cash := false; end if;
    else
      cash := public.nh_doc_has_cash(did);
    end if;
    if cash then raise exception '%', public.nh_kb_locked_msg(d.period); end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke execute on function public.nh_guard_child() from public, anon, authenticated;

notify pgrst, 'reload schema';
