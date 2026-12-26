-- Hoá đơn đã hoàn tất: mở lại để sửa, GIỮ NGUYÊN số (người dùng chốt 26.12.2026).
-- Số cũ chuyển sang desired_number, invoice_number = null, status = draft; Hoàn tất lại sẽ cấp đúng số đó.
-- Mỗi lần mở lại được ghi vào reopen_log (thời điểm, người, số, trạng thái trước).
alter table public.nh_invoices add column if not exists reopen_log jsonb not null default '[]'::jsonb;

create or replace function public.nh_inv_protect() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.invoice_number is not null and coalesce(current_setting('nh.inv_finalize', true), '') <> '1' then
      raise exception 'Rechnungsnummern werden nur beim Abschließen vergeben';
    end if;
    if new.invoice_number is null and not (new.status = 'draft' or (new.status = 'accepted' and new.doc_type = 'quote')) then
      raise exception 'Entwürfe haben den Status draft';
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.invoice_number is not null then raise exception 'Abgeschlossene Rechnungen können nicht gelöscht werden'; end if;
    return old;
  end if;
  -- UPDATE
  -- Mở lại hoá đơn đã hoàn tất để sửa (chỉ qua RPC nh_inv_reopen, người dùng chốt 26.12.2026)
  if coalesce(current_setting('nh.inv_reopen', true), '') = '1' then
    new.updated_at := now();
    return new;
  end if;
  if old.invoice_number is null and new.invoice_number is not null and coalesce(current_setting('nh.inv_finalize', true), '') <> '1' then
    raise exception 'Rechnungsnummern werden nur beim Abschließen vergeben';
  end if;
  if new.restaurant_id is distinct from old.restaurant_id then raise exception 'restaurant_id ist unveränderlich'; end if;
  if old.invoice_number is not null and (
     new.invoice_number is distinct from old.invoice_number or
     new.doc_type is distinct from old.doc_type or
     new.customer_snapshot is distinct from old.customer_snapshot or
     new.invoice_date is distinct from old.invoice_date or
     new.due_date is distinct from old.due_date or
     new.delivery_type is distinct from old.delivery_type or
     new.delivery_date is distinct from old.delivery_date or
     new.delivery_end is distinct from old.delivery_end or
     new.service_period is distinct from old.service_period or
     new.language is distinct from old.language or
     new.price_mode is distinct from old.price_mode or
     new.intro_text is distinct from old.intro_text or
     new.closing_text is distinct from old.closing_text or
     new.total_net is distinct from old.total_net or
     new.total_tax is distinct from old.total_tax or
     new.total_gross is distinct from old.total_gross or
     new.status = 'draft') then
    raise exception 'Finalisierte Rechnungen können nicht geändert werden';
  end if;
  if new.invoice_number is null and not (new.status = 'draft' or (new.status = 'accepted' and new.doc_type = 'quote')) then
    raise exception 'Entwürfe haben den Status draft';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.nh_inv_protect() from public, anon, authenticated;

create or replace function public.nh_inv_reopen(p_invoice uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.nh_invoices;
begin
  select * into v from public.nh_invoices where id = p_invoice for update;
  if not found then raise exception 'Rechnung nicht gefunden'; end if;
  if not public.nh_can_manage(v.restaurant_id) then raise exception 'Keine Berechtigung'; end if;
  if v.invoice_number is null then return; end if;
  perform set_config('nh.inv_reopen', '1', true);
  update public.nh_invoices set
    desired_number = v.invoice_number, invoice_number = null, status = 'draft', paid_at = null, paid_tx_id = null,
    reopen_log = reopen_log || jsonb_build_object('at', now(), 'by', auth.uid(), 'number', v.invoice_number, 'status', v.status)
  where id = p_invoice;
  perform set_config('nh.inv_reopen', '', true);
end $$;
revoke execute on function public.nh_inv_reopen(uuid) from public, anon;
grant execute on function public.nh_inv_reopen(uuid) to authenticated;
