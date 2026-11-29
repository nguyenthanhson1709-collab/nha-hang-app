-- Xoá quán (chỉ chủ). Chỉ xoá được quán chưa có chứng từ kế toán; phải gõ lại đúng tên quán.
-- Dữ liệu phụ (thành viên, cài đặt, nhân sự, bàn đặt…) bị xoá theo (on delete cascade).
create or replace function public.nh_delete_restaurant(p_rid uuid, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
  n bigint;
  used text[] := '{}';
begin
  if not public.nh_is_owner() then raise exception 'Chỉ chủ mới xoá được quán' using errcode = '42501'; end if;
  select * into r from public.nh_restaurants where id = p_rid;
  if not found then raise exception 'Không tìm thấy quán'; end if;
  if trim(coalesce(p_name, '')) <> trim(r.name) then raise exception 'Tên quán gõ lại không khớp'; end if;

  select count(*) into n from public.nh_documents where restaurant_id = p_rid; if n > 0 then used := used || format('%s hoá đơn', n); end if;
  select count(*) into n from public.nh_zbons where restaurant_id = p_rid; if n > 0 then used := used || format('%s Z-Bon', n); end if;
  select count(*) into n from public.nh_cash_moves where restaurant_id = p_rid; if n > 0 then used := used || format('%s dòng Kassenbuch', n); end if;
  select count(*) into n from public.nh_cash_counts where restaurant_id = p_rid; if n > 0 then used := used || format('%s lần đếm tiền', n); end if;
  select count(*) into n from public.nh_contracts where restaurant_id = p_rid; if n > 0 then used := used || format('%s hợp đồng', n); end if;
  select count(*) into n from public.nh_bank_statements where restaurant_id = p_rid; if n > 0 then used := used || format('%s sao kê ngân hàng', n); end if;
  select count(*) into n from public.nh_bwa where restaurant_id = p_rid; if n > 0 then used := used || format('%s BWA', n); end if;
  select count(*) into n from public.nh_invoices where restaurant_id = p_rid; if n > 0 then used := used || format('%s hoá đơn xuất', n); end if;
  select count(*) into n from public.nh_tg_settlements where restaurant_id = p_rid; if n > 0 then used := used || format('%s Trinkgeld', n); end if;
  select count(*) into n from public.nh_paper_files where restaurant_id = p_rid; if n > 0 then used := used || format('%s file Giấy tờ', n); end if;
  if array_length(used, 1) > 0 then
    raise exception 'Quán còn chứng từ: %. Không xoá được, hãy tắt quán thay vì xoá.', array_to_string(used, ', ');
  end if;

  delete from public.nh_paper_folders where restaurant_id = p_rid;
  delete from public.nh_restaurants where id = p_rid;
exception when foreign_key_violation then
  raise exception 'Quán còn dữ liệu liên kết (%), không xoá được.', sqlerrm;
end $$;

revoke execute on function public.nh_delete_restaurant(uuid, text) from public, anon;
grant execute on function public.nh_delete_restaurant(uuid, text) to authenticated;
