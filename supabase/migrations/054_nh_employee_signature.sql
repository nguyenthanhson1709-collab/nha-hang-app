-- 054: Chữ ký của nhân viên (ảnh PNG/JPG trong bucket nh-personal), dùng để chèn vào chứng từ Trinkgeld
alter table public.nh_employees add column if not exists signature text;
alter table public.nh_employees add column if not exists signature_at timestamptz;
