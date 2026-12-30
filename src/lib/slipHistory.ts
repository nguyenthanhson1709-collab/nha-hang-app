// Lịch sử lương từ các bảng lương đã lưu (nh_employee_docs kind 'payslip'):
// - tháng còn thiếu bảng lương (từ tháng vào làm đến tháng nghỉ / tháng mới nhất của quán)
// - các lần đổi lương → Nachtrag 1, 2, 3… (người dùng 30.12.2026)
import { supabase } from './supabase'
import { HR_BUCKET } from './hr'
import { baseSalary, hourlyOf } from './payslip'
import type { EmpChange } from './empChanges'

export type SlipDoc = { id: string; employee_id: string; period: string | null; title: string | null; path: string; kind: string }
/** Quittung lương tiền mặt cũng lưu kind 'payslip' nhưng không phải bảng lương */
export const isRealSlip = (d: SlipDoc) => d.kind === 'payslip' && !!d.period && !/^Quittung/i.test(d.title || '')

const ymOf = (d: string) => d.slice(0, 7)
export function nextYm(ym: string) {
  const [y, m] = ym.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}
export function prevYm(ym: string) {
  const [y, m] = ym.split('-').map(Number)
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
}

/** Khoảng trống ≥ BREAK tháng liền nhau = nghỉ việc rồi quay lại (người dùng 30.12.2026), không tính là thiếu bảng lương */
export const BREAK = 3
function runs(ms: string[]): string[][] {
  const out: string[][] = []
  for (const m of [...ms].sort()) { const r = out.at(-1); if (r && nextYm(r.at(-1)!) === m) r.push(m); else out.push([m]) }
  return out
}
/** Tháng chưa có bảng lương: từ tháng vào làm đến tháng nghỉ (hoặc `upTo`), bỏ các khoảng nghỉ việc (≥ 3 tháng liền) */
export function missingMonths(e: { entry_date: string | null; exit_date: string | null }, have: Set<string>, upTo: string): string[] {
  return runs(allMissing(e, have, upTo)).filter((r) => r.length < BREAK).flat()
}
/** Các khoảng nghỉ việc giữa chừng (≥ 3 tháng liền không có bảng lương) */
export function breakMonths(e: { entry_date: string | null; exit_date: string | null }, have: Set<string>, upTo: string): string[] {
  return runs(allMissing(e, have, upTo)).filter((r) => r.length >= BREAK).flat()
}
function allMissing(e: { entry_date: string | null; exit_date: string | null }, have: Set<string>, upTo: string): string[] {
  if (!e.entry_date) return []
  const end = e.exit_date && ymOf(e.exit_date) < upTo ? ymOf(e.exit_date) : upTo
  const out: string[] = []
  for (let m = ymOf(e.entry_date); m <= end && out.length < 600; m = nextYm(m)) if (!have.has(m)) out.push(m)
  return out
}

/** ["2025-01","2025-02","2025-03","2025-07"] → "01–03/2025, 07/2025" */
export function fmtMonths(ms: string[]): string {
  const s = [...ms].sort()
  const out: string[] = []
  for (let i = 0; i < s.length; ) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === nextYm(s[j]) && s[j + 1].slice(0, 4) === s[i].slice(0, 4)) j++
    const y = s[i].slice(0, 4), a = s[i].slice(5), b = s[j].slice(5)
    out.push(i === j ? `${a}/${y}` : `${a}–${b}/${y}`)
    i = j + 1
  }
  return out.join(', ')
}

export type SlipPay = { ym: string; base: number | null; hourly: number | null }
const CK = (id: string) => `nh-slip-pay:v1:${id}`

/** Lương cố định + lương giờ của từng bảng lương (đọc PDF một lần, nhớ trong trình duyệt) */
export async function slipPays(docs: SlipDoc[], onProgress?: (done: number, total: number) => void): Promise<SlipPay[]> {
  const list = docs.filter(isRealSlip).sort((a, b) => a.period!.localeCompare(b.period!))
  const out: SlipPay[] = []
  let i = 0
  for (const d of list) {
    onProgress?.(i++, list.length)
    const ym = ymOf(d.period!)
    const c = localStorage.getItem(CK(d.id))
    if (c) { try { const v = JSON.parse(c); out.push({ ym, base: v.b, hourly: v.h }); continue } catch { /* đọc lại */ } }
    try {
      const { data } = await supabase.storage.from(HR_BUCKET).download(d.path)
      if (!data) continue
      const { readPayslips } = await import('./payslipImport')
      const sl = (await readPayslips([new File([data], 'slip.pdf', { type: 'application/pdf' })]).catch(() => [])).find((s) => s.p.period === ym)
      if (!sl) continue
      const v = { b: baseSalary(sl.p), h: hourlyOf(sl.p) }
      localStorage.setItem(CK(d.id), JSON.stringify(v))
      out.push({ ym, base: v.b, hourly: v.h })
    } catch { /* bỏ qua phiếu lỗi */ }
  }
  onProgress?.(list.length, list.length)
  return out
}

export type NachtragItem = {
  nr: number; date: string
  /** lương tháng mới / cũ (theo bảng lương hoặc bảng xếp lịch) */
  salary: number | null; prev: number | null
  source: 'slip' | 'plan'
  /** có tháng thiếu bảng lương ngay trước: ngày đổi có thể sớm hơn */
  unsure?: boolean
}

/** Mỗi lần lương cố định đổi so với tháng trước là một Nachtrag. Bỏ tháng vào/nghỉ làm giữa tháng (lương tính theo ngày)
 *  và tháng lẻ một lần (lên/xuống rồi trở lại như cũ). Thêm các thay đổi sửa trong Lịch làm nhân viên chưa có bảng lương. */
export function nachtragItems(
  e: { entry_date: string | null; exit_date: string | null },
  pays: SlipPay[], changes: EmpChange[],
): NachtragItem[] {
  let p = pays.filter((x) => x.base != null && x.base > 0).sort((a, b) => a.ym.localeCompare(b.ym))
  const partial = (d: string | null, end: boolean) => {
    if (!d) return null
    const [y, m, dd] = d.split('-').map(Number)
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return (end ? dd < last : dd > 1) ? ymOf(d) : null
  }
  const pe = partial(e.entry_date, false), px = partial(e.exit_date, true)
  p = p.filter((x, i) => !((x.ym === pe && i === 0 && p.length > 1) || (x.ym === px && i === p.length - 1 && p.length > 1)))
  const same = (a: number | null, b: number | null) => a != null && b != null && Math.abs(a - b) < 0.5
  p = p.filter((x, i) => !(i > 0 && i < p.length - 1 && !same(x.base, p[i - 1].base) && same(p[i - 1].base, p[i + 1].base)))
  const items: Omit<NachtragItem, 'nr'>[] = []
  for (let i = 1; i < p.length; i++) {
    if (same(p[i].base, p[i - 1].base)) continue
    items.push({ date: `${p[i].ym}-01`, salary: p[i].base, prev: p[i - 1].base, source: 'slip', unsure: prevYm(p[i].ym) !== p[i - 1].ym })
  }
  const lastSlip = p.at(-1)?.ym ?? ''
  const have = new Set(items.map((x) => x.date))
  const dates = [...new Set(changes.map((c) => c.valid_from))].filter((d) => !have.has(d) && ymOf(d) > lastSlip).sort()
  for (const d of dates) {
    const g = changes.find((c) => c.valid_from === d && c.field === 'gross_monthly')
    items.push({ date: d, salary: g?.new_value ?? null, prev: g?.old_value ?? null, source: 'plan' })
  }
  return items.sort((a, b) => a.date.localeCompare(b.date)).map((x, i) => ({ ...x, nr: i + 1 }))
}

/** Tháng mới nhất quán đã có bảng lương (mốc để báo thiếu) */
export async function latestSlipMonth(rid: string): Promise<string | null> {
  const { data } = await supabase.from('nh_employee_docs').select('period,title').eq('restaurant_id', rid).eq('kind', 'payslip').not('period', 'is', null).order('period', { ascending: false }).limit(20)
  const d = (data || []).find((x: { title: string | null }) => !/^Quittung/i.test(x.title || ''))
  return d ? ymOf(d.period as string) : null
}
