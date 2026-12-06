// Quittung trả lương tiền mặt (Barauszahlung Lohn): viết, xem PDF, lưu vào giấy tờ nhân viên, tự ghi Kassenbuch.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { errMsg, supabase } from '../lib/supabase'
import { canManage, useRole } from '../lib/app'
import { useLang } from '../lib/i18n'
import { Money, Sheet, Top, toast, useRestaurant } from '../components/ui'
import { LangSwitch } from '../components/LangSwitch'
import { MonthBar } from '../components/MonthBar'
import PdfSheet from '../components/PdfSheet'
import { download } from '../lib/pdf'
import { dmy, eur, thisMonth, todayIso } from '../lib/format'
import { fullName, HR_BUCKET, isActive, uploadHrFile, type Employee } from '../lib/hr'

interface Row { id: string; employee_id: string; receipt_no: string; lohn_period: string; paid_on: string; amount: number; note: string | null; cash_move_id: string | null; doc_path: string | null }
type Emp = Employee & { id: string }

const prevMonth = (p: string) => { const [y, m] = p.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}` }
const KONTO = '1755' // SKR03 Lohn- und Gehaltsverrechnung

export default function WageReceipts() {
  const { rid } = useParams()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const de = useLang().lang === 'de'
  const T = (vi: string, g: string) => (de ? g : vi)
  const [period, setPeriod] = useState(thisMonth())
  const [rows, setRows] = useState<Row[] | null>(null)
  const [emps, setEmps] = useState<Emp[]>([])
  const [form, setForm] = useState<{ emp: string; lohn: string; paid: string; amount: number; note: string; kb: boolean; sig: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<{ blob: Blob; name: string } | null>(null)
  // Số tiền theo bảng lương DATEV đã lưu của nhân viên (tháng lương đã chọn)
  const [slip, setSlip] = useState<{ state: 'loading' | 'none' | 'ok'; payout?: number | null; net?: number | null; paid?: number } | null>(null)

  const load = useCallback(async () => {
    if (!rid) return
    const [y, m] = period.split('-').map(Number)
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
    const { data, error } = await supabase.from('nh_wage_receipts').select('*').eq('restaurant_id', rid).gte('paid_on', `${period}-01`).lte('paid_on', end).order('receipt_no', { ascending: false })
    if (error) { toast(errMsg(error)); setRows([]); return }
    setRows((data || []) as Row[])
  }, [rid, period])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (!rid) return
    supabase.from('nh_employees').select('*').eq('restaurant_id', rid).then(({ data }) => setEmps(((data || []) as Emp[]).sort((a, b) => fullName(a).localeCompare(fullName(b), 'de'))))
  }, [rid])
  const byId = useMemo(() => new Map(emps.map((e) => [e.id, e])), [emps])
  // Người nhận lương tiền mặt (Barzahlung) lên đầu, sau đó người đang làm; người đã nghỉ cuối danh sách
  const choices = useMemo(() => [...emps].sort((a, b) => {
    const k = (e: Emp) => (/bar/i.test(e.bank_name || '') ? 0 : isActive(e) ? 1 : 2)
    return k(a) - k(b) || fullName(a).localeCompare(fullName(b), 'de')
  }), [emps])

  const fEmp = form?.emp || '', fLohn = form?.lohn || ''
  useEffect(() => {
    if (!rid || !fEmp || !fLohn) { setSlip(null); return }
    let stop = false
    setSlip({ state: 'loading' })
    ;(async () => {
      const [docs, prev] = await Promise.all([
        supabase.from('nh_employee_docs').select('path, title').eq('employee_id', fEmp).eq('kind', 'payslip').eq('period', fLohn),
        supabase.from('nh_wage_receipts').select('amount').eq('employee_id', fEmp).eq('lohn_period', fLohn),
      ])
      const paid = ((prev.data || []) as { amount: number }[]).reduce((a, x) => a + Number(x.amount), 0)
      const list = ((docs.data || []) as { path: string; title: string | null }[]).filter((d) => !/^Quittung/i.test(d.title || '') && /\.pdf$/i.test(d.path))
      let found: { payout: number | null; net: number | null } | null = null
      if (list.length) {
        const { readPayslips } = await import('../lib/payslipImport')
        for (const d of list) {
          const { data } = await supabase.storage.from(HR_BUCKET).download(d.path)
          if (!data) continue
          const slips = await readPayslips([new File([data], 'slip.pdf', { type: 'application/pdf' })]).catch(() => [])
          const sl = slips.find((x) => x.p.period === fLohn) || slips[0]
          if (sl) { found = { payout: sl.p.payout, net: sl.p.net }; break }
        }
      }
      if (stop) return
      if (!found) { setSlip({ state: 'none', paid }); return }
      setSlip({ state: 'ok', ...found, paid })
      const due = Math.round(((found.payout ?? found.net ?? 0) - paid) * 100) / 100
      if (due > 0) setForm((f) => (f && f.emp === fEmp && f.lohn === fLohn && !f.amount ? { ...f, amount: due } : f))
    })().catch(() => { if (!stop) setSlip({ state: 'none' }) })
    return () => { stop = true }
  }, [rid, fEmp, fLohn])

  if (!r || !canManage(role)) return null

  async function company() {
    const { data } = await supabase.from('nh_inv_company').select('*').eq('restaurant_id', rid!).maybeSingle()
    return (data || { name: r!.name, street: '', zip: '', city: '', logo_url: null }) as import('../hoadon/types').Company
  }
  async function makePdf(w: Row, useSig: boolean) {
    const e = byId.get(w.employee_id)
    if (!e) throw new Error(T('Không tìm thấy nhân viên', 'Mitarbeiter nicht gefunden'))
    const { renderQuittung } = await import('../lohn/QuittungPdf')
    const blob = await renderQuittung({ company: await company(), emp: { id: e.id, first_name: e.first_name, last_name: e.last_name, personnel_no: e.personnel_no }, w, useSig })
    return { blob, name: `Quittung_${w.receipt_no}_${e.last_name || e.first_name}_${w.lohn_period}.pdf` }
  }

  async function save() {
    if (!form) return
    if (!form.emp) { toast(T('Chọn nhân viên', 'Mitarbeiter wählen')); return }
    if (!(form.amount > 0)) { toast(T('Nhập số tiền', 'Betrag eingeben')); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('nh_wage_receipt_add', { p_rid: rid, p_emp: form.emp, p_period: form.lohn, p_paid_on: form.paid, p_amount: form.amount, p_note: form.note, p_kassenbuch: form.kb, p_konto: KONTO })
      if (error) throw error
      const w = data as Row
      const pdf = await makePdf(w, form.sig)
      // Lưu PDF vào giấy tờ của nhân viên (thư mục Bảng lương)
      try {
        const path = await uploadHrFile(rid!, w.employee_id, pdf.blob, pdf.name)
        await supabase.from('nh_employee_docs').insert({ restaurant_id: rid, employee_id: w.employee_id, kind: 'payslip', title: pdf.name, period: w.lohn_period, path })
        await supabase.from('nh_wage_receipts').update({ doc_path: path }).eq('id', w.id)
      } catch (e) { toast(errMsg(e)) }
      setForm(null); setView(pdf); load()
      // Kassenbuch được phép âm (chưa khoá), chỉ cảnh báo
      if (w.cash_move_id) {
        const end = new Date(Date.UTC(+w.paid_on.slice(0, 4), +w.paid_on.slice(5, 7), 0)).toISOString().slice(0, 10)
        const { data: low } = await supabase.from('nh_kassenbuch').select('saldo, entry_date').eq('restaurant_id', rid!).gte('entry_date', w.paid_on).lte('entry_date', end).order('saldo').limit(1)
        const lo = low?.[0]
        if (lo && Number(lo.saldo) < 0) alert(T(`⚠ Đã lưu. Kassenbuch bị âm: ${eur(Number(lo.saldo))} ngày ${dmy(lo.entry_date)}. Nhớ ghi Bankabhebung/Einlage hoặc tải đủ Z-Bon trước khi khoá Kassenbuch.`, `⚠ Gespeichert. Kassenbestand negativ: ${eur(Number(lo.saldo))} am ${dmy(lo.entry_date)}. Vor dem Sperren Bankabhebung/Einlage buchen.`))
      }
    } catch (e) {
      const m = errMsg(e)
      toast(/NH_WR_LOCKED/.test(m) ? T('Tháng đã khoá sổ', 'Monat ist abgeschlossen') : m.replace(/^NH_WR_\w+:\s*/, ''))
    }
    setBusy(false)
  }
  async function open(w: Row) {
    setBusy(true)
    try {
      if (w.doc_path) {
        const { data } = await supabase.storage.from(HR_BUCKET).download(w.doc_path)
        if (data) { setView({ blob: new Blob([data], { type: 'application/pdf' }), name: w.doc_path.split('/').pop() || 'Quittung.pdf' }); setBusy(false); return }
      }
      setView(await makePdf(w, false))
    } catch (e) { toast(errMsg(e)) }
    setBusy(false)
  }
  async function del(w: Row) {
    if (!confirm(T(`Xoá Quittung ${w.receipt_no}? Dòng trong Kassenbuch cũng bị xoá.`, `Quittung ${w.receipt_no} löschen? Der Kassenbuch-Eintrag wird ebenfalls gelöscht.`))) return
    const { error } = await supabase.rpc('nh_wage_receipt_del', { p_id: w.id })
    if (error) toast(/NH_WR_LOCKED/.test(error.message) ? T('Tháng đã khoá sổ, không xoá được', 'Monat abgeschlossen') : errMsg(error)); else load()
  }

  const total = (rows || []).reduce((a, w) => a + Number(w.amount), 0)
  return (
    <>
      <Top title={T('Quittung trả lương tiền mặt', 'Quittungen Lohn bar')} sub={r.name} back={`/r/${rid}/hr`} right={<LangSwitch />} />
      <div className="page">
        <MonthBar value={period} onChange={setPeriod} />
        <button className="primary block" style={{ marginBottom: 12 }} onClick={() => setForm({ emp: '', lohn: prevMonth(thisMonth()), paid: todayIso(), amount: 0, note: '', kb: true, sig: true })}>＋ {T('Viết Quittung mới', 'Neue Quittung')}</button>
        <div className="list">
          {rows === null ? <div className="it muted">…</div> : !rows.length ? <div className="it muted">{T('Chưa có Quittung trong tháng này', 'Keine Quittungen in diesem Monat')}</div> : rows.map((w) => {
            const e = byId.get(w.employee_id)
            return (
              <div key={w.id} className="it row between" style={{ gap: 8 }}>
                <button className="ghost" style={{ flex: 1, textAlign: 'left', padding: 0 }} disabled={busy} onClick={() => open(w)}>
                  <div><b>{e ? fullName(e) : '—'}</b> <span className="small muted">· {w.receipt_no}</span></div>
                  <div className="small muted">{T('Lương tháng', 'Lohn')} {w.lohn_period.slice(5)}/{w.lohn_period.slice(0, 4)} · {T('trả ngày', 'bezahlt am')} {dmy(w.paid_on)}{w.cash_move_id ? ' · Kassenbuch ✓' : ''}</div>
                </button>
                <b>{eur(w.amount)}</b>
                <button className="ghost small" title={T('Xoá', 'Löschen')} onClick={() => del(w)}>🗑</button>
              </div>
            )
          })}
        </div>
        {rows && rows.length > 0 && <div className="row between small muted" style={{ marginTop: 8 }}><span>{rows.length} Quittung</span><b>{eur(total)}</b></div>}
      </div>

      <Sheet open={!!form} onClose={() => !busy && setForm(null)} title={T('Quittung trả lương tiền mặt', 'Quittung Lohn bar')}>
        {form && (
          <>
            <label className="f"><span>{T('Nhân viên', 'Mitarbeiter/in')}</span>
              <select value={form.emp} onChange={(e) => setForm({ ...form, emp: e.target.value })}>
                <option value="">—</option>
                {choices.map((e) => <option key={e.id} value={e.id}>{fullName(e)}{e.personnel_no ? ` (${e.personnel_no})` : ''}{/bar/i.test(e.bank_name || '') ? ' · Bar' : ''}{!isActive(e) ? ` · ${T('đã nghỉ', 'ausgeschieden')}` : ''}</option>)}
              </select>
            </label>
            <div className="grid2">
              <label className="f"><span>{T('Lương tháng', 'Lohn für Monat')}</span><input type="month" value={form.lohn} onChange={(e) => setForm({ ...form, lohn: e.target.value || form.lohn })} /></label>
              <label className="f"><span>{T('Ngày trả', 'Auszahlungsdatum')}</span><input type="date" max={todayIso()} value={form.paid} onChange={(e) => setForm({ ...form, paid: e.target.value || form.paid })} /></label>
            </div>
            <label className="f"><span>{T('Số tiền trả (€)', 'Betrag (€)')}</span><Money value={form.amount} onChange={(v) => setForm({ ...form, amount: v })} /></label>
            {slip && <div className="small muted" style={{ margin: '-4px 0 8px' }}>
              {slip.state === 'loading' ? T('Đang đọc bảng lương…', 'Lohnabrechnung wird gelesen…')
                : slip.state === 'none' ? T(`Chưa có bảng lương tháng ${form.lohn.slice(5)}/${form.lohn.slice(0, 4)} của nhân viên này, nhập tay số tiền.`, `Keine Lohnabrechnung ${form.lohn.slice(5)}/${form.lohn.slice(0, 4)} gespeichert, Betrag bitte eingeben.`)
                : <>{T('Theo bảng lương', 'Lt. Lohnabrechnung')}: {slip.payout != null ? <>{T('Auszahlung', 'Auszahlung')} <b>{eur(slip.payout)}</b></> : null}{slip.net != null ? <> · Netto {eur(slip.net)}</> : null}</>}
              {slip.paid ? <> · {T('đã trả bằng Quittung', 'bereits quittiert')} {eur(slip.paid)}</> : null}
            </div>}
            <label className="f"><span>{T('Ghi chú (không bắt buộc)', 'Bemerkung (optional)')}</span><input value={form.note} placeholder={T('ví dụ: Abschlag, Restzahlung', 'z. B. Abschlag, Restzahlung')} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
            <label className="row" style={{ gap: 8, margin: '8px 0' }}><input type="checkbox" checked={form.kb} onChange={(e) => setForm({ ...form, kb: e.target.checked })} /><span>{T(`Ghi vào Kassenbuch (chi tiền mặt, Konto ${KONTO})`, `Ins Kassenbuch buchen (Ausgabe, Konto ${KONTO})`)}</span></label>
            <label className="row" style={{ gap: 8, margin: '8px 0' }}><input type="checkbox" checked={form.sig} onChange={(e) => setForm({ ...form, sig: e.target.checked })} /><span>{T('Chèn chữ ký đã lưu của nhân viên (nếu có)', 'Gespeicherte Unterschrift einfügen (falls vorhanden)')}</span></label>
            <button className="primary block" disabled={busy} onClick={save}>{busy ? '…' : T('Lưu và tạo Quittung', 'Speichern und Quittung erstellen')}</button>
          </>
        )}
      </Sheet>
      {view && <PdfSheet pdf={view.blob} title={view.name} onClose={() => setView(null)} actions={[{ label: T('Tải về', 'Herunterladen'), primary: true, onClick: () => download(view.blob, view.name) }]} />}
    </>
  )
}
