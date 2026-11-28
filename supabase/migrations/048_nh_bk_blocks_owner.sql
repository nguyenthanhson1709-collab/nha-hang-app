-- Đóng giờ đặt online (nh_bk_blocks): chỉ chủ (và người phụ trách quán) được đóng / mở lại (chủ quán 28.11.2026).
-- Nhân viên PIN vẫn xem được khung giờ đang đóng. Không dùng DROP: thu hẹp policy cũ, thêm policy chỉ đọc.
alter policy nh_bk_blocks_all on public.nh_bk_blocks
  using (public.nh_bk_manage(restaurant_id)) with check (public.nh_bk_manage(restaurant_id));
do $$ begin
  if not exists (select 1 from pg_policies where policyname = 'nh_bk_blocks_read') then
    create policy nh_bk_blocks_read on public.nh_bk_blocks for select to authenticated
      using (public.nh_bk_access(restaurant_id));
  end if;
end $$;
