// Xoá quán: chỉ chủ, phải gõ đúng tên, không xoá được quán có chứng từ. npx tsx tests/delete-restaurant.mts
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
const tryRun = async (f: string) => { try { await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8').replace(/create extension[^;]*;/g, '')) } catch (e) { console.log(`(bỏ qua ${f}: ${(e as Error).message.slice(0, 70)})`) } }
for (const f of ['001_nh_schema.sql', '003_nh_hardening.sql', '005_nh_cash_moves_channel.sql', '006_nh_contracts.sql', '007_nh_bank_statements.sql', '012_nh_hr.sql', '016_nh_bwa.sql', '017_nh_invoicing.sql', '038_nh_trinkgeld.sql', '045_nh_papers.sql']) await tryRun(f)
await db.exec(readFileSync('supabase/migrations/049_nh_delete_restaurant.sql', 'utf8'))
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`)

const O = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222'
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
await db.exec(`insert into auth.users(id,email) values ('${O}','o@t'),('${M}','m@t');
update public.nh_profiles set is_owner = true where id = '${O}';
insert into public.nh_restaurants(id,name) values ('${A}','Vietbowl Mitte GmbH'),('${B}','Five Rivers');
insert into public.nh_members values ('${B}','${M}','manager',now());
insert into public.nh_documents(restaurant_id, doc_date, period, supplier, gross, status) values ('${A}','2026-10-05','2026-10','Metro',47.60,'reviewed');`)

let fails = 0
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++ }
async function as(uid: string, sql: string, p: unknown[]) {
  await db.exec(`begin; set local role authenticated; select set_config('request.jwt.claim.sub','${uid}',true);`)
  try { await db.query(sql, p); await db.exec('commit'); return null } catch (e) { await db.exec('rollback'); return (e as Error).message }
}
const exists = async (id: string) => (await db.query('select 1 from nh_restaurants where id=$1', [id])).rows.length > 0
const call = 'select public.nh_delete_restaurant($1, $2)'

ok(!!(await as(M, call, [B, 'Five Rivers'])) && await exists(B), 'Quản lý không xoá được quán')
ok(/không khớp/.test(await as(O, call, [B, 'Five']) || '') && await exists(B), 'Gõ sai tên: không xoá')
const e = await as(O, call, [A, 'Vietbowl Mitte GmbH'])
ok(/còn chứng từ: 1 hoá đơn/.test(e || '') && await exists(A), `Quán có hoá đơn: không xoá, báo lý do (${e})`)
const d = await as(O, call, [B, ' Five Rivers '])
ok(d === null && !(await exists(B)), `Chủ xoá được quán trống ${d || ''}`)
ok((await db.query('select 1 from nh_members where restaurant_id=$1', [B])).rows.length === 0, 'Thành viên của quán bị xoá theo')

console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
