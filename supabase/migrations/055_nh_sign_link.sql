-- 055: Link ký từ xa — mỗi nhân viên một link riêng (token), mở không cần đăng nhập, ký một lần.
-- Chữ ký ký từ xa lưu thẳng trong nh_employees.signature dạng data URL (data:image/png;base64,...),
-- vì người ký không đăng nhập nên không tải được file vào bucket nh-personal.
alter table public.nh_employees add column if not exists sign_token uuid;
alter table public.nh_employees add column if not exists sign_token_at timestamptz;
create unique index if not exists nh_employees_sign_token on public.nh_employees(sign_token) where sign_token is not null;

-- Thông tin hiện trên trang ký: chỉ tên nhân viên và tên quán. Link hết hạn sau 30 ngày.
create or replace function public.nh_sign_info(p_token uuid)
returns table(first_name text, last_name text, restaurant text)
language sql stable security definer set search_path = public as $$
  select e.first_name, e.last_name, r.name
  from nh_employees e join nh_restaurants r on r.id = e.restaurant_id
  where e.sign_token = p_token and e.sign_token_at > now() - interval '30 days'
$$;

-- Lưu chữ ký (PNG từ ô ký), xong thì huỷ link.
create or replace function public.nh_sign_submit(p_token uuid, p_png text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if p_png is null or p_png not like 'data:image/png;base64,%' or length(p_png) > 400000 then
    raise exception 'Ungültige Unterschrift';
  end if;
  update nh_employees set signature = p_png, signature_at = now(), sign_token = null, sign_token_at = null
  where sign_token = p_token and sign_token_at > now() - interval '30 days';
  return found;
end $$;

revoke all on function public.nh_sign_info(uuid) from public;
revoke all on function public.nh_sign_submit(uuid, text) from public;
grant execute on function public.nh_sign_info(uuid) to anon, authenticated;
grant execute on function public.nh_sign_submit(uuid, text) to anon, authenticated;

notify pgrst, 'reload schema';
