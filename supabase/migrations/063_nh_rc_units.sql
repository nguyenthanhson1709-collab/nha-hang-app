-- 063 (file ghi 062 lúc tạo, trùng số với 062_nh_inv_dunning): thêm đơn vị định lượng cho công thức món (người dùng 08.12.2026): mg, cl, muỗng cf (TL), muỗng canh (EL), cốc, nhúm, tép, lát, bó, gói, lon/hộp, chai
alter table public.nh_rc_items drop constraint if exists nh_rc_items_unit_check;
alter table public.nh_rc_items add constraint nh_rc_items_unit_check check (unit in
  ('g','kg','mg','ml','l','cl','tsp','tbsp','cup','pinch','pcs','clove','slice','bunch','pack','can','bottle','portion'));
