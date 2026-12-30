import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { toast } from './ui'
import { dmy } from '../lib/format'
import { isActive, type Employee } from '../lib/hr'
import { monthDates, monthStat, noSurcharge, vacDays, type Shift, type Vacation } from '../lib/hrTime'
import PlanNotes from './PlanNotes'
import { asOfMonth, loadChanges, type EmpChange, type EmpField } from '../lib/empChanges'
import { nachtrag, NoTemplate, uploadNachtragTemplate } from '../lib/hrNachtrag'
import { dropProps } from '../lib/drop'
import PdfSheet from './PdfSheet'
import { mitarbeiterlistePdf } from '../lib/hrTimePdf'
import { buildSchedule, defaultSun, SUN_RULES, SUN_YEAR_FROM, yearSundays, type SchedEmp, type SchedResult, type SunRule } from '../lib/scheduler'

/**
 * Lịch làm nhân viên (Mitarbeiterliste je Monat): bảng theo tháng giống file Excel gửi văn phòng lương.
 * Ô được tự điền từ hồ sơ nhân viên và lịch làm (ca, phép); ô nào cũng sửa được, giá trị sửa lưu riêng cho tháng
 * trong nh_staff_month.data (xoá trống = quay về giá trị tự tính). Anrede, Fahrgeld, Gutschein lấy lại từ tháng trước.
 */
type Emp = Employee & { id: string }
type St = ReturnType<typeof monthStat> & { rest: number | null }
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
type Col = { k: string; de: string; vi: string; w?: number; num?: boolean; sticky?: boolean; check?: boolean; noXlsx?: boolean; mon?: boolean; opts?: string[]; auto?: (e: Emp, st: St) => string }
const n = (v: number | null | undefined) => (v == null ? '' : String(v).replace('.', ','))
const h = (m: number) => (m ? n(Math.round((m / 60) * 100) / 100) : '')
const COLS: Col[] = [
  { k: 'pnr', de: 'Personal-Nr.', vi: 'Mã NV', w: 70, auto: (e) => (e.personnel_no || '').replace(/^0+(?=\d)/, '') },
  { k: 'anrede', de: 'Anrede', vi: 'Danh xưng', w: 80, sticky: true, opts: ['Herr', 'Frau'] },
  { k: 'name', de: 'Name', vi: 'Họ', w: 110, auto: (e) => e.last_name || '' },
  { k: 'vorname', de: 'Vorname', vi: 'Tên', w: 130, auto: (e) => e.first_name || '' },
  { k: 'tag', de: 'tägliche Arbeitszeit', vi: 'Giờ / ngày', w: 70, num: true, auto: (e) => n(e.daily_hours) },
  { k: 'tage', de: 'Arbeitstage pro Woche', vi: 'Ngày / tuần', w: 70, num: true, auto: (e) => n(e.work_days) },
  { k: 'woche', de: 'wöchentl. Std', vi: 'Giờ / tuần', w: 70, num: true, auto: (e) => n(e.weekly_hours) },
  { k: 'entgelt', de: 'Entgelt', vi: 'Lương', w: 80, num: true, auto: (e) => n(e.gross_monthly ?? e.hourly_wage) },
  { k: 'eintritt', de: 'Eintritt', vi: 'Ngày vào', w: 90, auto: (e) => (e.entry_date ? dmy(e.entry_date) : '') },
  { k: 'austritt', de: 'Austritt', vi: 'Ngày nghỉ', w: 90, auto: (e) => (e.exit_date ? dmy(e.exit_date) : '') },
  { k: 'nacht', mon: true, de: 'Nachtzuschlag (Std)', vi: 'Giờ đêm', w: 70, num: true, auto: (_e, s) => h(s.night) },
  { k: 'sonntag', mon: true, de: 'Sonntagszuschlag (Std)', vi: 'Giờ Chủ nhật', w: 70, num: true, auto: (_e, s) => h(s.sun) },
  { k: 'feiertag', mon: true, de: 'Feiertagszuschlag 125 % (Std) Feiertage, 31/12 ab 14h', vi: 'Giờ lễ 125 % (ngày lễ, 31/12 từ 14h)', w: 70, num: true, auto: (_e, s) => h(s.hol) },
  { k: 'feiertag150', mon: true, de: 'Feiertagszuschlag 150 % (Std) 25,26/12, 24/12 ab 14h', vi: 'Giờ lễ 150 % (25, 26/12, 24/12 từ 14h)', w: 70, num: true, auto: (_e, s) => h(s.hol150) },
  { k: 'fahrgeld', de: 'Fahrgeld', vi: 'Tiền đi lại', w: 70, sticky: true, opts: ['ja', 'nein'] },
  { k: 'urlaub', mon: true, de: 'Urlaubstage', vi: 'Ngày phép tháng', w: 70, num: true, auto: (_e, s) => (s.vac ? String(s.vac) : '') },
  { k: 'gutschein', mon: true, de: 'Gutschein 50€', vi: 'Gutschein 50€', w: 70, check: true },
  { k: 'bank', de: 'Bank', vi: 'Ngân hàng / IBAN', w: 210, auto: (e) => e.iban || e.bank_name || '' },
  { k: 'jahresurlaub', de: 'Jahresurlaub', vi: 'Phép năm', w: 70, num: true, auto: (e) => n(e.vacation_year) },
  { k: 'resturlaub', mon: true, de: 'Resturlaub', vi: 'Phép còn lại', w: 70, num: true, auto: (_e, s) => n(s.rest) },
  { k: 'anwesend', mon: true, de: 'Anwesenheitstage', vi: 'Ngày đi làm', w: 70, num: true, auto: (_e, s) => (s.days ? String(s.days) : '') },
  { k: 'ist', mon: true, de: 'Ist-Std gesamt', vi: 'Tổng giờ', w: 70, num: true, auto: (_e, s) => h(s.ist) },
  // Quy tắc Chủ nhật cho bộ xếp lịch: không hiện trong bảng, không xuất Excel (vẫn lưu theo tháng)
  { k: 'sonntagsregel', de: 'Sonntage', vi: 'Quy tắc Chủ nhật', w: 80, sticky: true, noXlsx: true, opts: SUN_RULES, auto: (e) => defaultSun(e.work_days) },
]
const XCOLS = COLS.filter((c) => !c.noXlsx)
/** Cột hợp đồng: sửa trong bảng thì ghi luôn vào hồ sơ nhân viên (kèm ngày bắt đầu) */
const SYNC: Record<string, EmpField | undefined> = { tag: 'daily_hours', tage: 'work_days', woche: 'weekly_hours', entgelt: 'gross_monthly', jahresurlaub: 'vacation_year' }
/** Mindestlohn (brutto/giờ) theo tháng của bảng */
const mindestlohn = (ym: string) => (ym >= '2027-01' ? 14.6 : ym >= '2026-01' ? 13.9 : ym >= '2025-01' ? 12.82 : 12.41)
const num = (v: string) => { const t = v.trim(); if (!t) return NaN; return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t) }
/** Lương theo giờ = lương tháng × 12 / (giờ/tuần × 52). Số nhỏ (< 100) coi như đã là lương giờ. */
const hourlyOf = (entgelt: number, weekly: number) => !(entgelt > 0) ? null : entgelt < 100 ? entgelt : weekly > 0 ? Math.round((entgelt * 12 / (weekly * 52)) * 100) / 100 : null
const ymNow = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` }
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
type Data = Record<string, string>

export default function StaffMonth({ rid, ym, emps, shifts, abs, company, de, onSaved }: {
  rid: string; ym: string; emps: Emp[]; shifts: Shift[]; abs: Vacation[]; company: string; de: boolean; onSaved?: () => void
}) {
  const T = (vi: string, g: string) => (de ? g : vi)
  const [saved, setSaved] = useState<Record<string, Data> | null>(null)
  const [prev, setPrev] = useState<Record<string, Data>>({})
  const [last, setLast] = useState<Record<string, Data>>({})   // dữ liệu tháng trước, để đánh dấu ô thay đổi
  const [showPay, setShowPay] = useState(false)
  // Thay đổi hợp đồng (giờ, ngày, lương, phép năm) và hồ sơ đã sửa từ bảng này
  const [changes, setChanges] = useState<EmpChange[]>([])
  const [patch, setPatch] = useState<Record<string, Partial<Employee>>>({})
  useEffect(() => { loadChanges(rid).then(setChanges) }, [rid])
  const [edit, setEdit] = useState<{ id: string; k: string; v: string } | null>(null)
  type Plan = SchedResult & { from: string; replace: number; autoDel: string[] }
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  // Ngày phép đã ghi (cả năm) để tính Phép còn lại đến hết tháng đang xem
  const [yv, setYv] = useState<{ employee_id: string; from_date: string; to_date: string }[]>([])
  useEffect(() => {
    const y = ym.slice(0, 4)
    supabase.from('nh_absences').select('employee_id,from_date,to_date').eq('restaurant_id', rid).eq('kind', 'vacation')
      .gte('to_date', `${Number(y) - 1}-12-01`).lte('from_date', `${Number(y) + 1}-01-31`).limit(5000)
      .then(({ data }) => setYv((data || []) as { employee_id: string; from_date: string; to_date: string }[]))
  }, [rid, ym, abs])

  // Bảng rộng: dùng hết chiều rộng màn hình máy tính
  useEffect(() => { const el = document.getElementById('root'); el?.classList.add('xfull'); return () => el?.classList.remove('xfull') }, [])
  useEffect(() => {
    setSaved(null)
    supabase.from('nh_staff_month').select('employee_id,ym,data').eq('restaurant_id', rid).lte('ym', ym).order('ym').limit(5000).then(({ data, error }) => {
      if (error) { toast(error.message); setSaved({}); return }
      const cur: Record<string, Data> = {}, before: Record<string, Data> = {}, lm: Record<string, Data> = {}
      const pd = new Date(`${ym}-01T12:00:00`); pd.setMonth(pd.getMonth() - 1)
      const pym = `${pd.getFullYear()}-${String(pd.getMonth() + 1).padStart(2, '0')}`
      for (const r of (data || []) as { employee_id: string; ym: string; data: Data }[]) {
        if (r.ym === pym) lm[r.employee_id] = r.data || {}
        if (r.ym === ym) cur[r.employee_id] = r.data || {}
        // Anrede / Fahrgeld / Gutschein: giá trị gần nhất của các tháng trước
        else for (const c of COLS) if (c.sticky && r.data?.[c.k] != null) (before[r.employee_id] ||= {})[c.k] = r.data[c.k]
      }
      setSaved(cur); setPrev(before); setLast(lm)
    })
  }, [rid, ym])

  const rows = useMemo(() => {
    const dates = monthDates(ym), first = dates[0], last = dates.at(-1)!
    return emps.map((e0) => asOfMonth({ ...e0, ...patch[e0.id] } as Emp, ym, changes))
      .filter((e) => shifts.some((s) => s.employee_id === e.id) || ((!e.entry_date || e.entry_date <= last) && isActive(e, first)))
      .map((e) => {
        const sh = shifts.filter((s) => s.employee_id === e.id)
        // Resturlaub = Resturlaub trong hồ sơ (tính đến hết tháng vacation_as_of) − ngày phép sau đó đến hết tháng này
        // (tháng trước tháng hồ sơ: cộng lại ngày phép từ sau tháng này đến tháng hồ sơ)
        let rest: number | null = e.vacation_left == null ? null : Number(e.vacation_left)
        if (rest != null) {
          const a0 = e.vacation_as_of ? monthDates(e.vacation_as_of).at(-1)! : last
          const lo = a0 < last ? a0 : last, hi = a0 < last ? last : a0, sign = a0 < last ? -1 : 1
          const ds = new Set<string>()
          for (const v of yv) if (v.employee_id === e.id) for (let d = new Date(`${v.from_date}T12:00:00`); iso(d) <= v.to_date; d.setDate(d.getDate() + 1)) { const k = iso(d); if (k > lo && k <= hi) ds.add(k) }
          rest += sign * ds.size
        }
        return { e, st: { ...monthStat(sh, vacDays(abs.filter((a) => a.employee_id === e.id), ym), noSurcharge(e)), rest } }
      })
      .sort((a, b) => (a.e.personnel_no || '').localeCompare(b.e.personnel_no || ''))
  }, [emps, shifts, abs, ym, yv, patch, changes])

  // Giờ/tuần = giờ/ngày × ngày/tuần (theo số trong bảng, kể cả ô đã sửa)
  const wocheOf = (e: Emp, st: St): string => {
    const num = (k: string): number => Number(val(e, st, COLS.find((x) => x.k === k)!).v.replace(',', '.'))
    const w = num('tag') * num('tage')
    return Number.isFinite(w) && w > 0 ? n(Math.round(w * 100) / 100) : ''
  }
  const val = (e: Emp, st: St, c: Col): { v: string; own: boolean } => {
    const o = saved?.[e.id]?.[c.k]
    if (o != null) return { v: o, own: true }
    if (c.k === 'woche') return { v: wocheOf(e, st), own: false }
    if (c.sticky) return { v: prev[e.id]?.[c.k] ?? (c.auto ? c.auto(e, st) : ''), own: false }
    return { v: c.auto ? c.auto(e, st) : '', own: false }
  }

  // So với tháng trước: ô khác giá trị tháng trước được tô nền; nhân viên vào làm trong tháng này tô cả dòng
  const changed = (e: Emp, st: St, c: Col, v: string) => {
    if (c.mon || c.check || c.noXlsx) return false
    const lastOf = (k: string) => { const cc = COLS.find((x) => x.k === k)!; return last[e.id]?.[k] ?? (cc.auto ? cc.auto(e, st) : '') }
    let was: string
    if (c.k === 'woche' && last[e.id]?.woche == null) {
      // tháng trước cũng tính giờ/tuần = giờ/ngày × ngày/tuần
      const w = Number(lastOf('tag').replace(',', '.')) * Number(lastOf('tage').replace(',', '.'))
      was = Number.isFinite(w) && w > 0 ? n(Math.round(w * 100) / 100) : ''
    } else was = c.sticky ? (prev[e.id]?.[c.k] ?? (c.auto ? c.auto(e, st) : '')) : lastOf(c.k)
    return v.trim() !== was.trim()
  }
  const isNew = (e: Emp) => !!e.entry_date && e.entry_date >= `${ym}-01`

  async function commit(e: Emp, st: St, c: Col, raw: string) {
    setEdit(null)
    const v = raw.trim()
    const base = c.k === 'woche' ? wocheOf(e, st) : c.sticky ? (prev[e.id]?.[c.k] ?? (c.auto ? c.auto(e, st) : '')) : c.auto ? c.auto(e, st) : ''
    const cur = { ...(saved?.[e.id] || {}) }
    if (v === base && !(c.sticky && v)) delete cur[c.k]; else cur[c.k] = v
    if (JSON.stringify(cur) === JSON.stringify(saved?.[e.id] || {})) return
    setSaved((s) => ({ ...(s || {}), [e.id]: cur }))
    const { error } = await supabase.from('nh_staff_month').upsert({ restaurant_id: rid, employee_id: e.id, ym, data: cur, updated_at: new Date().toISOString() })
    if (error) { toast(error.message); return }
    if (SYNC[c.k] && v) await syncProfile(e, st, c, v, cur)
  }

  /** Ô hợp đồng sửa trong bảng → ghi vào hồ sơ nhân viên, kèm ngày bắt đầu (ngày 1 của tháng) để làm Nachtrag.
   *  Không ghi nếu đã có thay đổi bắt đầu sau tháng này (khi đó chỉ giữ số sửa cho riêng tháng này). */
  async function syncProfile(e: Emp, st: St, c: Col, v: string, cur: Data) {
    const parse = (x: string) => { const t = x.trim(); return t === '' ? NaN : Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t) }
    const nv = parse(v)
    if (!Number.isFinite(nv)) return
    const from = `${ym}-01`
    const todo: { f: EmpField; k: string; old: number | null; nv: number }[] = []
    const oldOf = (f: EmpField) => { const o = (e as unknown as Record<string, unknown>)[f]; return o == null ? null : Number(o) }
    let f = SYNC[c.k]!
    if (c.k === 'entgelt' && e.gross_monthly == null && e.hourly_wage != null && nv < 100) f = 'hourly_wage'
    todo.push({ f, k: c.k, old: oldOf(f), nv })
    // Giờ/ngày hoặc ngày/tuần đổi: giờ/tuần (chưa sửa tay) đổi theo
    if ((c.k === 'tag' || c.k === 'tage') && !cur.woche) {
      const tag = c.k === 'tag' ? nv : parse(val(e, st, COLS.find((x) => x.k === 'tag')!).v)
      const tage = c.k === 'tage' ? nv : parse(val(e, st, COLS.find((x) => x.k === 'tage')!).v)
      if (tag > 0 && tage > 0) todo.push({ f: 'weekly_hours', k: 'woche', old: oldOf('weekly_hours'), nv: Math.round(tag * tage * 100) / 100 })
    }
    const go = todo.filter((t) => t.old !== t.nv && !changes.some((x) => x.employee_id === e.id && x.field === t.f && x.valid_from > from))
    if (!go.length) return
    const rows: EmpChange[] = go.map((t) => {
      const same = changes.find((x) => x.employee_id === e.id && x.field === t.f && x.valid_from === from)
      return { employee_id: e.id, field: t.f, old_value: same ? same.old_value : t.old, new_value: t.nv, valid_from: from }
    })
    const ins = await supabase.from('nh_employee_changes').upsert(rows.map((r) => ({ ...r, restaurant_id: rid })), { onConflict: 'employee_id,field,valid_from' }).select('*')
    if (ins.error) { toast(T('Chưa ghi được vào hồ sơ: hãy chạy file SQL 066 (thay đổi hợp đồng).', 'Akte nicht aktualisiert: bitte SQL 066 ausführen.')); return }
    const upd = Object.fromEntries(go.map((t) => [t.f, t.nv])) as Partial<Employee>
    const r2 = await supabase.from('nh_employees').update(upd).eq('id', e.id)
    if (r2.error) { toast(r2.error.message); return }
    setChanges((cs) => [...cs.filter((x) => !rows.some((r) => r.employee_id === x.employee_id && r.field === x.field && r.valid_from === x.valid_from)), ...rows])
    setPatch((p) => ({ ...p, [e.id]: { ...p[e.id], ...upd } }))
    // Hồ sơ đã có số mới: bỏ số sửa riêng của tháng này (giá trị tự tính giờ đã bằng)
    const clean = { ...cur }; for (const t of go) delete clean[t.k]
    if (JSON.stringify(clean) !== JSON.stringify(cur)) {
      setSaved((s) => ({ ...(s || {}), [e.id]: clean }))
      await supabase.from('nh_staff_month').upsert({ restaurant_id: rid, employee_id: e.id, ym, data: clean, updated_at: new Date().toISOString() })
    }
    toast(T(`Đã cập nhật hồ sơ ${e.first_name || ''} từ ${from.slice(8)}.${from.slice(5, 7)}.${from.slice(0, 4)} (cần Nachtrag).`, `Akte ${e.first_name || ''} ab ${from.slice(8)}.${from.slice(5, 7)}.${from.slice(0, 4)} aktualisiert (Nachtrag nötig).`))
  }

  /** Nachtrag zum Arbeitsvertrag: số lấy đúng từ bảng này (lương, giờ/tuần, Jahresurlaub, Anrede), ngày = ngày 1 của tháng */
  const nachtragRows = rows.filter(({ e }) => changes.some((c) => c.employee_id === e.id && c.valid_from === `${ym}-01`))
  async function makeNachtrag(e: Emp, st: St) {
    const col = (k: string) => val(e, st, COLS.find((x) => x.k === k)!).v
    const p = (x: string) => { const t = x.trim(); if (!t) return null; const v = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); return Number.isFinite(v) ? v : null }
    const isoOf = (x: string) => { const m = x.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null }
    try {
      const date = `${ym}-01`
      const { docx } = await nachtrag(rid, { ...e, gross_monthly: p(col('entgelt')), weekly_hours: p(col('woche')) }, {
        date, since: isoOf(col('eintritt')) ?? e.entry_date ?? null, anrede: col('anrede') === 'Frau' ? 'Frau' : 'Herr', vacation: p(col('jahresurlaub')),
      })
      const a = document.createElement('a'); a.href = URL.createObjectURL(docx)
      a.download = `Nachtrag_${e.last_name}_${e.first_name}_${date}.docx`.replace(/\s+/g, '_'); a.click()
    } catch (x) {
      if (x instanceof NoTemplate) { setNoTpl(true); toast(T('Chưa có mẫu Nachtrag: hãy tải mẫu lên (nút bên cạnh).', 'Keine Nachtrag-Vorlage: bitte hochladen.')) }
      else toast((x as Error).message)
    }
  }
  const [noTpl, setNoTpl] = useState(false)
  async function upTpl(files: File[]) {
    const f = files[0]
    if (!f) return
    if (!/\.docx$/i.test(f.name)) { toast(T('Chỉ nhận file Word .docx', 'Nur Word-Datei (.docx)')); return }
    try { await uploadNachtragTemplate(rid, f); setNoTpl(false); toast(T('Đã lưu mẫu Nachtrag.', 'Nachtrag-Vorlage gespeichert.')) } catch (x) { toast((x as Error).message) }
  }

  // Xếp lịch tự động: tháng tới xếp cả tháng, tháng đang chạy xếp từ ngày mai (ca trước đó giữ nguyên)
  const canPlan = ym >= ymNow()
  async function makePlan() {
    setBusy(true)
    const dates = monthDates(ym), first = dates[0], last = dates.at(-1)!
    const tm = new Date(); tm.setDate(tm.getDate() + 1)
    const from = isoDay(tm) > first ? isoDay(tm) : first
    if (from > last) { setBusy(false); return }
    const back = new Date(`${first}T12:00:00`); back.setDate(back.getDate() - 14)
    const [{ data, error }, cl, fx, sh] = await Promise.all([
      supabase.from('nh_shifts').select('employee_id,shift_date,start_time,end_time').eq('restaurant_id', rid).gte('shift_date', isoDay(back)).lt('shift_date', from).limit(5000),
      supabase.from('nh_closed_days').select('day').eq('restaurant_id', rid).gte('day', first).lte('day', last),
      supabase.from('nh_plan_fixed').select('employee_id,day,start_time,end_time,note').eq('restaurant_id', rid).gte('day', first).lte('day', last),
      supabase.from('nh_special_hours').select('day,open_from,open_to').eq('restaurant_id', rid).gte('day', first).lte('day', last),
    ])
    setBusy(false)
    if (error || cl.error || fx.error || sh.error) { toast((error || cl.error || fx.error || sh.error)!.message); return }
    const special = Object.fromEntries((sh.data || []).map((x: { day: string; open_from: string; open_to: string }) => [x.day, { from: x.open_from.slice(0, 5), to: x.open_to.slice(0, 5) }]))
    const fixed = (fx.data || []).map((x: { employee_id: string; day: string; start_time: string; end_time: string; note: string | null }) =>
      ({ employee_id: x.employee_id, day: x.day, start: x.start_time.slice(0, 5), end: x.end_time.slice(0, 5), note: x.note }))
    const closed = (cl.data || []).map((x: { day: string }) => x.day)
    const vac: Record<string, Set<string>> = {}
    // Urlaub / Krank / Unbezahlt: tính vào số ngày của tuần; Wunschfrei (other): chỉ không xếp ca
    const off: Record<string, Set<string>> = {}
    // Mỗi lần bấm Xếp lịch là xếp lại từ đầu: phép tự xếp lần trước (từ ngày from) bỏ đi, số ngày đó cộng lại vào phép còn lại
    const AUTO = 'Urlaub (automatisch geplant)'
    const autoOld = abs.filter((a) => a.id && a.kind === 'vacation' && a.note === AUTO && a.from_date >= from && a.to_date <= last)
    const backV: Record<string, number> = {}
    for (const a of autoOld) for (const d of dates) if (d >= a.from_date && d <= a.to_date) backV[a.employee_id] = (backV[a.employee_id] || 0) + 1
    for (const a of abs.filter((x) => !autoOld.includes(x))) for (const d of dates) if (d >= a.from_date && d <= a.to_date) ((a.kind === 'other' ? off : vac)[a.employee_id] ||= new Set()).add(d)
    // Lấy đúng số trong bảng (giờ/ngày, ngày/tuần, ngày vào, ngày nghỉ); ô đã sửa trong tháng được ưu tiên hơn hồ sơ
    const col = (k: string) => COLS.find((c) => c.k === k)!
    const num = (x: string) => { const v = Number(x.replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : 0 }
    const isoOf = (x: string) => { const m = x.trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : /^\d{4}-\d{2}-\d{2}$/.test(x.trim()) ? x.trim() : null }
    const list: SchedEmp[] = [], missing: string[] = []
    for (const { e, st } of rows) {
      const hours = num(val(e, st, col('tag')).v), days = num(val(e, st, col('tage')).v)
      const name = `${(e.personnel_no || '').replace(/^0+(?=\d)/, '')} ${e.first_name || ''} ${e.last_name || ''}`.trim()
      if (!hours || !days) { missing.push(name); continue }
      list.push({ id: e.id, name, hours, days, entry: isoOf(val(e, st, col('eintritt')).v), exit: isoOf(val(e, st, col('austritt')).v),
        sun: (val(e, st, col('sonntagsregel')).v || defaultSun(days)) as SunRule })
    }
    // Phép còn lại chưa ghi chú = cột Resturlaub (đã trừ phép ghi đến hết tháng này).
    // Tháng 12 hoặc tháng nghỉ việc: xếp hết; tháng khác: chia đều cho các tháng còn lại trong năm.
    const autoVac: Record<string, number> = {}
    for (const se of list) {
      const x = rows.find((r0) => r0.e.id === se.id)!
      const rest = Math.floor(Number(val(x.e, x.st, col('resturlaub')).v.replace(',', '.'))) + (backV[se.id] || 0)
      if (!Number.isFinite(rest) || rest <= 0) continue
      const mo = Number(ym.slice(5, 7)), exitHere = !!se.exit && se.exit <= last
      autoVac[se.id] = mo === 12 || exitHere ? rest : Math.round(rest / (13 - mo))
    }
    // Từ 2027: số Chủ nhật đã làm từ đầu năm đến trước tháng này (quy tắc 15 Chủ nhật nghỉ/năm)
    const sunYear: Record<string, number> = {}
    const yr = Number(ym.slice(0, 4))
    if (yr >= SUN_YEAR_FROM) {
      const sus = yearSundays(yr).filter((d) => d < first)
      if (sus.length) {
        const ys = await supabase.from('nh_shifts').select('employee_id,shift_date').eq('restaurant_id', rid).in('shift_date', sus).range(0, 4999)
        if (ys.error) { toast(ys.error.message); return }
        for (const x of (ys.data || []) as { employee_id: string; shift_date: string }[]) sunYear[x.employee_id] = (sunYear[x.employee_id] || 0) + 1
      }
    }
    const r = buildSchedule(ym, list, vac, (data || []) as never, { from, off, closed, autoVac, fixed, special, sunYear })
    if (missing.length) r.warnings.unshift(T(`Chưa có giờ/ngày hoặc ngày/tuần, không xếp: ${missing.join(', ')}`, `Ohne Std./Tag oder Tage/Woche, nicht eingeplant: ${missing.join(', ')}`))
    // Lưu luôn: Tổng hợp, Lịch theo ngày và hồ sơ từng nhân viên đọc cùng dữ liệu này
    const p: Plan = { ...r, from, replace: shifts.filter((s) => s.shift_date >= from).length, autoDel: autoOld.map((a) => a.id!) }
    if (await savePlan(p)) setPlan(p)
  }
  async function savePlan(plan: Plan) {
    setBusy(true)
    const last = monthDates(ym).at(-1)!
    const del = await supabase.from('nh_shifts').delete().eq('restaurant_id', rid).gte('shift_date', plan.from).lte('shift_date', last)
    if (del.error) { setBusy(false); toast(del.error.message); return false }
    if (plan.autoDel.length) { const { error } = await supabase.from('nh_absences').delete().eq('restaurant_id', rid).in('id', plan.autoDel); if (error) { setBusy(false); toast(error.message); return false } }
    // Phép tự xếp: ghi vào nh_absences (gộp các ngày liền nhau)
    const absIns: { restaurant_id: string; employee_id: string; kind: string; from_date: string; to_date: string; note: string }[] = []
    for (const [eid, ds] of Object.entries(plan.autoVac)) for (const d of ds) {
      const prevRow = absIns.at(-1), y = new Date(`${d}T12:00:00`); y.setDate(y.getDate() - 1)
      if (prevRow && prevRow.employee_id === eid && prevRow.to_date === isoDay(y)) prevRow.to_date = d
      else absIns.push({ restaurant_id: rid, employee_id: eid, kind: 'vacation', from_date: d, to_date: d, note: 'Urlaub (automatisch geplant)' })
    }
    if (absIns.length) { const { error } = await supabase.from('nh_absences').insert(absIns); if (error) { setBusy(false); toast(error.message); return false } }
    const rowsIns = plan.shifts.map((s) => ({ restaurant_id: rid, ...s }))
    for (let i = 0; i < rowsIns.length; i += 500) {
      const { error } = await supabase.from('nh_shifts').insert(rowsIns.slice(i, i + 500))
      if (error) { setBusy(false); toast(error.message); return false }
    }
    setBusy(false)
    toast(T(`Đã lưu ${rowsIns.length} ca`, `${rowsIns.length} Schichten gespeichert`))
    onSaved?.()
    return true
  }

  // PDF giống file Excel (A3 ngang, tô màu thay đổi / nhân viên mới)
  const [pdf, setPdf] = useState<Blob | null>(null)
  function exportPdf() {
    const marks = rows.map(({ e, st }) => { const cells = XCOLS.map((c) => !isNew(e) && changed(e, st, c, val(e, st, c).v)); return { row: isNew(e) ? 'new' as const : cells.some(Boolean) ? 'chg' as const : null, cells } })
    setPdf(mitarbeiterlistePdf({
      title: `${company} ${ym.slice(5, 7)}/${ym.slice(2, 4)}`, sub: `Mitarbeiterliste ${ym.slice(5, 7)}/${ym.slice(0, 4)} · ${rows.length} Mitarbeiter`,
      headers: XCOLS.map((c) => c.de), widths: XCOLS.map((c) => (c.k === 'bank' ? 150 : c.w || 70)), right: XCOLS.map((c) => !!c.num),
      rows: rows.map(({ e, st }) => XCOLS.map((c) => val(e, st, c).v)), marks,
    }))
  }
  async function exportXlsx() {
    // xlsx-js-style: bản SheetJS ghi được màu nền. Dòng có thay đổi so với tháng trước: nền cam (ô thay đổi đậm hơn);
    // nhân viên mới: nền xanh cả dòng
    const XLSX = (await import('xlsx-js-style')).default
    const title = `${company} ${ym.slice(5, 7)}/${ym.slice(2, 4)}`
    const aoa: (string | number)[][] = [[title], XCOLS.map((c) => c.de)]
    const marks: { row: 'new' | 'chg' | null; cells: boolean[] }[] = []
    for (const { e, st } of rows) {
      const cells = XCOLS.map((c) => !isNew(e) && changed(e, st, c, val(e, st, c).v))
      marks.push({ row: isNew(e) ? 'new' : cells.some(Boolean) ? 'chg' : null, cells })
      aoa.push(XCOLS.map((c) => { const { v } = val(e, st, c); const x = c.num && v ? Number(v.replace(',', '.')) : NaN; return Number.isFinite(x) ? x : v }))
    }
    if (marks.some((m) => m.row)) aoa.push([], ['Orange: Änderung gegenüber Vormonat · Grün: neuer Mitarbeiter'])
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    const fill = (rgb: string) => ({ patternType: 'solid', fgColor: { rgb } })
    const thin = { style: 'thin', color: { rgb: 'BFBFBF' } }
    const border = { top: thin, bottom: thin, left: thin, right: thin }
    XCOLS.forEach((_c, ci) => { const h = ws[XLSX.utils.encode_cell({ r: 1, c: ci })]; if (h) h.s = { font: { bold: true }, alignment: { wrapText: true, vertical: 'center' }, border, fill: fill('EDEDED') } })
    const t = ws[XLSX.utils.encode_cell({ r: 0, c: 0 })]; if (t) t.s = { font: { bold: true, sz: 13 } }
    marks.forEach((m, ri) => XCOLS.forEach((_c, ci) => {
      const ref = XLSX.utils.encode_cell({ r: ri + 2, c: ci })
      const cell = ws[ref] || (ws[ref] = { t: 's', v: '' })
      cell.s = { border, ...(m.row === 'new' ? { fill: fill('C6EFCE') } : m.row === 'chg' ? { fill: fill(m.cells[ci] ? 'FFC000' : 'FFE5B4'), font: { bold: m.cells[ci] } } : {}) }
    }))
    ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: XCOLS.length - 1 } }]
    ws['!cols'] = XCOLS.map((c) => ({ wch: Math.max(8, Math.round((c.w || 70) / 7)) }))
    ws['!rows'] = [{ hpt: 20 }, { hpt: 42 }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, `${ym.slice(5, 7)}-${ym.slice(2, 4)}`)
    XLSX.writeFile(wb, `Mitarbeiterliste_${ym.slice(5, 7)}-${ym.slice(0, 4)}.xlsx`)
  }


  if (!saved) return <div className="card muted">…</div>
  return (
    <>
      <div className="sm-bar">
        {canPlan && <button className="st-btn primary" disabled={busy || !rows.length} onClick={makePlan}>{busy ? '…' : T('Xếp lịch', 'Dienstplan erstellen')}</button>}
        <span className="small muted">{T('Ô tự điền từ hồ sơ và lịch làm. Bấm vào ô để sửa; ô đã sửa có vạch cam bên trái, xoá trống để quay về giá trị tự tính. Nền cam: khác tháng trước; dòng nền xanh: nhân viên mới.', 'Felder werden aus Personalakte und Dienstplan übernommen. Zum Ändern anklicken; geänderte Felder sind orange markiert, leeren = automatischer Wert. Orange hinterlegt: anders als Vormonat; grüne Zeile: neuer Mitarbeiter.')}</span>
        <button className="st-btn" disabled={!rows.length} onClick={exportPdf}>PDF</button>
        <button className="st-btn" disabled={!rows.length} onClick={exportXlsx}>Excel</button>
      </div>
      {nachtragRows.length > 0 && (
        <div className="sm-bar sm-nachtrag">
          <span className="small">📝 {T(`Thay đổi hợp đồng từ 01.${ym.slice(5, 7)}.${ym.slice(0, 4)}, tạo Nachtrag:`, `Vertragsänderung ab 01.${ym.slice(5, 7)}.${ym.slice(0, 4)}, Nachtrag erstellen:`)}</span>
          {nachtragRows.map(({ e, st }) => <button key={e.id} className="st-btn" onClick={() => makeNachtrag(e, st)}>📄 {e.first_name} {e.last_name}</button>)}
          <label className={`st-btn drop${noTpl ? ' primary' : ''}`} {...dropProps((fl) => upTpl([...fl]))} title={T('Mẫu Word có chỗ {{DATE}}, {{SALARY}}…', 'Word-Vorlage mit {{DATE}}, {{SALARY}} …')}>
            ⬆ {T('Mẫu Nachtrag (.docx)', 'Nachtrag-Vorlage (.docx)')}<span className="drop-hint">{T('hoặc kéo thả vào đây', 'oder hierher ziehen')}</span>
            <input type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden onChange={(ev) => { upTpl([...(ev.target.files ?? [])]); ev.target.value = '' }} />
          </label>
        </div>
      )}
      {!rows.length ? <div className="card muted">{T('Tháng này chưa có nhân viên', 'Keine Mitarbeiter in diesem Monat')}</div> : (
        <div className="pl-scroll">
          <table className="pl-sum sm-tab">
            <thead><tr>{XCOLS.map((c) => c.k === 'entgelt' ? (
              // Bấm tiêu đề Entgelt để hiện / làm mờ lương
              <th key={c.k} lang="de" className="sm-pay" role="button" tabIndex={0} title={showPay ? T('Làm mờ lương', 'Entgelt ausblenden') : T('Hiện lương', 'Entgelt anzeigen')}
                onClick={() => setShowPay(!showPay)} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setShowPay(!showPay) } }}>
                {c.de} <span aria-hidden>{showPay ? '🙈' : '👁'}</span>{!de && <small>{c.vi}</small>}</th>
            ) : c.k === 'eintritt' ? [
              <th key="stdlohn" lang="de" title={T(`Lương tháng × 12 / (giờ/tuần × 52). Đỏ = thấp hơn Mindestlohn ${String(mindestlohn(ym)).replace('.', ',')} €`, `Monatsentgelt × 12 / (Wochenstunden × 52). Rot = unter Mindestlohn ${String(mindestlohn(ym)).replace('.', ',')} €`)}>
                Stundenlohn{!de && <small>{T('€ / giờ', '€ / Std')}</small>}</th>,
              <th key={c.k} lang="de" className="l" style={{ minWidth: Math.round((c.w || 70) * 0.8) }}>{c.de}{!de && <small>{c.vi}</small>}</th>,
            ] : <th key={c.k} lang="de" className={c.num ? '' : 'l'} style={{ minWidth: c.num ? undefined : Math.round((c.w || 70) * 0.8) }}>{c.de}{!de && <small>{c.vi}</small>}</th>)}</tr></thead>
            <tbody>
              {rows.map(({ e, st }) => (
                <tr key={e.id} className={isNew(e) ? 'new' : XCOLS.some((c) => changed(e, st, c, val(e, st, c).v)) ? 'chgrow' : ''}>
                  {XCOLS.map((c) => {
                    const { v, own } = val(e, st, c)
                    const editing = edit?.id === e.id && edit.k === c.k
                    const cls = `${c.num ? '' : 'l'}${own ? ' own' : ''}${!isNew(e) && changed(e, st, c, v) ? ' chg' : ''}`
                    // Cột lương theo giờ (chỉ tính, không lưu, không xuất Excel) đứng trước Eintritt
                    if (c.k === 'eintritt') {
                      const hr = hourlyOf(num(val(e, st, COLS.find((x) => x.k === 'entgelt')!).v), num(val(e, st, COLS.find((x) => x.k === 'woche')!).v))
                      const low = hr != null && hr < mindestlohn(ym)
                      return [
                        <td key="stdlohn" className={low ? 'sm-low' : ''} title={low ? T(`Thấp hơn Mindestlohn ${String(mindestlohn(ym)).replace('.', ',')} €/giờ`, `Unter Mindestlohn ${String(mindestlohn(ym)).replace('.', ',')} €/Std`) : undefined}>
                          <span className={hr != null && !showPay ? 'masked' : ''}>{hr == null ? '' : hr.toFixed(2).replace('.', ',')}</span></td>,
                        editing ? <td key={c.k} className={`${cls} ed`}><input autoFocus value={edit.v} onChange={(ev) => setEdit({ ...edit, v: ev.target.value })}
                          onBlur={() => commit(e, st, c, edit.v)} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); if (ev.key === 'Escape') setEdit(null) }} /></td>
                          : <td key={c.k} className={cls} onClick={() => setEdit({ id: e.id, k: c.k, v })}><span>{v}</span></td>,
                      ]
                    }
                    if (editing) return (
                      <td key={c.k} className={`${cls} ed`}>
                        {c.opts ? (
                          <select autoFocus value={edit.v} onChange={(ev) => commit(e, st, c, ev.target.value)} onBlur={() => setEdit(null)}>
                            <option value="">—</option>{c.opts.map((o) => <option key={o}>{o}</option>)}
                          </select>
                        ) : (
                          <input autoFocus inputMode={c.num ? 'decimal' : undefined} value={edit.v} onChange={(ev) => setEdit({ ...edit, v: ev.target.value })}
                            onBlur={() => commit(e, st, c, edit.v)} onKeyDown={(ev) => { if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur(); if (ev.key === 'Escape') setEdit(null) }} />
                        )}
                      </td>)
                    // Gutschein: ô tích, mỗi tháng bắt đầu trống; tích = V
                    if (c.check) return (
                      <td key={c.k} className="sm-chk" onClick={() => commit(e, st, c, v ? '' : 'V')}>
                        <span className={`pick-box${v ? ' on' : ''}`} role="checkbox" aria-checked={!!v} aria-label={c.de}>{v && '✓'}</span>
                      </td>)
                    return (
                      <td key={c.k} className={cls} onClick={() => setEdit({ id: e.id, k: c.k, v })}>
                        <span className={c.k === 'entgelt' && v && !showPay ? 'masked' : ''}>{c.k === 'bank' && /^[A-Z]{2}\d/.test(v) ? v.replace(/\s+/g, '').replace(/(.{4})/g, '$1 ').trim() : v}</span>
                      </td>)
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PlanNotes rid={rid} ym={ym} emps={rows.map((x) => x.e)} abs={abs} de={de} onChanged={onSaved} />
      {pdf && <PdfSheet pdf={pdf} title={`Mitarbeiterliste ${ym}`} onClose={() => setPdf(null)} actions={[{ label: T('Tải PDF', 'PDF laden'), primary: true, onClick: () => { const a = document.createElement('a'); a.href = URL.createObjectURL(pdf); a.download = `Mitarbeiterliste_${ym.slice(5, 7)}-${ym.slice(0, 4)}.pdf`; a.click() } }]} />}
      {plan && (
        <div className="sheet-bg" onClick={(ev) => { if (ev.target === ev.currentTarget && !busy) setPlan(null) }}>
          <div className="sheet sched">
            <h3>{T('Đã xếp và lưu lịch', 'Dienstplan erstellt und gespeichert')} · {ym.slice(5, 7)}/{ym.slice(0, 4)}</h3>
            <p className="small muted">{T(`Từ ${plan.from.slice(8)}.${plan.from.slice(5, 7)}: ${plan.shifts.length} ca. Chưa đủ người so với mục tiêu: ${String(plan.gapHours).replace('.', ',')} giờ-người.`,
              `Ab ${plan.from.slice(8)}.${plan.from.slice(5, 7)}: ${plan.shifts.length} Schichten. Unterbesetzung gegenüber Ziel: ${String(plan.gapHours).replace('.', ',')} Personenstunden.`)}</p>
            <p className="small muted">{T('Đã cập nhật vào Tổng hợp, Lịch theo ngày và hồ sơ từng nhân viên.', 'In Zusammenfassung, Tagesplan und Personalakten übernommen.')}{plan.replace > 0 ? T(` Thay ${plan.replace} ca cũ.`, ` ${plan.replace} alte Schichten ersetzt.`) : ''}</p>
            {plan.warnings.length > 0 && <ul className="small warn">{plan.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
            <table className="pl-sum">
              <thead><tr><th className="l">{T('Nhân viên', 'Mitarbeiter')}</th><th>{T('Ngày', 'Tage')}</th><th>{T('Giờ', 'Std')}</th><th>{T('Phép tự xếp', 'Urlaub geplant')}</th></tr></thead>
              <tbody>{rows.filter(({ e }) => plan.perEmp[e.id]).map(({ e }) => { const p = plan.perEmp[e.id]; return (
                <tr key={e.id}><td className="l">{(e.personnel_no || '').replace(/^0+(?=\d)/, '')} {e.first_name} {e.last_name}</td>
                  <td className={p.days < p.need ? 'warn' : ''}>{p.days}{p.days < p.need ? ` / ${p.need}` : ''}</td><td>{n(Math.round(p.minutes / 6) / 10)}</td>
                  <td className="l small">{(plan.autoVac[e.id] || []).length ? `${plan.autoVac[e.id].length}: ${plan.autoVac[e.id].map((d) => d.slice(8)).join(', ')}.${ym.slice(5, 7)}` : ''}</td></tr>) })}</tbody>
            </table>
            <div className="sched-f">
              <button className="st-btn primary" onClick={() => setPlan(null)}>{T('Đóng', 'Schließen')}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
