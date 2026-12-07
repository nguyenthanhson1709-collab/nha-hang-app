-- Mahnung (nhắc nợ) cho hoá đơn quá hạn: lần 1, lần 2. Mỗi lần gửi lưu 1 dòng (ngày, hạn mới, phí, gửi tới).
create table if not exists public.nh_inv_dunnings (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.nh_restaurants(id) on delete cascade,
  invoice_id uuid not null references public.nh_invoices(id) on delete cascade,
  level smallint not null check (level in (1, 2)),
  dunning_date date not null default current_date,
  due_date date not null,
  fee numeric(10,2) not null default 0 check (fee >= 0),
  sent_via text not null default 'email' check (sent_via in ('email', 'pdf')),
  sent_to text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (invoice_id, level)
);
create index if not exists nh_inv_dunnings_rid on public.nh_inv_dunnings(restaurant_id);
alter table public.nh_inv_dunnings enable row level security;
drop policy if exists nh_inv_dunnings_all on public.nh_inv_dunnings;
create policy nh_inv_dunnings_all on public.nh_inv_dunnings for all to authenticated
  using (public.nh_can_manage(restaurant_id)) with check (public.nh_can_manage(restaurant_id));

-- Cài đặt: số ngày hạn mới và phí nhắc nợ (mặc định 0 €, chủ tự đặt)
alter table public.nh_inv_company add column if not exists dunning_days integer not null default 7;
alter table public.nh_inv_company add column if not exists dunning_fee1 numeric(10,2) not null default 0;
alter table public.nh_inv_company add column if not exists dunning_fee2 numeric(10,2) not null default 0;

-- Khớp tiền về: khách có thể trả cả phí Mahnung
create or replace function public.nh_inv_match_payments(p_restaurant uuid default null) returns integer
language plpgsql security definer set search_path = public as $$
declare
  inv record; tx record; n integer := 0; words text[]; num text; fees numeric;
begin
  if auth.uid() is not null then
    if p_restaurant is null or not public.nh_can_manage(p_restaurant) then raise exception 'forbidden'; end if;
  end if;
  for inv in
    select i.* from public.nh_invoices i
    where i.doc_type = 'invoice' and i.status = 'open' and i.invoice_number is not null and i.total_gross > 0
      and (p_restaurant is null or i.restaurant_id = p_restaurant)
    order by i.invoice_date
  loop
    words := public.nh_inv_name_words(inv.customer_snapshot->>'name');
    num := regexp_replace(lower(inv.invoice_number), '[^a-z0-9]', '', 'g');
    select coalesce(sum(d.fee), 0) into fees from public.nh_inv_dunnings d where d.invoice_id = inv.id;
    select t.* into tx from public.nh_bank_tx t
    where t.restaurant_id = inv.restaurant_id and t.amount in (inv.total_gross, inv.total_gross + fees) and t.amount > 0
      and coalesce(t.status, 'BOOK') = 'BOOK'
      and t.booking_date >= inv.invoice_date - 7
      and not exists (select 1 from public.nh_invoices x where x.paid_tx_id = t.id)
      and (
        (length(num) >= 4 and regexp_replace(lower(coalesce(t.purpose, '')), '[^a-z0-9]', '', 'g') like '%' || num || '%')
        or exists (select 1 from unnest(words) w where lower(coalesce(t.counterparty, '')) like '%' || w || '%')
      )
    order by t.booking_date
    limit 1;
    if found then
      update public.nh_invoices set status = 'paid', paid_at = tx.booking_date, paid_tx_id = tx.id where id = inv.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

