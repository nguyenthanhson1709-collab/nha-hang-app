// Nhân sự: thống kê (Tổng / Đang làm / Đã nghỉ, bấm để lọc), tìm kiếm, lọc loại hợp đồng, sắp xếp, bảng nhân viên
import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase, errMsg } from '../lib/supabase'
import { canManage, useRole } from '../lib/app'
import { useLang } from '../lib/i18n'
import { dmy } from '../lib/format'
import { EMP_TYPES, fullName, jobInfo, HR_BUCKET, isActive, permitDaysLeft, PERMIT_WARN_DAYS, type EmpType, type Employee, type HrSettings } from '../lib/hr'
import { Sheet, Spinner, Top, toast, useRestaurant } from '../components/ui'
import { LangSwitch } from '../components/LangSwitch'
import { dropProps } from '../lib/drop'
import type { SlipResult } from '../lib/payslipImport'
import { fmtMonths, missingMonths } from '../lib/slipHistory'
import { baseSalary, empTypeOf, monthEnd, splitName } from '../lib/payslip'
import { uploadHrFile } from '../lib/hr'
import { WorkInfoSheet } from '../components/WorkInfoSheet'

type Row = Employee & { id: string }
type Filter = 'all' | 'active' | 'left'
type Sort = 'pnr' | 'name' | 'job' | 'ct' | 'date' | 'sig'
const CT_ORDER: Record<string, number> = { vollzeit: 0, teilzeit: 1, minijob: 2, werkstudent: 3, aushilfe: 4 }

const SI = {
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 3-5.5 6.5-5.5s6.5 1.9 6.5 5.5" /><circle cx="17" cy="9" r="2.8" /><path d="M16.5 14.6c2.8.2 5 1.9 5 5" /></>,
  active: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.8 3.2-6 7-6 1.4 0 2.7.3 3.8.8M15.5 18l2 2 4-4.5" /></>,
  left: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.8 3.2-6 7-6 1.4 0 2.7.3 3.8.8M16 18h6" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>,
  gear: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  chev: <path d="M9 6l6 6-6 6" />,
  wa: <><path d="M3.5 20.5l1.3-4A8.5 8.5 0 1 1 8 19.6z" /><path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.6-2-1-1 .8a5 5 0 0 1-2.7-2.7l.8-1-1-2z" /></>,
  upload: <><path d="M12 15V4M7 9l5-5 5 5" /><path d="M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4" /></>,
}
function SIcon({ k }: { k: keyof typeof SI }) {
  return <svg className="gi" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{SI[k]}</svg>
}

export default function Staff() {
  const { rid } = useParams()
  const nav = useNavigate()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const de = useLang().lang === 'de'
  const li = de ? 1 : 0
  const T = (vi: string, g: string) => (de ? g : vi)
  const [list, setList] = useState<Row[] | null>(null)
  const [hs, setHs] = useState<HrSettings | null>(null)
  const [photos, setPhotos] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState<Filter>('active')
  const [ctype, setCtype] = useState<'' | EmpType>('')
  // Lọc theo vị trí công việc ('' = tất cả, '-' = chưa ghi)
  const [job, setJob] = useState('')
  const [sort, setSort] = useState<{ k: Sort; asc: boolean }>({ k: 'pnr', asc: false })
  const [q, setQ] = useState('')
  const [editCo, setEditCo] = useState<string | null>(null)
  const [imp, setImp] = useState<{ busy: boolean; prog: string; res: SlipResult[] | null } | null>(null)
  const [stickTop, setStickTop] = useState(0)
  // Gửi thông tin giờ làm / lương cho từng nhân viên qua WhatsApp
  const [wa, setWa] = useState<Row | null>(null)
  // Bảng lương đã lưu theo nhân viên → báo tháng còn thiếu (từ ngày vào làm, cả người đã nghỉ)
  const [slipHave, setSlipHave] = useState<{ have: Map<string, Set<string>>; upTo: string | null; docs: { id: string; employee_id: string; ym: string; path: string }[] } | null>(null)
  const [fixing, setFixing] = useState<string | null>(null)
  const [showMiss, setShowMiss] = useState(false)
  const [okTick, setOkTick] = useState(0)

  const load = () => {
    supabase.from('nh_employees').select('*').eq('restaurant_id', rid).order('last_name').order('first_name')
      .then(async ({ data, error }) => {
        if (error) toast(errMsg(error))
        const rows = (data || []) as Row[]
        setList(rows)
        // Ảnh chân dung nằm trong bucket riêng tư: lấy link tạm cho cả danh sách một lần
        const withPhoto = rows.filter((e) => e.photo)
        if (withPhoto.length) {
          const { data: s } = await supabase.storage.from(HR_BUCKET).createSignedUrls(withPhoto.map((e) => e.photo!), 3600)
          const m: Record<string, string> = {}
          withPhoto.forEach((e, i) => { const u = s?.[i]?.signedUrl; if (u) m[e.id] = u })
          setPhotos(m)
        }
      })
    supabase.from('nh_hr_settings').select('*').eq('restaurant_id', rid).maybeSingle().then(({ data }) => setHs(data as HrSettings | null))
    loadSlips()
  }
  const loadSlips = async () => {
    const have = new Map<string, Set<string>>()
    const docs: { id: string; employee_id: string; ym: string; path: string }[] = []
    let upTo: string | null = null
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from('nh_employee_docs').select('id,employee_id,period,title,path').eq('restaurant_id', rid).eq('kind', 'payslip').not('period', 'is', null).range(from, from + 999)
      if (error) break
      for (const d of (data || []) as { id: string; employee_id: string; period: string; title: string | null; path: string }[]) {
        if (/^Quittung/i.test(d.title || '')) continue
        const ym = d.period.slice(0, 7)
        docs.push({ id: d.id, employee_id: d.employee_id, ym, path: d.path })
        if (!have.has(d.employee_id)) have.set(d.employee_id, new Set())
        have.get(d.employee_id)!.add(ym)
        if (!upTo || ym > upTo) upTo = ym
      }
      if (!data || data.length < 1000) break
    }
    const v = { have, upTo, docs }
    setSlipHave(v)
    return v
  }
  /** Không còn bảng lương đến tháng mới nhất của quán = đã nghỉ (ngày nghỉ = cuối tháng của bảng lương cuối cùng,
   *  hoặc Austritt trên bảng lương). Có bảng lương SAU ngày nghỉ = vẫn đang làm (bỏ ngày nghỉ). Áp cho mọi nhân viên. */
  const exitPlan = (rows: Row[], sh: { have: Map<string, Set<string>>; upTo: string | null }, res: SlipResult[] = []) => {
    const out: { e: Row; exit: string | null }[] = []
    if (!sh.upTo) return out
    for (const e of rows) {
      const ms = [...(sh.have.get(e.id) || [])].sort()
      const last = ms.at(-1)
      if (!last) continue
      const aus = res.filter((x) => x.eid === e.id && x.slip?.p.exit && x.period === last).map((x) => x.slip!.p.exit!)[0]
      if (e.exit_date) { if (last > e.exit_date.slice(0, 7) && !aus) out.push({ e, exit: null }); continue }
      if (e.entry_date && e.entry_date.slice(0, 7) > last) continue
      if (aus) out.push({ e, exit: aus })
      else if (last < sh.upTo) out.push({ e, exit: monthEnd(last) })
    }
    return out
  }
  async function applyExits(plan: { e: Row; exit: string | null }[]) {
    for (const x of plan) await supabase.from('nh_employees').update({ exit_date: x.exit }).eq('id', x.e.id)
    const left = plan.filter((x) => x.exit).length, back = plan.length - left
    if (plan.length) toast(T(`${left} người chuyển sang Đã nghỉ${back ? `, ${back} người trở lại Đang làm` : ''} theo bảng lương.`, `${left} als ausgeschieden markiert${back ? `, ${back} wieder aktiv` : ''}.`))
  }
  useEffect(() => { if (rid) load() }, [rid]) // eslint-disable-line
  useEffect(() => { const el = document.getElementById('root'); el?.classList.add('xwide'); return () => el?.classList.remove('xwide') }, [])
  // Thanh tìm kiếm dính ngay dưới thanh tiêu đề khi cuộn
  useLayoutEffect(() => {
    const top = document.querySelector('.top') as HTMLElement | null
    if (!top) return
    const upd = () => setStickTop(top.offsetHeight)
    upd()
    const ro = new ResizeObserver(upd); ro.observe(top)
    return () => ro.disconnect()
  }, [r])

  const all = useMemo(() => list || [], [list])
  const active = useMemo(() => all.filter((e) => isActive(e)), [all])
  const left = all.length - active.length
  /** Tên vị trí theo ngôn ngữ đang chọn (lưu bằng tiếng Đức trong hồ sơ) */
  const jobName = (v: string | null) => { if (!v) return ''; const j = jobInfo(v); return j ? (de ? j[0] : j[1]) : v }
  const jobCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of all) if (isActive(e)) { const k = e.job_title || '-'; m.set(k, (m.get(k) || 0) + 1) }
    return [...m.entries()].sort((a, b) => (a[0] === '-' ? 1 : b[0] === '-' ? -1 : b[1] - a[1] || a[0].localeCompare(b[0])))
  }, [all])
  const pnrNum = (e: Row) => (e.personnel_no && /\d/.test(e.personnel_no) ? Number(e.personnel_no.replace(/\D/g, '')) : -1)
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return all
      .filter((e) => (filter === 'all' ? true : filter === 'active' ? isActive(e) : !isActive(e)))
      .filter((e) => !ctype || e.employment_type === ctype)
      .filter((e) => !job || (e.job_title || '-') === job)
      .filter((e) => !s || fullName(e).toLowerCase().includes(s) || `${e.first_name} ${e.last_name}`.toLowerCase().includes(s) || (e.personnel_no || '').includes(s))
      .sort((a, b) => {
        const dk = (e: Row) => (filter === 'left' ? e.exit_date : e.entry_date) || ''
        const c = sort.k === 'pnr' ? pnrNum(a) - pnrNum(b)
          : sort.k === 'date' ? dk(a).localeCompare(dk(b))
          : sort.k === 'sig' ? (a.signature_at || (a.signature ? '0' : '')).localeCompare(b.signature_at || (b.signature ? '0' : '')) || pnrNum(b) - pnrNum(a)
          : sort.k === 'job' ? (jobName(a.job_title) || '\uffff').localeCompare(jobName(b.job_title) || '\uffff', 'de') || pnrNum(b) - pnrNum(a)
          : sort.k === 'ct' ? (CT_ORDER[a.employment_type || ''] ?? 9) - (CT_ORDER[b.employment_type || ''] ?? 9) || pnrNum(b) - pnrNum(a)
          : fullName(a).localeCompare(fullName(b), 'de')
        return sort.asc ? c : -c
      })
  }, [all, filter, ctype, job, sort, q, de])
  const sortHead = (k: Sort, label: string) => {
    const on = sort.k === k
    return (
      <span role="columnheader" aria-sort={on ? (sort.asc ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className={`st-sort${on ? ' on' : ''}`} onClick={() => setSort(on ? { k, asc: !sort.asc } : { k, asc: k === 'name' || k === 'ct' || k === 'job' })}>
          {label}<svg className="st-arr" viewBox="0 0 10 14" aria-hidden>{(!on || sort.asc) && <path d="M5 1 9 6H1z" />}{(!on || !sort.asc) && <path d="M5 13 1 8h8z" />}</svg>
        </button>
      </span>
    )
  }
  const base = filter === 'all' ? all.length : filter === 'active' ? active.length : left
  const expiring = active.filter((e) => { const d = permitDaysLeft(e.residence_permit_until); return d != null && d <= PERMIT_WARN_DAYS })

  if (!r || !canManage(role)) return null

  async function saveCompany() {
    const { data, error } = await supabase.from('nh_hr_settings').upsert({ restaurant_id: rid, company_name: (editCo || '').trim() || null }).select().single()
    if (error) { toast(errMsg(error)); return }
    setHs(data as HrSettings); setEditCo(null); toast(de ? 'Gespeichert' : 'Đã lưu')
  }

  async function importSlips(fl: FileList | File[]) {
    const files = Array.from(fl)
    if (!files.length) return
    setImp({ busy: true, prog: T('Đang đọc bảng lương…', 'Lohnabrechnungen werden gelesen…'), res: null })
    try {
      const { importMonthlyPayslips } = await import('../lib/payslipImport')
      let res = await importMonthlyPayslips(rid!, all, files, (d, n) => setImp({ busy: true, prog: `${d} / ${n}`, res: null }))
      // Người chưa có hồ sơ (người cũ): tự tạo hồ sơ rồi lưu phiếu (người dùng 30.12.2026)
      if (res.some((x) => x.status === 'nomatch')) res = await createFromSlips(res)
      setImp({ busy: false, prog: '', res })
      // Mọi nhân viên (cũ và sau này): hết bảng lương → Đã nghỉ
      const { data: rows } = await supabase.from('nh_employees').select('*').eq('restaurant_id', rid)
      await applyExits(exitPlan((rows || []) as Row[], await loadSlips(), res))
      load()
    } catch (x) { toast(errMsg(x)); setImp({ busy: false, prog: '', res: null }) }
  }
  /** Tạo hồ sơ từ bảng lương cho người chưa có, lưu phiếu. Không còn bảng lương đến tháng mới nhất của quán = đã nghỉ
   *  (ngày nghỉ = Austritt trên bảng lương, không có thì ngày cuối tháng của bảng lương cuối cùng). */
  async function createFromSlips(input: SlipResult[]): Promise<SlipResult[]> {
    const res = [...input]
    const nm = res.filter((x) => x.status === 'nomatch' && x.slip)
    if (!nm.length) return res
    setImp({ busy: true, prog: T('Đang tạo hồ sơ người cũ…', 'Akten werden angelegt…'), res: null })
    const { latestSlipMonth } = await import('../lib/slipHistory')
    const { sameName } = await import('../lib/payslipImport')
    const upTo = [await latestSlipMonth(rid!), ...res.map((x) => x.period)].filter(Boolean).sort().at(-1)!
    const groups: (typeof nm)[] = []
    for (const x of nm) {
      // Cùng mã (bảng lương mẫu hiện tại) hoặc cùng tên = cùng người
      const g = groups.find((g) => (!x.slip?.p.old && !g[0].slip?.p.old && !!x.pnr && Number(g[0].pnr) === Number(x.pnr)) || sameName(g[0].name, x.name))
      if (g) g.push(x); else groups.push([x])
    }
    let gi = 0
    for (const g of groups) {
      setImp({ busy: true, prog: `${T('Đang tạo hồ sơ', 'Akten anlegen')} ${++gi} / ${groups.length}`, res: null })
      // Mỗi tháng một phiếu (file có thể chứa trùng)
      const sl = [...new Map(g.map((x) => [x.slip!.p.period, x.slip!])).values()].sort((a, b) => a.p.period.localeCompare(b.p.period))
      const p = sl[sl.length - 1].p
      const withBase = [...sl].reverse().find((s) => (baseSalary(s.p) || 0) > 0)?.p
      const n = splitName(p.name)
      const exit = [...sl].reverse().map((s) => s.p.exit).find(Boolean) ?? (p.period < upTo ? monthEnd(p.period) : null)
      try {
        const { data: ins, error } = await supabase.from('nh_employees').insert({
          // Mã nhân viên của quán giữ nguyên từ 2019 (00007 năm 2019 vẫn là 00007): ghi đủ 5 chữ số như DATEV
          restaurant_id: rid, ...n, personnel_no: p.pnr ? (/^\d+$/.test(p.pnr) ? p.pnr.padStart(5, '0') : p.pnr) : null,
          address: p.address, birth_date: p.birth, tax_class: p.taxClass, pension_no: p.svNo,
          health_insurance: p.health, tax_id: p.taxId, bank_name: p.bank, company: p.employer,
          entry_date: sl.map((s) => s.p.entry).find(Boolean) ?? `${sl[0].p.period}-01`, exit_date: exit,
          employment_type: empTypeOf(withBase || p).employment_type, gross_monthly: withBase ? baseSalary(withBase) : null,
        }).select('id').single()
        let data: { id: string } | null = ins
        let have = new Set<string>()
        if (error) {
          // Mã nhân viên đã có (cùng người nhưng tên in khác, vd. đổi họ): gắn phiếu vào hồ sơ đó, bỏ tháng đã có
          if (error.code !== '23505' || !p.pnr) throw error
          const { data: ex } = await supabase.from('nh_employees').select('id,first_name,last_name').eq('restaurant_id', rid).eq('personnel_no', /^\d+$/.test(p.pnr) ? p.pnr.padStart(5, '0') : p.pnr).maybeSingle()
          if (!ex) throw error
          if (!sameName(`${ex.first_name} ${ex.last_name}`, p.name)) {
            // Mã cũ được dùng lại cho người khác: tạo hồ sơ riêng không mã, ghi mã cũ vào ghi chú
            const { data: ins2, error: e2 } = await supabase.from('nh_employees').insert({
              restaurant_id: rid, ...n, personnel_no: null, note: `Pers.-Nr. ${p.pnr} (frühere Abrechnung)`, address: p.address, birth_date: p.birth, tax_class: p.taxClass,
              pension_no: p.svNo, health_insurance: p.health, tax_id: p.taxId, company: p.employer,
              entry_date: sl.map((s) => s.p.entry).find(Boolean) ?? `${sl[0].p.period}-01`, exit_date: exit,
            }).select('id').single()
            if (e2) throw e2
            data = ins2
          } else data = { id: ex.id }
        }
        if (!data) throw new Error('insert')
        if (data.id !== ins?.id) { const { data: ds } = await supabase.from('nh_employee_docs').select('period').eq('employee_id', data.id).eq('kind', 'payslip'); have = new Set((ds || []).map((d: { period: string | null }) => (d.period || '').slice(0, 7))) }
        for (const s of sl) {
          if (have.has(s.p.period)) continue
          const path = await uploadHrFile(rid!, data.id, s.blob, `Lohnabrechnung_${s.p.period}.pdf`)
          const { error: de2 } = await supabase.from('nh_employee_docs').insert({ restaurant_id: rid, employee_id: data.id, kind: 'payslip', title: `Lohnabrechnung_${s.p.period}.pdf`, period: s.p.period, path })
          if (de2) throw de2
        }
        const who = [n.last_name, n.first_name].filter(Boolean).join(', ')
        for (const x of g) res[res.indexOf(x)] = { ...x, status: 'saved', eid: data.id, employee: `${who} · ${T('hồ sơ mới', 'neue Akte')}${exit ? ` · ${T('đã nghỉ', 'ausgeschieden')} ${dmy(exit)}` : ''}` }
      } catch (x) { for (const y of g) res[res.indexOf(y)] = { ...y, status: 'error', msg: errMsg(x) } }
    }
    return res
  }
  // Bảng lương có tháng TRƯỚC ngày vào làm của người được gắn: có thể bị gắn nhầm (bảng lương cũ trùng Pers.-Nr.)
  // Phiếu đã kiểm tra là đúng người: nhớ trong trình duyệt (kèm ngày Eintritt in trên phiếu)
  const okKey = (id: string) => `nh-slip-ok:${id}`
  const okEntry = (id: string) => { const v = localStorage.getItem(okKey(id)); return v == null ? undefined : v } // '' = đúng người, không có Eintritt
  void okTick
  const early = !slipHave ? [] : slipHave.docs.filter((d) => { const e = all.find((x) => x.id === d.employee_id); return !!e?.entry_date && d.ym < e.entry_date.slice(0, 7) })
  const suspect = early.filter((d) => okEntry(d.id) === undefined)
  // Đúng người nhưng hồ sơ ghi ngày vào làm muộn hơn bảng lương (vd. đổi sang GmbH 02/2026): đề nghị lấy ngày theo bảng lương
  const entryFix = (() => {
    const m = new Map<string, { e: Row; date: string }>()
    for (const d of early) {
      const v = okEntry(d.id)
      if (v === undefined) continue
      const e = all.find((x) => x.id === d.employee_id)!
      const date = v || `${d.ym}-01`
      if (date < (e.entry_date || '9999') && (!m.has(e.id) || date < m.get(e.id)!.date)) m.set(e.id, { e, date })
    }
    return [...m.values()]
  })()
  async function applyEntryFix() {
    for (const x of entryFix) await supabase.from('nh_employees').update({ entry_date: x.date }).eq('id', x.e.id)
    toast(T(`Đã cập nhật ngày vào làm cho ${entryFix.length} người`, `Eintritt für ${entryFix.length} Mitarbeiter aktualisiert`))
    load()
  }
  /** Đọc lại toàn bộ bảng lương đã lưu: phiếu nào không đúng tên người được gắn thì chuyển sang đúng người (hoặc tạo hồ sơ),
   *  rồi lấy lại ngày vào làm (Eintritt sớm nhất in trên bảng lương) và ngày nghỉ của mọi nhân viên (người dùng 30.12.2026) */
  async function fixSuspect() {
    if (!slipHave) return
    setFixing('…')
    const { readPayslips, sameName, matchEmployee } = await import('../lib/payslipImport')
    type Info = { n: string; p: string; e: string | null; x: string | null }
    const info = new Map<string, Info>()
    let i = 0, fail = 0, moved = 0, created = 0, dates = 0
    for (const d of slipHave.docs) {
      setFixing(`${T('đọc', 'lese')} ${++i} / ${slipHave.docs.length}`)
      const ck = `nh-slip-info:v1:${d.id}`
      const c = localStorage.getItem(ck)
      if (c) { try { info.set(d.id, JSON.parse(c)); continue } catch { /* đọc lại */ } }
      const { data } = await supabase.storage.from(HR_BUCKET).download(d.path)
      const sl = data ? (await readPayslips([new File([data], 'slip.pdf', { type: 'application/pdf' })]).catch(() => [])).find((s) => s.p.period === d.ym) : undefined
      if (!sl) { fail++; continue }
      const v: Info = { n: sl.p.name, p: sl.p.pnr, e: sl.p.entry, x: sl.p.exit }
      localStorage.setItem(ck, JSON.stringify(v)); info.set(d.id, v)
    }
    // 1) Phiếu gắn nhầm người
    const owner = new Map(slipHave.docs.map((d) => [d.id, d.employee_id]))
    const people = [...all]
    const fresh: { name: string; pnr: string; docs: string[] }[] = []
    for (const d of slipHave.docs) {
      const v = info.get(d.id); const e = people.find((x) => x.id === d.employee_id)
      if (!v || !e || !v.n.trim() || sameName(`${e.first_name} ${e.last_name}`, v.n)) continue
      const to = matchEmployee(people.filter((x) => x.id !== e.id), v.p, v.n, true)
      if (to) { owner.set(d.id, to.id); continue }
      const g = fresh.find((f) => sameName(f.name, v.n))
      if (g) g.docs.push(d.id); else fresh.push({ name: v.n, pnr: v.p, docs: [d.id] })
    }
    for (const f of fresh) {
      setFixing(T('tạo hồ sơ…', 'Akten…'))
      const pn = /^\d+$/.test(f.pnr) ? f.pnr.padStart(5, '0') : f.pnr
      const free = !people.some((x) => x.personnel_no === pn)
      const { data, error } = await supabase.from('nh_employees').insert({ restaurant_id: rid, ...splitName(f.name), personnel_no: free ? pn : null, note: free ? null : `Pers.-Nr. ${f.pnr} (frühere Abrechnung)` }).select('*').single()
      if (error || !data) { fail += f.docs.length; continue }
      people.push(data as Row); created++
      for (const id of f.docs) owner.set(id, data.id)
    }
    for (const d of slipHave.docs) {
      const to = owner.get(d.id)
      if (to && to !== d.employee_id) { const r = await supabase.from('nh_employee_docs').update({ employee_id: to }).eq('id', d.id); if (!r.error) moved++ }
    }
    // 2) Ngày vào làm / ngày nghỉ theo bảng lương
    const upTo = slipHave.upTo
    for (const e of people) {
      const ds = slipHave.docs.filter((d) => owner.get(d.id) === e.id).sort((a, b) => a.ym.localeCompare(b.ym))
      if (!ds.length) continue
      // Eintritt in trên phiếu (bỏ số đọc sai: Eintritt sau tháng của chính phiếu đó)
      const entries = ds.map((d) => { const v = info.get(d.id)?.e; return v && v.slice(0, 7) <= d.ym ? v : null }).filter((x): x is string => !!x).sort()
      const entry = entries[0] ?? `${ds[0].ym}-01`
      const last = ds[ds.length - 1]
      const aus = info.get(last.id)?.x ?? null
      const exit = aus ?? (upTo && last.ym < upTo ? monthEnd(last.ym) : null)
      if (entry !== e.entry_date || exit !== (e.exit_date ?? null)) {
        const { error } = await supabase.from('nh_employees').update({ entry_date: entry, exit_date: exit }).eq('id', e.id)
        if (!error) dates++
      }
    }
    setFixing(null); setOkTick((x) => x + 1)
    toast(T(`Đọc lại xong: ${moved} phiếu chuyển sang đúng người, ${created} hồ sơ mới, ${dates} người cập nhật ngày vào làm / nghỉ${fail ? `, ${fail} phiếu không đọc được` : ''}.`, `${moved} verschoben, ${created} neue Akten, ${dates} Daten aktualisiert${fail ? `, ${fail} unlesbar` : ''}.`))
    load()
  }
  const exitTodo = slipHave ? exitPlan(all, slipHave) : []
  // Mã nhân viên còn trống từ 1 đến mã lớn nhất (người chưa có hồ sơ / chưa tải bảng lương)
  const pnrGaps = (() => {
    const ns = new Set(all.map((e) => (e.personnel_no && /^\d+$/.test(e.personnel_no) ? Number(e.personnel_no) : 0)).filter((n) => n > 0 && n < 100000))
    const max = Math.max(0, ...ns)
    const out: number[] = []
    for (let i = 1; i < max; i++) if (!ns.has(i)) out.push(i)
    return out
  })()
  const missing = !slipHave?.upTo ? [] : all
    .map((e) => ({ e, m: missingMonths(e, slipHave.have.get(e.id) || new Set(), slipHave.upTo!) }))
    .filter((x) => x.m.length || !x.e.entry_date)
    .sort((a, b) => b.m.length - a.m.length)
  const initials = (e: Row) => [e.first_name, e.last_name].map((x) => (x || '').trim()[0] || '').join('').toUpperCase() || '?'
  const stat = (k: Filter, icon: keyof typeof SI, n: number, l: string) => (
    <button className={`st-stat ${k}${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)} aria-pressed={filter === k}>
      <SIcon k={icon} /><b>{list ? n : '–'}</b><span>{l}</span>
    </button>
  )

  return (
    <>
      <Top title={T('Nhân viên', 'Mitarbeiter')} sub={hs?.company_name || r.name} back={`/r/${rid}/hr`}
        right={<div className="hd-right"><LangSwitch /><button className="btn st-gear" onClick={() => setEditCo(hs?.company_name || '')} aria-label={T('Cài đặt', 'Einstellungen')} title={T('Cài đặt', 'Einstellungen')}><SIcon k="gear" /></button></div>} />
      <div className="page st">
        <div className="st-stats">
          {stat('all', 'users', all.length, T('Tổng nhân viên', 'Mitarbeiter gesamt'))}
          {stat('active', 'active', active.length, T('Đang làm', 'Aktiv'))}
          {stat('left', 'left', left, T('Đã nghỉ', 'Ausgeschieden'))}
        </div>
        <div className="st-types">
          {(['vollzeit', 'teilzeit', 'minijob'] as EmpType[]).map((k) => (
            <button key={k} className={`st-type${filter === 'active' && ctype === k ? ' on' : ''}`} onClick={() => { const on = filter === 'active' && ctype === k; setFilter('active'); setCtype(on ? '' : k) }}
              title={T('Nhân viên đang làm theo loại hợp đồng', 'Aktive Mitarbeiter nach Beschäftigungsart')}>
              <span className={`dot ct-${k}`} /><span className="st-type-l">{EMP_TYPES[k][li]}</span><b className={`ct ct-${k}`}>{list ? active.filter((e) => e.employment_type === k).length : '–'}</b>
            </button>
          ))}
        </div>

        {list && jobCounts.length > 0 && (
          <div className="st-jobs" role="group" aria-label={T('Số người theo vị trí', 'Mitarbeiter nach Tätigkeit')}>
            {jobCounts.map(([k, n]) => (
              <button key={k} className={`st-job${filter === 'active' && job === k ? ' on' : ''}${k === '-' ? ' none' : ''}`} onClick={() => { const on = filter === 'active' && job === k; setFilter('active'); setJob(on ? '' : k) }}
                title={T('Nhân viên đang làm theo vị trí', 'Aktive Mitarbeiter nach Tätigkeit')}>
                <span>{k === '-' ? T('Chưa ghi vị trí', 'Ohne Tätigkeit') : jobName(k)}</span><b>{n}</b>
              </button>
            ))}
          </div>
        )}

        {expiring.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            {T('Giấy phép cư trú sắp hết hạn:', 'Aufenthaltstitel läuft bald ab:')}{' '}
            {expiring.map((e, i) => { const d = permitDaysLeft(e.residence_permit_until)!; return <span key={e.id}>{i > 0 && ', '}<b>{fullName(e)}</b> ({dmy(e.residence_permit_until)}{d < 0 ? T(', đã hết hạn', ', abgelaufen') : ''})</span> })}
          </div>
        )}

        {exitTodo.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            {T(`${exitTodo.filter((x) => x.exit).length} người không còn bảng lương đến ${slipHave!.upTo!.slice(5)}/${slipHave!.upTo!.slice(0, 4)} nhưng vẫn ở Đang làm`, `${exitTodo.filter((x) => x.exit).length} ohne Abrechnung bis ${slipHave!.upTo!.slice(5)}/${slipHave!.upTo!.slice(0, 4)}, noch aktiv`)}
            {exitTodo.some((x) => !x.exit) && T(`, ${exitTodo.filter((x) => !x.exit).length} người có bảng lương sau ngày nghỉ`, `, ${exitTodo.filter((x) => !x.exit).length} mit Abrechnung nach Austritt`)}
            : {exitTodo.map((x) => `${fullName(x.e)}${x.exit ? ` (${dmy(x.exit)})` : ''}`).join(', ')}.{' '}
            <button className="btn" onClick={async () => { await applyExits(exitTodo); load() }}>{T('Cập nhật theo bảng lương', 'Laut Abrechnungen übernehmen')}</button>
          </div>
        )}
        {entryFix.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            {T(`${entryFix.length} người có bảng lương từ trước ngày vào làm ghi trong hồ sơ`, `${entryFix.length} Mitarbeiter mit Abrechnungen vor dem Eintritt laut Akte`)}: {entryFix.map((x) => `${fullName(x.e)} (${dmy(x.e.entry_date)} → ${dmy(x.date)})`).join(', ')}.{' '}
            <button className="btn" onClick={applyEntryFix}>{T('Lấy ngày vào làm theo bảng lương', 'Eintritt laut Abrechnung übernehmen')}</button>
          </div>
        )}
        {suspect.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            ⚠ {T(`${suspect.length} bảng lương có tháng trước ngày vào làm của người được gắn, có thể bị gắn nhầm người (bảng lương cũ trùng mã nhân viên).`, `${suspect.length} Abrechnungen liegen vor dem Eintritt der zugeordneten Person (evtl. falsch zugeordnet).`)}{' '}
            <button className="btn" disabled={!!fixing} onClick={fixSuspect}>{fixing ? `${T('Đang kiểm tra', 'Prüfe')} ${fixing}` : T('Đọc lại toàn bộ bảng lương', 'Alle Abrechnungen neu prüfen')}</button>
          </div>
        )}
        {list && pnrGaps.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            {T(`Chưa có hồ sơ cho ${pnrGaps.length} mã nhân viên`, `Keine Akte für ${pnrGaps.length} Personal-Nr.`)}: {pnrGaps.map((n) => String(n).padStart(5, '0')).join(', ')}
          </div>
        )}
        {missing.length > 0 && (
          <div className="alert warn" style={{ margin: 0 }}>
            <button className="ghost" style={{ padding: 0, textAlign: 'left', width: '100%' }} onClick={() => setShowMiss(!showMiss)} aria-expanded={showMiss}>
              ⚠ {T(`${missing.length} nhân viên còn thiếu bảng lương (tính từ ngày vào làm đến ${slipHave!.upTo!.slice(5)}/${slipHave!.upTo!.slice(0, 4)}, cả người đã nghỉ)`, `${missing.length} Mitarbeiter mit fehlenden Lohnabrechnungen (ab Eintritt bis ${slipHave!.upTo!.slice(5)}/${slipHave!.upTo!.slice(0, 4)}, inkl. Ausgeschiedene)`)} {showMiss ? '▴' : '▾'}
            </button>
            <div style={{ marginTop: 6 }}><button className="btn" disabled={!!fixing} onClick={fixSuspect}>{fixing ? `${T('Đang kiểm tra', 'Prüfe')} ${fixing}` : T('Đọc lại toàn bộ bảng lương, sửa ngày vào làm / nghỉ', 'Alle Abrechnungen neu prüfen, Ein-/Austritt korrigieren')}</button></div>
            {showMiss && <div className="list" style={{ marginTop: 8 }}>
              {missing.map(({ e, m }) => (
                <button key={e.id} className="it" style={{ width: '100%', textAlign: 'left' }} onClick={() => nav(`/r/${rid}/hr/${e.id}?tab=docs`)}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="t">{e.personnel_no ? `${e.personnel_no} · ` : ''}{fullName(e) || '—'}{!isActive(e) && <span className="tag err" style={{ marginLeft: 6 }}>{T('Đã nghỉ', 'Ausgeschieden')}</span>}</div>
                    <div className="small">{e.entry_date ? <>{T('Thiếu', 'Fehlt')} {m.length} {T('tháng', 'Monat(e)')}: {fmtMonths(m)}</> : T('Chưa có ngày vào làm trong hồ sơ', 'Kein Eintrittsdatum in der Akte')}</div>
                  </div>
                </button>
              ))}
            </div>}
          </div>
        )}

        <div className="st-ctrl" style={{ top: stickTop }}>
          <div className="st-head">
            <h2>{T('Hồ sơ nhân viên', 'Personalakten')}</h2>
            <button className="st-btn" onClick={() => setImp({ busy: false, prog: '', res: null })}><SIcon k="upload" /><span>{T('Tải bảng lương', 'Lohnabrechnungen')}</span></button>
            <button className="st-btn primary" onClick={() => nav(`/r/${rid}/hr/new`)}><SIcon k="plus" /><span>{T('Thêm nhân viên', 'Neuer Mitarbeiter')}</span></button>
          </div>
          <div className="st-search">
            <SIcon k="search" />
            <input type="search" placeholder={T('Tìm họ tên hoặc mã nhân viên…', 'Name oder Personal-Nr. suchen…')} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>

        {!list ? <Spinner /> : (
          <div className="st-table" role="table">
            <div className="st-tr st-th" role="row">
              {sortHead('pnr', T('Mã NV', 'Pers.-Nr.'))}
              {sortHead('name', T('Họ và tên', 'Name'))}
              {sortHead('job', T('Vị trí', 'Tätigkeit'))}
              {sortHead('ct', T('Hợp đồng', 'Beschäftigung'))}
              {sortHead('date', filter === 'left' ? T('Ngày nghỉ', 'Austritt') : T('Ngày vào làm', 'Eintritt'))}
              {sortHead('sig', T('Chữ ký', 'Unterschrift'))}
              <span />
            </div>
            {shown.map((e) => {
              const on = isActive(e)
              const d = permitDaysLeft(e.residence_permit_until)
              const ct = e.employment_type
              const date = filter === 'left' ? e.exit_date : e.entry_date
              // Chữ ký nhân viên (dùng cho Trinkgeld, Quittung…): đã ký / đã gửi link / chưa ký (người dùng yêu cầu 04.12.2026)
              const sig = e.signature
                ? <span className="st-sig ok" title={T('Đã ký', 'Unterschrieben')}>✓ {e.signature_at ? dmy(e.signature_at.slice(0, 10)) : T('Đã ký', 'Unterschrieben')}</span>
                : e.sign_token ? <span className="st-sig warn">{T('Đã gửi link', 'Link gesendet')}</span>
                : <span className="st-sig no">{T('Chưa ký', 'Fehlt')}</span>
              return (
                <button key={e.id} className="st-tr" role="row" onClick={() => nav(`/r/${rid}/hr/${e.id}`)}>
                  <span className="st-pnr">{e.personnel_no || '—'}</span>
                  <span className="st-name">
                    <span className="st-av">{photos[e.id] ? <img src={photos[e.id]} alt="" /> : initials(e)}</span>
                    <span className="st-nm">
                      <b>{fullName(e) || '—'}</b>
                      {!on && filter !== 'left' && <span className="tag err">{T('Đã nghỉ', 'Ausgeschieden')}</span>}
                      {on && d != null && d <= PERMIT_WARN_DAYS && <span className={`tag ${d < 0 ? 'err' : 'warn'}`}>{T('Cư trú', 'Aufenthalt')} {dmy(e.residence_permit_until)}</span>}
                      <span className="st-m">
                        <span className="st-pnr">{e.personnel_no || '—'}</span>
                        <span className={`ct ct-${ct || 'none'}`}>{ct ? EMP_TYPES[ct][li] : T('Chưa rõ hợp đồng', 'Ohne Angabe')}</span>
                        <span className="st-md">{date ? dmy(date) : ''}</span>
                        {e.job_title && <span className="st-mj">{jobName(e.job_title)}</span>}
                        <span className="st-ms">{T('Chữ ký', 'Unterschrift')}: {sig}</span>
                      </span>
                    </span>
                  </span>
                  <span className={`st-job-c${e.job_title ? '' : ' muted'}`}>{jobName(e.job_title) || '—'}</span>
                  <span className={`st-ct ct ct-${ct || 'none'}`}>{ct ? EMP_TYPES[ct][li] : '—'}</span>
                  <span className="st-date">{date ? dmy(date) : '—'}</span>
                  <span className="st-sigc">{sig}</span>
                  <span className="st-act">
                    <span role="button" tabIndex={0} className="st-wa" title={T('Gửi thông tin qua WhatsApp', 'Infos per WhatsApp senden')} aria-label={T('Gửi thông tin qua WhatsApp', 'Infos per WhatsApp senden')}
                      onClick={(ev) => { ev.stopPropagation(); setWa(e) }} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); setWa(e) } }}><SIcon k="wa" /></span>
                    <span className="st-chev"><SIcon k="chev" /></span>
                  </span>
                </button>
              )
            })}
            {!shown.length && <div className="st-empty">{all.length ? T('Không có nhân viên phù hợp', 'Keine passenden Einträge') : T('Chưa có nhân viên', 'Noch keine Mitarbeiter')}</div>}
          </div>
        )}
        {list && <div className="st-foot">{T('Hiển thị', 'Angezeigt:')} {shown.length} / {base} {T('nhân viên', 'Mitarbeiter')}</div>}
      </div>

      <Sheet open={imp != null} onClose={() => !imp?.busy && setImp(null)} title={T('Tải bảng lương hằng tháng', 'Monatliche Lohnabrechnungen')}>
        {imp && <>
          <p className="small muted" style={{ marginTop: 0 }}>{T('Chọn file PDF hoặc ZIP bảng lương DATEV (một hoặc nhiều tháng, nhiều nhân viên). Mỗi phiếu tự lưu vào giấy tờ của đúng nhân viên theo mã nhân viên (Personal-Nr.). Phiếu đã có sẽ bỏ qua.', 'DATEV-Lohnabrechnungen als PDF oder ZIP. Jede Abrechnung wird anhand der Personal-Nr. dem Mitarbeiter zugeordnet. Bereits vorhandene werden übersprungen.')}</p>
          <label className={`btn block drop${imp.busy ? ' disabled' : ''}`} {...dropProps((fl) => importSlips(fl), imp.busy)}>
            {imp.busy ? imp.prog : T('Chọn file bảng lương (PDF / ZIP)', 'Dateien wählen (PDF / ZIP)')}
            <span className="drop-hint">{T('hoặc kéo thả file vào đây', 'oder Dateien hierher ziehen')}</span>
            <input type="file" accept="application/pdf,.pdf,.zip" multiple hidden disabled={imp.busy} onChange={(ev) => { importSlips(ev.target.files || []); ev.target.value = '' }} />
          </label>
          {imp.res && (() => {
            const c = (st: SlipResult['status']) => imp.res!.filter((x) => x.status === st)
            const saved = c('saved'), exists = c('exists'), nomatch = c('nomatch'), errs = c('error')
            const mm = (p: string) => `${p.slice(5, 7)}/${p.slice(0, 4)}`
            return <div style={{ marginTop: 12 }}>
              {!imp.res.length && <div className="alert warn">{T('Không tìm thấy bảng lương DATEV trong file.', 'Keine DATEV-Lohnabrechnung gefunden.')}</div>}
              {saved.length > 0 && <div className="alert ok">{T(`Đã lưu ${saved.length} bảng lương`, `${saved.length} Abrechnungen gespeichert`)}</div>}
              {exists.length > 0 && <div className="small muted" style={{ marginBottom: 8 }}>{T(`${exists.length} phiếu đã có, bỏ qua.`, `${exists.length} bereits vorhanden, übersprungen.`)}</div>}
              {(nomatch.length > 0 || errs.length > 0) && <div className="alert warn">{T('Chưa lưu được:', 'Nicht gespeichert:')}</div>}

              <div className="list">
                {[...nomatch, ...errs, ...saved].map((x, i) => (
                  <div key={i} className="it">
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="t">{x.employee || x.name || '—'}</div>
                      <div className="small muted">{mm(x.period)} · Pers.-Nr. {x.pnr}{x.status === 'nomatch' ? ` · ${T('chưa có hồ sơ nhân viên này', 'keine Personalakte')}` : x.msg ? ` · ${x.msg}` : ''}</div>
                    </div>
                    <span className={`tag ${x.status === 'saved' ? 'ok' : 'warn'}`}>{x.status === 'saved' ? T('đã lưu', 'gespeichert') : x.status === 'nomatch' ? T('không khớp', 'keine Zuordnung') : T('lỗi', 'Fehler')}</span>
                  </div>
                ))}
              </div>
            </div>
          })()}
        </>}
      </Sheet>

      <WorkInfoSheet emp={wa} company={hs?.company_name || r.name} uiDe={de} onClose={() => setWa(null)} />

      <Sheet open={editCo != null} onClose={() => setEditCo(null)} title={T('Công ty của nhà hàng', 'Firma des Restaurants')}>
        <label className="f"><span>{T('Tên công ty (Firma), in trên giấy tờ nhân viên', 'Firma (erscheint im Personalbogen)')}</span>
          <input value={editCo || ''} onChange={(e) => setEditCo(e.target.value)} placeholder="Vietbowl Mitte GmbH" /></label>
        <button className="primary block" onClick={saveCompany}>{T('Lưu', 'Speichern')}</button>
      </Sheet>
    </>
  )
}
