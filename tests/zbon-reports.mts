// Z tổng (nh_zbon_reports): người quản lý lưu/xem/xoá, nhân viên không thấy, không vào Kassenbuch. npx tsx tests/zbon-reports.mts
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'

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
for (const f of ['001_nh_schema.sql', '003_nh_hardening.sql', '053_nh_zbon_reports.sql', '053_nh_zbon_reports.sql']) await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'))
const O = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222', S = '33333333-3333-4333-8333-333333333333'
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
await db.exec(`insert into auth.users(id,email) values ('${O}','o@t'),('${M}','m@t'),('${S}','s@t');
update public.nh_profiles set is_owner = true where id = '${O}';
insert into public.nh_restaurants(id,name) values ('${A}','A');
insert into public.nh_members values ('${A}','${M}','manager',now()),('${A}','${S}','staff',now());`)
let fails = 0
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++ }
async function as(uid: string, sql: string, p: unknown[] = []) {
  await db.exec(`begin; set local role authenticated; select set_config('request.jwt.claim.sub','${uid}',true);`)
  try { const r = await db.query(sql, p); await db.exec('commit'); return r.rows as Record<string, unknown>[] } catch (e) { await db.exec('rollback'); return e as Error }
}
const ins = `insert into nh_zbon_reports(restaurant_id, period, date_from, date_to, total, files) values ($1,'2026-11','2026-11-01','2026-11-30',123456.78,'{a/b.pdf}') returning id`
const r1 = await as(M, ins, [A])
ok(Array.isArray(r1) && r1.length === 1, 'Người phụ trách lưu được Z tổng')
ok(await as(S, ins, [A]) instanceof Error, 'Nhân viên không lưu được Z tổng')
const sv = await as(S, 'select * from nh_zbon_reports')
ok(Array.isArray(sv) && sv.length === 0, 'Nhân viên không thấy Z tổng')
const kb = await db.query(`select count(*)::int n from nh_kassenbuch where restaurant_id = $1`, [A]).then((r) => (r.rows[0] as { n: number }).n).catch(() => -1)
ok(kb === 0, 'Z tổng không vào Kassenbuch')
const d = await as(O, 'delete from nh_zbon_reports returning id')
ok(Array.isArray(d) && d.length === 1, 'Chủ xoá được Z tổng')
console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
