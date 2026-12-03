// Khoá Kassenbuch theo tháng (057): chủ khoá/mở khoá, chặn Z-Bon, tiền mặt và hoá đơn bar tháng đã khoá. npx tsx tests/kb-lock.mts
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'

const db = new PGlite()
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth; create schema storage; create schema extensions;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, owner_id text);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql as $$ select string_to_array(name,'/') $$;
grant usage on schema public, auth, storage to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
`)
const files = readdirSync('supabase/migrations').filter((f) => /^0\d\d_.*\.sql$/.test(f) && f < '057').sort()
for (const f of files) {
  try { await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/create extension[^;]*;/g, '')) } catch { /* bỏ qua migration cần tiện ích Supabase */ }
}
await db.exec(readFileSync('supabase/migrations/057_nh_kassenbuch_lock.sql', 'utf8'))
await db.exec(readFileSync('supabase/migrations/057_nh_kassenbuch_lock.sql', 'utf8')) // chạy lại an toàn
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`)

const O = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222'
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
await db.exec(`insert into auth.users(id,email) values ('${O}','o@t'),('${M}','m@t');
update public.nh_profiles set is_owner = true where id = '${O}';
insert into public.nh_restaurants(id,name,opening_cash) values ('${A}','A',1000);
insert into public.nh_members values ('${A}','${M}','manager',now());`)

let fails = 0
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++ }
async function as(uid: string, sql: string, p: unknown[] = []) {
  await db.exec(`begin; set local role authenticated; select set_config('request.jwt.claim.sub','${uid}',true);`)
  try { const r = await db.query(sql, p); await db.exec('commit'); return r.rows as Record<string, unknown>[] } catch (e) { await db.exec('rollback'); return e as Error }
}
const err = (r: unknown, re = /Kassenbuch tháng 11\/2026 đã khoá/) => r instanceof Error && re.test(r.message)
const doc = (status: string, date = '2026-11-10') => as(M, `insert into nh_documents(restaurant_id, status, doc_date, period, supplier, gross) values ($1,$2,$3::date,'2000-01','Metro',10) returning id, period`, [A, status, date])
const pay = (id: unknown, method: string) => as(M, `insert into nh_document_payments(document_id, method, amount) values ($1,$2,10)`, [id, method])

// Trước khi khoá: chứng từ không bị dời tháng
const d0 = await doc('reviewed', '2026-10-05')
ok(Array.isArray(d0) && d0[0].period === '2026-10', 'Kỳ = tháng của ngày chứng từ')

ok(err(await as(M, `insert into nh_periods(restaurant_id, period) values ($1,'2026-11')`, [A]), /row-level security/), 'Người phụ trách không khoá được')
ok(Array.isArray(await as(O, `insert into nh_periods(restaurant_id, period, locked_by) values ($1,'2026-11',$2)`, [A, O])), 'Chủ khoá Kassenbuch 11/2026')

ok(err(await as(M, `insert into nh_zbons(restaurant_id, z_date, period, total) values ($1,'2026-11-05','2026-11',100)`, [A])), 'Chặn thêm Z-Bon tháng đã khoá')
ok(err(await as(M, `insert into nh_cash_moves(restaurant_id, move_date, period, type, amount) values ($1,'2026-11-20','2026-11','sonstige_ausgabe',5)`, [A])), 'Chặn thêm chi tiền mặt tháng đã khoá')
ok(Array.isArray(await as(M, `insert into nh_cash_moves(restaurant_id, move_date, period, type, amount) values ($1,'2026-12-01','2026-12','sonstige_ausgabe',5)`, [A])), 'Tháng 12 chưa khoá vẫn ghi được')

const card = await doc('reviewed') as Record<string, unknown>[]
ok(Array.isArray(await pay(card[0].id, 'card')), 'Hoá đơn thẻ trong tháng khoá vẫn lưu được')
ok(Array.isArray(await as(M, `update nh_documents set supplier='Selgros' where id=$1`, [card[0].id])), 'Hoá đơn thẻ trong tháng khoá vẫn sửa được')
ok(err(await pay(card[0].id, 'cash')), 'Thêm trả tiền mặt cho hoá đơn đã duyệt tháng khoá bị chặn')

const up = await doc('uploaded') as Record<string, unknown>[]
ok(Array.isArray(await pay(up[0].id, 'cash')), 'Hoá đơn bar mới vào tháng khoá: lưu ở Chờ kiểm tra')
ok(err(await as(M, `update nh_documents set status='reviewed' where id=$1`, [up[0].id])), 'Duyệt hoá đơn bar tháng khoá bị chặn, báo mở khoá')

// Mở khoá
const md = await as(M, `delete from nh_periods where restaurant_id=$1 returning period`, [A])
ok((Array.isArray(md) && md.length === 0) || md instanceof Error, 'Người phụ trách không mở khoá được')
ok(Array.isArray(await as(O, `delete from nh_periods where restaurant_id=$1 and period='2026-11'`, [A])), 'Chủ mở khoá được')
ok(Array.isArray(await as(M, `update nh_documents set status='reviewed' where id=$1`, [up[0].id])), 'Sau khi mở khoá duyệt được hoá đơn bar')
const au = await db.query(`select action from nh_audit where table_name='nh_periods' order by at`).catch(() => db.query(`select action from nh_audit where table_name='nh_periods'`))
ok(au.rows.length === 2, 'Nhật ký ghi lại khoá và mở khoá')

// Khoá lại: hoá đơn bar đã duyệt chỉ xem
await as(O, `insert into nh_periods(restaurant_id, period) values ($1,'2026-11')`, [A])
ok(Array.isArray(await as(M, `update nh_documents set note='ok' where id=$1`, [up[0].id])), 'Ghi chú (không thuộc Kassenbuch) vẫn sửa được')
ok(err(await as(M, `update nh_documents set supplier='X' where id=$1`, [up[0].id])), 'Sửa nhà cung cấp hoá đơn bar tháng khoá bị chặn')
ok(err(await as(M, `update nh_documents set doc_date='2026-12-02' where id=$1`, [up[0].id])), 'Dời hoá đơn bar ra khỏi tháng khoá bị chặn')
ok(err(await as(M, `delete from nh_document_payments where document_id=$1`, [up[0].id])), 'Xoá thanh toán tiền mặt bị chặn')
ok(err(await as(M, `delete from nh_documents where id=$1`, [up[0].id])), 'Xoá hoá đơn bar tháng khoá bị chặn')
ok(Array.isArray(await as(M, `delete from nh_documents where id=$1`, [card[0].id])), 'Xoá hoá đơn thẻ tháng khoá vẫn được')
const d12 = await doc('reviewed', '2026-12-03') as Record<string, unknown>[]
ok(Array.isArray(await as(M, `update nh_documents set doc_date='2026-11-30' where id=$1`, [d12[0].id])), 'Hoá đơn chưa có tiền mặt đổi ngày vào tháng khoá vẫn được')

console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
