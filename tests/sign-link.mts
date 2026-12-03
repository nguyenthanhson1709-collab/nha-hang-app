// Link ký từ xa (migration 055): người không đăng nhập chỉ xem tên + ký một lần qua token. npx tsx tests/sign-link.mts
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
for (const f of ['001_nh_schema.sql', '003_nh_hardening.sql', '012_nh_hr.sql', '054_nh_employee_signature.sql', '055_nh_sign_link.sql', '055_nh_sign_link.sql']) await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'))
const O = '11111111-1111-4111-8111-111111111111', M = '22222222-2222-4222-8222-222222222222'
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', E2 = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const TK = '99999999-9999-4999-8999-999999999999', OLD = '88888888-8888-4888-8888-888888888888'
await db.exec(`insert into auth.users(id,email) values ('${O}','o@t'),('${M}','m@t');
insert into public.nh_restaurants(id,name) values ('${A}','Vietbowl Mitte');
insert into public.nh_members values ('${A}','${M}','manager',now());
insert into public.nh_employees(id, restaurant_id, last_name, first_name, iban) values ('${E}','${A}','Nguyen','An','DE00'),('${E2}','${A}','Tran','Binh',null);`)
let fails = 0
const ok = (c: boolean, m: string) => { console.log(`${c ? '✓' : '✗'} ${m}`); if (!c) fails++ }
async function as(role: string, uid: string, sql: string, p: unknown[] = []) {
  await db.exec(`begin; set local role ${role}; select set_config('request.jwt.claim.sub','${uid}',true);`)
  try { const r = await db.query(sql, p); await db.exec('commit'); return r.rows as Record<string, unknown>[] } catch (e) { await db.exec('rollback'); return e as Error }
}
const up = await as('authenticated', M, `update nh_employees set sign_token = $1, sign_token_at = now() where id = $2 returning id`, [TK, E])
ok(Array.isArray(up) && up.length === 1, 'Người phụ trách tạo được link ký')
await db.exec(`update nh_employees set sign_token = '${OLD}', sign_token_at = now() - interval '31 days' where id = '${E2}'`)
const info = await as('anon', '', `select * from nh_sign_info($1)`, [TK])
ok(Array.isArray(info) && info.length === 1 && info[0].first_name === 'An' && info[0].restaurant === 'Vietbowl Mitte' && !('iban' in info[0]), 'Người mở link chỉ thấy tên và tên quán')
const exp = await as('anon', '', `select * from nh_sign_info($1)`, [OLD])
ok(Array.isArray(exp) && exp.length === 0, 'Link quá 30 ngày không mở được')
ok(await as('anon', '', `select * from nh_employees`) instanceof Error, 'Người không đăng nhập không đọc được bảng nhân viên')
ok(await as('anon', '', `select nh_sign_submit($1, 'javascript:alert(1)')`, [TK]) instanceof Error, 'Từ chối dữ liệu không phải ảnh PNG')
const png = 'data:image/png;base64,iVBORw0KGgo='
const s1 = await as('anon', '', `select nh_sign_submit($1, $2) as ok`, [TK, png])
ok(Array.isArray(s1) && s1[0].ok === true, 'Nhân viên ký được qua link')
const row = (await db.query(`select signature, sign_token from nh_employees where id = $1`, [E])).rows[0] as { signature: string; sign_token: string | null }
ok(row.signature === png && row.sign_token === null, 'Chữ ký lưu vào hồ sơ, link tự huỷ')
const s2 = await as('anon', '', `select nh_sign_submit($1, $2) as ok`, [TK, png])
ok(Array.isArray(s2) && s2[0].ok === false, 'Link đã ký không dùng lại được')
const s3 = await as('anon', '', `select nh_sign_submit($1, $2) as ok`, [OLD, png])
ok(Array.isArray(s3) && s3[0].ok === false, 'Link hết hạn không ký được')
console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
