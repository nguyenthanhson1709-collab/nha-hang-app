-- Viết hoá đơn: tự đánh dấu "Đã thanh toán" khi tiền về tài khoản ngân hàng (nh_bank_tx).
-- Khớp khi: tiền vào (CRDT, đã ghi sổ) = đúng tổng hoá đơn, ngày ghi sổ >= ngày hoá đơn - 7,
-- và nội dung chuyển khoản có số hoá đơn HOẶC tên người chuyển giống tên khách. Mỗi giao dịch chỉ dùng cho 1 hoá đơn.
-- Chạy hằng ngày 13:00 giờ Berlin (lấy số ngân hàng mới lúc 13:00, khớp lúc 13:10), hoặc bấm nút trong danh sách hoá đơn.

alter table public.nh_invoices add column if not exists paid_tx_id text;

create or replace function public.nh_inv_name_words(p text) returns text[]
language sql immutable set search_path = public as $$
  select coalesce(array_agg(w), '{}') from (
    select w from regexp_split_to_table(
      regexp_replace(lower(coalesce(p, '')), '\m(gmbh|ug|ag|kg|ohg|mbh|co|haftungsbeschränkt|e\.k\.|ek|inh|und|the|von|der|die|das|berlin)\M', ' ', 'g'),
      '[^a-z0-9äöüß]+') w
    where length(w) >= 4
  ) s
$$;

create or replace function public.nh_inv_match_payments(p_restaurant uuid default null) returns integer
language plpgsql security definer set search_path = public as $$
declare
  inv record; tx record; n integer := 0; words text[]; num text;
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
    select t.* into tx from public.nh_bank_tx t
    where t.restaurant_id = inv.restaurant_id and t.amount = inv.total_gross and t.amount > 0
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

revoke execute on function public.nh_inv_match_payments(uuid) from public, anon;
grant execute on function public.nh_inv_match_payments(uuid) to authenticated;

-- Lịch: cron chạy theo UTC, nên đặt cả 11:00 và 12:00 UTC rồi chỉ chạy khi ở Berlin đang 13 giờ (đúng cả giờ mùa đông lẫn mùa hè)
do $$ begin
  perform cron.unschedule('nh-inv-bank-sync') where exists (select 1 from cron.job where jobname = 'nh-inv-bank-sync');
  perform cron.unschedule('nh-inv-bank-match') where exists (select 1 from cron.job where jobname = 'nh-inv-bank-match');
end $$;

select cron.schedule('nh-inv-bank-sync', '0 11,12 * * *', $cron$
  select net.http_post(
    url := 'https://ctjttdnkauhnybfnxgef.supabase.co/functions/v1/nh-bank',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-sync-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'nh_viva_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000)
  where extract(hour from now() at time zone 'Europe/Berlin') = 13
    and exists (select 1 from public.nh_bank_links where status = 'active' and auto_sync)
$cron$);

select cron.schedule('nh-inv-bank-match', '10 11,12 * * *', $cron$
  select public.nh_inv_match_payments() where extract(hour from now() at time zone 'Europe/Berlin') = 13
$cron$);
