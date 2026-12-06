// Quittung trả lương tiền mặt (056): số LQ, ghi Kassenbuch, chặn tồn quỹ âm, nhân viên không dùng được, xoá. npx tsx tests/wage-receipts.mts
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
const files = readdirSync('supabase/migrations').filter((f) => /^0\d\d_.*\.sql$/.test(f) && f < '056').sort()
for (const f of files) {
  try { await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/create extension[^;]*;/g, '')) } catch { /* bỏ qua migration cần tiện ích Supabase */ }
}
await db.exec(readFileSync('supabase/migrations/056_nh_wage_receipts.sql', 'utf8'))
await db.exec(readFileSync('supabase/migrations/059_nh_wage_receipt_month.sql', 'utf8'))
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`)

const O = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222', S = '33333333-3333-4333-8333-333333333333'
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
await db.exec(`insert into auth.users(id,email) values ('${O}','o@t'),('${M}','m@t'),('${S}','s@t');
update public.nh_profiles set is_owner = true where id = '${O}';
insert into public.nh_restaurants(id,name,opening_cash) values ('${A}','A',1000);
insert into public.nh_members values ('${A}','${M}','manager',now()),('${A}','${S}','staff',now());
insert into public.nh_employees(id, restaurant_id, first_name, last_name) values ('${E}','${A}','Lan','Nguyen');`)

let fails = 0
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++ }
async function as(uid: string, sql: string, p: unknown[] = []) {
  await db.exec(`begin; set local role authenticated; select set_config('request.jwt.claim.sub','${uid}',true);`)
  try { const r = await db.query(sql, p); await db.exec('commit'); return r.rows as Record<string, unknown>[] } catch (e) { await db.exec('rollback'); return e as Error }
}
const add = `select (r).* from (select public.nh_wage_receipt_add($1,$2,'2026-11',$3::date,$4,null,$5) r) x`
const r1 = await as(M, add, [A, E, '2026-12-02', 450.5, true])
ok(Array.isArray(r1) && r1[0]?.receipt_no === 'LQ-2026-001', `Người phụ trách viết Quittung, số LQ-2026-001 (${r1 instanceof Error ? r1.message : ''})`)
const mv = await db.query(`select amount, channel, konto, description from nh_cash_moves where restaurant_id=$1`, [A])
const m0 = mv.rows[0] as Record<string, unknown>
ok(mv.rows.length === 1 && Number(m0.amount) === 450.5 && m0.channel === 'lohn' && m0.konto === '1755', 'Ghi vào Kassenbuch: Ausgabe 450,50, Konto 1755')
ok(/Lohn bar 11\/2026 – Lan Nguyen – LQ-2026-001/.test(String(m0.description)), 'Text Kassenbuch có tháng, tên, số Quittung')
const r2 = await as(O, add, [A, E, '2026-12-02', 100, false])
ok(Array.isArray(r2) && r2[0]?.receipt_no === 'LQ-2026-002' && r2[0]?.cash_move_id === null, 'Không ghi Kassenbuch khi bỏ chọn, số tăng LQ-2026-002')
const big = await as(M, add, [A, E, '2026-12-02', 5000, true])
ok(big instanceof Error && /Kassenbestand/.test(big.message), 'Chặn khi tồn quỹ không đủ')
ok(await as(S, add, [A, E, '2026-12-02', 10, false]) instanceof Error, 'Nhân viên không viết được Quittung')
const sv = await as(S, 'select * from nh_wage_receipts')
ok(Array.isArray(sv) && sv.length === 0, 'Nhân viên không thấy Quittung')
const del = await as(M, 'select public.nh_wage_receipt_del($1)', [(r1 as Record<string, unknown>[])[0].id])
const left = await db.query(`select count(*)::int n from nh_cash_moves where restaurant_id=$1`, [A])
ok(Array.isArray(del) && (left.rows[0] as { n: number }).n === 0, 'Xoá Quittung xoá luôn dòng Kassenbuch')

// Tháng sau còn nhập dở (số dư tạm thấp) không chặn Quittung của tháng trước
await db.exec(`insert into nh_cash_moves(restaurant_id, move_date, period, type, amount, description) values ('${A}','2026-12-03','2026-12','sonstige_ausgabe',900,'Test Dezember')`)
const nov = await as(M, add, [A, E, '2026-11-30', 500, true])
ok(Array.isArray(nov), `Tháng 12 tạm thấp không chặn Quittung ngày 30.11 (${nov instanceof Error ? nov.message : ''})`)
const nov2 = await as(M, add, [A, E, '2026-11-30', 600, true])
ok(nov2 instanceof Error && /Kassenbestand/.test(nov2.message), 'Vẫn chặn khi chính tháng 11 không đủ')

console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
