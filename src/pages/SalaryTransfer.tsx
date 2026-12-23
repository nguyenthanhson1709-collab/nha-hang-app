// Chuyển lương (chỉ chủ): đưa bảng lương DATEV vào, app ghép IBAN trong hồ sơ, đối chiếu tiền đã chuyển,
// tạo file SEPA chuyển hàng loạt. Chủ tải file lên online banking và duyệt TAN: app không tự chuyển tiền.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { errMsg, supabase } from '../lib/supabase'
import { useRole } from '../lib/app'
import { useLang } from '../lib/i18n'
import { addMonths, dmy, eur, monthLabel, r2, thisMonth, todayIso } from '../lib/format'
import { dropProps } from '../lib/drop'
import { download } from '../lib/pdf'
import { Money, Sheet, Spinner, Top, toast, useRestaurant } from '../components/ui'
import { LangSwitch } from '../components/LangSwitch'
import { MonthBar } from '../components/MonthBar'
import { fullName, HR_BUCKET, isActive, uploadHrFile, validIban, type Employee } from '../lib/hr'
import type { SlipResult } from '../lib/payslipImport'
import { buildPain001, cleanIban, maskMatches, paidByBank, readPain001, totalOf, type BankTx } from '../lib/payroll'

type Emp = Employee & { id: string }
interface SlipInfo { payout: number | null; mask: string | null }
interface OldFile { name: string; path: string; created: string; execDate: string; items: { iban: string; amount: number }[] }
interface Account { iban: string | null; name: string | null; balance: number | null; balance_at: string | null }
interface Row { e: Emp; slip?: SlipInfo; iban: string; due: number; paid: number; last: string | null; file?: OldFile; state: 'ok' | 'check' | 'paid' | 'noiban' | 'noslip'; notes: string[] }

const payslipDoc = (d: { title: string | null; path: string }) => !/^Quittung/i.test(d.title || '') && /\.pdf$/i.test(d.path)
const isCash = (e: Emp) => /bar/i.test(e.bank_name || '')
/** Từ ngày 15 mới có bảng lương của tháng này, trước đó mở tháng trước */
const startMonth = () => (Number(todayIso().slice(8)) >= 15 ? thisMonth() : addMonths(thisMonth(), -1))

export default function SalaryTransfer() {
  const { rid } = useParams()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const de = useLang().lang === 'de'
  const T = useCallback((vi: string, g: string) => (de ? g : vi), [de])
  const [period, setPeriod] = useState(startMonth())
  const [emps, setEmps] = useState<Emp[] | null>(null)
  const [slips, setSlips] = useState<Map<string, SlipInfo>>(new Map())
  const [txs, setTxs] = useState<BankTx[]>([])
  const [cash, setCash] = useState<Map<string, number>>(new Map())
  const [files, setFiles] = useState<OldFile[]>([])
  const [accs, setAccs] = useState<Account[]>([])
  const [company, setCompany] = useState('')
  const [from, setFrom] = useState('')
  const [exec, setExec] = useState(todayIso())
  const [failed, setFailed] = useState<string | null>(null)
  const [reading, setReading] = useState('')
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<SlipResult[] | null>(null)
  const [pick, setPick] = useState<Record<string, boolean>>({})
  const [amt, setAmt] = useState<Record<string, number>>({})
  const [show, setShow] = useState(false)
  const [ask, setAsk] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!rid || role !== 'owner') return
    let stop = false
    setEmps(null); setPick({}); setAmt({}); setFailed(null); setDone(null)
    ;(async () => {
      const must = <X,>(q: { data: X | null; error: unknown }): X => { if (q.error) throw q.error; return q.data as X }
      const [e, docs, rec, ac, hs, inv, ls] = await Promise.all([
        supabase.from('nh_employees').select('*').eq('restaurant_id', rid),
        supabase.from('nh_employee_docs').select('employee_id, title, path, created_at').eq('restaurant_id', rid).eq('kind', 'payslip').eq('period', period).order('created_at'),
        supabase.from('nh_wage_receipts').select('employee_id, amount').eq('restaurant_id', rid).eq('lohn_period', period),
        supabase.from('nh_bank_accounts').select('iban, name, balance, balance_at').eq('restaurant_id', rid).eq('enabled', true),
        supabase.from('nh_hr_settings').select('company_name').eq('restaurant_id', rid).maybeSingle(),
        supabase.from('nh_inv_company').select('name, iban').eq('restaurant_id', rid).maybeSingle(),
        supabase.storage.from(HR_BUCKET).list(`${rid}/sepa/${period}`),
      ])
      const list = must(e) as Emp[]
      // Tất cả chuyển khoản trước đây tới các IBAN này (cả tháng cũ, để biết IBAN nào đã từng nhận lương)
      const ibans = [...new Set(list.map((x) => cleanIban(x.iban)).filter(Boolean))]
      const all: BankTx[] = []
      for (let i = 0; ibans.length; i += 1000) {
        const page = must(await supabase.from('nh_bank_tx').select('id, counterparty_iban, booking_date, amount, purpose').eq('restaurant_id', rid).in('counterparty_iban', ibans).order('id').range(i, i + 999)) as BankTx[]
        all.push(...page)
        if (page.length < 1000) break
      }
      // File SEPA đã tạo cho tháng này
      const old = await Promise.all(must(ls).filter((f) => /\.xml$/i.test(f.name)).map(async (f): Promise<OldFile> => {
        const path = `${rid}/sepa/${period}/${f.name}`
        const blob = must(await supabase.storage.from(HR_BUCKET).download(path))
        return { name: f.name, path, created: (f.created_at || '').slice(0, 10), ...readPain001(await blob.text()) }
      }))
      if (stop) return
      const receipts = new Map<string, number>()
      for (const x of must(rec) as { employee_id: string; amount: number }[]) receipts.set(x.employee_id, r2((receipts.get(x.employee_id) || 0) + Number(x.amount)))
      const accounts = (must(ac) as Account[]).filter((a) => a.iban)
      const iv = must(inv) as { name: string | null; iban: string | null } | null
      if (!accounts.length && iv?.iban) accounts.push({ iban: iv.iban, name: null, balance: null, balance_at: null })
      setTxs(all); setCash(receipts); setAccs(accounts)
      setFiles(old.sort((a, b) => b.name.localeCompare(a.name)))
      setFrom((f) => (accounts.some((a) => a.iban === f) ? f : accounts[0]?.iban || ''))
      setCompany((must(hs) as { company_name: string | null } | null)?.company_name || iv?.name || '')

      // Đọc bảng lương đã lưu của tháng; một người có nhiều bản thì lấy bản lưu sau cùng (bản sửa)
      const latest = new Map<string, string>()
      for (const d of (must(docs) as { employee_id: string; title: string | null; path: string }[]).filter(payslipDoc)) latest.set(d.employee_id, d.path)
      const got = new Map<string, SlipInfo>()
      const { readPayslips } = await import('../lib/payslipImport')
      const todo = [...latest]
      let n = 0
      const work = async () => {
        for (let x = todo.shift(); x; x = todo.shift()) {
          const [eid, path] = x
          const { data } = await supabase.storage.from(HR_BUCKET).download(path)
          const sl = data ? (await readPayslips([new File([data], 'slip.pdf', { type: 'application/pdf' })]).catch(() => [])).find((s) => s.p.period === period) : undefined
          got.set(eid, { payout: sl?.p.payout ?? null, mask: sl?.p.ibanMasked ?? null })
          if (!stop) setReading(`${++n} / ${latest.size}`)
        }
      }
      await Promise.all([work(), work(), work(), work()])
      if (stop) return
      setSlips(got); setReading(''); setEmps(list)
    })().catch((x) => { if (!stop) { setReading(''); setFailed(errMsg(x)) } })
    return () => { stop = true }
  }, [rid, period, role, tick])

  const rows = useMemo<Row[]>(() => {
    const seen = new Set(txs.filter((t) => Number(t.amount) < 0).map((t) => cleanIban(t.counterparty_iban)))
    return (emps || []).filter((e) => slips.has(e.id) || (isActive(e) && !isCash(e))).filter((e) => !isCash(e)).map((e) => {
      const slip = slips.get(e.id), iban = cleanIban(e.iban), notes: string[] = []
      const b = paidByBank(txs, iban, period, slip?.payout ?? null)
      const paid = r2(b.sum + (cash.get(e.id) || 0))
      const due = slip?.payout != null ? Math.max(0, r2(slip.payout - paid)) : 0
      const file = iban ? files.find((f) => f.items.some((x) => cleanIban(x.iban) === iban)) : undefined
      let state: Row['state'] = 'ok'
      if (!iban || !validIban(iban)) state = 'noiban'
      else if (slip?.payout == null || slip.payout <= 0) {
        state = 'noslip'
        notes.push(!slip ? T('chưa có bảng lương', 'keine Lohnabrechnung') : slip.payout == null ? T('không đọc được số tiền trên bảng lương', 'Betrag nicht lesbar') : T('bảng lương không có tiền trả', 'kein Auszahlungsbetrag'))
      } else if (due <= 0) state = 'paid'
      if (state === 'ok' || state === 'noslip') {
        const warn = (n: string) => { notes.push(n); if (state === 'ok') state = 'check' }
        if (paid > 0) warn(state === 'ok' ? T(`đã trả ${eur(paid)}, còn ${eur(due)}`, `${eur(paid)} bereits bezahlt, Rest ${eur(due)}`) : T(`đã trả ${eur(paid)}`, `${eur(paid)} bereits bezahlt`))
        if (file) warn(T(`đã có trong file ngày ${dmy(file.created)}`, `bereits in Datei vom ${dmy(file.created)}`))
        if (!maskMatches(slip?.mask, iban)) warn(T(`IBAN trên bảng lương khác hồ sơ (${slip?.mask})`, `IBAN lt. Abrechnung weicht ab (${slip?.mask})`))
        if (seen.size && !seen.has(iban)) warn(T('IBAN chưa từng nhận tiền từ quán', 'noch nie an diese IBAN überwiesen'))
      }
      return { e, slip, iban, due, paid, last: b.last, file, state, notes }
    }).sort((a, b) => fullName(a.e).localeCompare(fullName(b.e), 'de'))
  }, [emps, slips, txs, cash, files, period, T])

  if (!r || role !== 'owner') return null

  const amount = (x: Row) => amt[x.e.id] ?? x.due
  const usable = (x: Row) => x.state === 'ok' || x.state === 'check' || x.state === 'noslip'
  const picked = (x: Row) => usable(x) && (pick[x.e.id] ?? x.state === 'ok')
  const sel = rows.filter((x) => picked(x) && amount(x) > 0)
  const total = totalOf(sel.map((x) => ({ amount: amount(x) })))
  const acc = accs.find((a) => a.iban === from)
  const cashRows = (emps || []).filter((e) => isCash(e) && slips.has(e.id))
  const hide = show ? undefined : 'masked'

  async function addSlips(fl: FileList | null) {
    const list = [...(fl || [])]
    if (!list.length || !emps) return
    if (!list.some((f) => /\.(pdf|zip)$/i.test(f.name))) { toast(T('Chỉ nhận file PDF hoặc ZIP', 'Nur PDF oder ZIP')); return }
    setBusy(true); setRes(null)
    try {
      const { importMonthlyPayslips } = await import('../lib/payslipImport')
      const out = await importMonthlyPayslips(rid!, emps, list, (d, n) => setReading(`${d} / ${n}`))
      // Bảng lương sửa lại (đã có tháng này nhưng số tiền khác): lưu thêm bản mới, bản mới được dùng để chuyển
      for (const x of out) {
        if (x.status !== 'exists' || x.period !== period || !x.eid || !x.slip || x.slip.p.payout == null || slips.get(x.eid)?.payout === x.slip.p.payout) continue
        const path = await uploadHrFile(rid!, x.eid, x.slip.blob, `Lohnabrechnung_${period}.pdf`)
        const { error } = await supabase.from('nh_employee_docs').insert({ restaurant_id: rid, employee_id: x.eid, kind: 'payslip', title: `Lohnabrechnung_${period}_Korrektur.pdf`, period, path })
        if (error) throw error
        x.status = 'saved'
      }
      setRes(out)
      const months = [...new Set(out.map((x) => x.period))].sort()
      if (months.length && !months.includes(period)) setPeriod(months[months.length - 1])
      else setTick((x) => x + 1)
    } catch (x) { toast(errMsg(x)) }
    setReading(''); setBusy(false)
  }

  async function create() {
    setBusy(true)
    try {
      const now = new Date().toISOString().slice(0, 19)
      const stamp = now.replace(/\D/g, '')
      const xml = buildPain001({
        msgId: `LOHN-${period}-${stamp}`, created: now, execDate: exec, debtorName: company, debtorIban: from, period,
        items: sel.map((x) => ({ name: [x.e.first_name, x.e.last_name].filter(Boolean).join(' '), iban: x.iban, amount: amount(x), ref: `LOHN-${period}-${x.e.personnel_no || x.e.id.slice(0, 8)}` })),
      })
      const name = `Gehalt_${period}_${stamp}.xml`
      const blob = new Blob([xml], { type: 'application/xml' })
      // Lưu trước khi tải về: lần sau app biết ai đã nằm trong file nào
      const { error } = await supabase.storage.from(HR_BUCKET).upload(`${rid}/sepa/${period}/${name}`, blob, { contentType: 'application/xml' })
      if (error) throw error
      download(blob, name)
      setAsk(false); setFiles((f) => [{ name, path: `${rid}/sepa/${period}/${name}`, created: todayIso(), ...readPain001(xml) }, ...f])
      setPick({}); setAmt({}); setDone(name)
    } catch (x) { toast(errMsg(x)) }
    setBusy(false)
  }
  async function again(f: OldFile) {
    const { data, error } = await supabase.storage.from(HR_BUCKET).download(f.path)
    if (error || !data) toast(errMsg(error)); else download(new Blob([data], { type: 'application/xml' }), f.name)
  }
  async function del(f: OldFile) {
    if (!confirm(T(`Xoá file ${f.name}?\n\nChỉ xoá khi bạn CHƯA tải file này lên ngân hàng. Xoá xong, app sẽ cho chuyển lại những người trong file.`, `Datei ${f.name} löschen?\n\nNur löschen, wenn sie NICHT bei der Bank eingereicht wurde. Danach können die Personen erneut überwiesen werden.`))) return
    const { error } = await supabase.storage.from(HR_BUCKET).remove([f.path])
    if (error) toast(errMsg(error)); else { setFiles((l) => l.filter((x) => x.path !== f.path)); setDone(null) }
  }

  const tag = (x: Row) => x.state === 'paid' ? <span className="tag ok">{x.last ? T(`đã chuyển ${dmy(x.last)}`, `überwiesen ${dmy(x.last)}`) : T('đã trả', 'bezahlt')}</span>
    : x.state === 'noiban' ? <Link className="tag err" to={`/r/${rid}/hr/${x.e.id}`}>{x.iban ? T('IBAN sai, sửa hồ sơ', 'IBAN ungültig') : T('thiếu IBAN, mở hồ sơ', 'IBAN fehlt')}</Link> : null
  const problems = (res || []).filter((x) => x.status === 'nomatch' || x.status === 'error')

  return (
    <>
      <Top title={T('Chuyển lương', 'Lohnüberweisung')} sub={r.name} back={`/r/${rid}/hr`} right={<LangSwitch />} />
      <div className="page">
        <MonthBar value={period} onChange={(p) => { setRes(null); setPeriod(p) }} />
        <label className={`btn block drop${busy || !emps ? ' disabled' : ''}`} style={{ marginBottom: 12 }} {...dropProps((fl) => addSlips(fl), busy || !emps)}>
          {reading ? `${T('Đang đọc bảng lương…', 'Lohnabrechnungen werden gelesen…')} ${reading}` : T('Đưa bảng lương vào (PDF / ZIP từ DATEV)', 'Lohnabrechnungen einlesen (PDF / ZIP von DATEV)')}
          <span className="drop-hint">{T('hoặc kéo thả file vào đây', 'oder Dateien hierher ziehen')}</span>
          <input type="file" accept="application/pdf,.pdf,.zip" multiple hidden disabled={busy || !emps} onChange={(ev) => { addSlips(ev.target.files); ev.target.value = '' }} />
        </label>
        {res && (!res.length
          ? <div className="alert warn">{T('Không tìm thấy bảng lương DATEV trong file.', 'Keine DATEV-Lohnabrechnung gefunden.')}</div>
          : <div className={`alert ${problems.length ? 'warn' : 'ok'}`}>
            {T(`Đã đọc ${res.length} bảng lương, lưu mới ${res.filter((x) => x.status === 'saved').length}.`, `${res.length} Abrechnungen gelesen, ${res.filter((x) => x.status === 'saved').length} neu gespeichert.`)}
            {problems.map((x, i) => <div key={i}>{x.employee || x.name} ({x.pnr}): {x.status === 'nomatch' ? T('chưa có hồ sơ nhân viên', 'keine Personalakte') : x.msg}</div>)}
          </div>)}

        {done && <div className="alert ok">
          <b>{T('Đã tạo file. Bước cuối ở Volksbank:', 'Datei erstellt. Letzter Schritt bei der Volksbank:')}</b>
          <ol style={{ margin: '6px 0 0', paddingLeft: 20 }}>
            <li>{T('Đăng nhập online banking, mở Aufträge → Dateiverarbeitung.', 'Im OnlineBanking Aufträge → Dateiverarbeitung öffnen.')}</li>
            <li>{T('Bấm "SEPA-Datei hochladen" và chọn file', '„SEPA-Datei hochladen" und Datei wählen:')} <b>{done}</b></li>
            <li>{T('Bấm dấu ba chấm → Beauftragen, so lại tổng tiền rồi duyệt bằng SecureGo plus.', 'Drei-Punkte-Menü → Beauftragen, Summe prüfen und mit SecureGo plus freigeben.')}</li>
          </ol>
        </div>}

        {failed ? <div className="alert err">{failed} <button className="ghost small" onClick={() => setTick((x) => x + 1)}>{T('Thử lại', 'Erneut versuchen')}</button></div> : !emps ? <Spinner /> : <>
          <div className="row between" style={{ margin: '4px 0 8px' }}>
            <b>{T(`${sel.length} người`, `${sel.length} Personen`)} · <span className={hide} onClick={() => setShow(true)}>{eur(total)}</span></b>
            <button className="ghost small" onClick={() => setShow(!show)}>{show ? T('Ẩn số tiền', 'Beträge ausblenden') : T('Hiện số tiền', 'Beträge anzeigen')}</button>
          </div>
          <div className="list">
            {!rows.length && <div className="it muted">{T('Chưa có nhân viên', 'Keine Mitarbeiter')}</div>}
            {rows.map((x) => (
              <div key={x.e.id} className="it">
                <input type="checkbox" style={{ width: 22, height: 22, flex: 'none' }} aria-label={fullName(x.e)} disabled={!usable(x)} checked={picked(x)} onChange={(ev) => setPick({ ...pick, [x.e.id]: ev.target.checked })} />
                <div className="grow" style={{ minWidth: 0, flex: 1 }}>
                  <div className="t">{fullName(x.e)}</div>
                  <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{x.iban ? x.iban.replace(/(.{4})/g, '$1 ').trim() : '—'}</div>
                  {x.notes.map((n) => <div key={n} className="small" style={{ color: 'var(--warn)' }}>{show ? n : n.replace(/[\d.]+,\d\d €/g, '•••')}</div>)}
                  {tag(x)}
                </div>
                <div style={{ width: 112, flex: 'none', textAlign: 'right' }}>
                  {usable(x) && show ? <Money value={amount(x)} onChange={(v) => setAmt((a) => ({ ...a, [x.e.id]: v }))} />
                    : <b className={hide} onClick={() => setShow(true)}>{eur(usable(x) ? amount(x) : x.slip?.payout ?? 0)}</b>}
                  {show && usable(x) && x.slip?.payout != null && r2(amount(x)) !== x.slip.payout && <div className="small muted">{T('bảng lương', 'lt. Abr.')} {eur(x.slip.payout)}</div>}
                </div>
              </div>
            ))}
          </div>
          {cashRows.length > 0 && <div className="alert">{T('Trả tiền mặt, không có trong file:', 'Barzahlung, nicht in der Datei:')} {cashRows.map(fullName).join(' · ')}. <Link to={`/r/${rid}/hr/quittung`}>{T('Viết Quittung', 'Quittung schreiben')}</Link></div>}

          <div className="grid2">
            <label className="f"><span>{T('Từ tài khoản', 'Auftraggeberkonto')}</span>
              <select value={from} onChange={(e) => setFrom(e.target.value)}>
                {!accs.length && <option value="">—</option>}
                {accs.map((a) => <option key={a.iban} value={a.iban!}>{a.iban}</option>)}
              </select>
            </label>
            <label className="f"><span>{T('Ngày chuyển', 'Ausführungsdatum')}</span><input type="date" min={todayIso()} value={exec} onChange={(e) => setExec(e.target.value || todayIso())} /></label>
          </div>
          {!accs.length && <div className="alert warn">{T('Chưa có tài khoản của quán. Hãy nối tài khoản ở mục Ngân hàng.', 'Kein Konto hinterlegt. Bitte unter Bank verbinden.')}</div>}
          <button className="primary block" disabled={busy || !sel.length || !from || !company} onClick={() => { setShow(true); setAsk(true) }}>{T('Tạo file chuyển lương', 'SEPA-Datei erstellen')}</button>

          {files.length > 0 && <>
            <h2 style={{ marginTop: 20 }}>{T('File đã tạo', 'Erstellte Dateien')} {monthLabel(period)}</h2>
            <div className="list">
              {files.map((f) => (
                <div key={f.path} className="it">
                  <button className="ghost" style={{ flex: 1, minWidth: 0, display: 'block', textAlign: 'left', padding: 0 }} onClick={() => again(f)}>
                    <div className="t">{dmy(f.created)} · {T(`${f.items.length} người`, `${f.items.length} Personen`)}</div>
                    <div className="small muted" style={{ overflowWrap: 'anywhere' }}>{f.name}</div>
                  </button>
                  <b className={hide}>{eur(totalOf(f.items))}</b>
                  <button className="ghost small" title={T('Xoá', 'Löschen')} aria-label={T('Xoá', 'Löschen')} onClick={() => del(f)}>🗑</button>
                </div>
              ))}
            </div>
          </>}
        </>}
      </div>

      <Sheet open={ask} onClose={() => !busy && setAsk(false)} title={T('Kiểm tra lần cuối', 'Letzte Prüfung')}>
        <div className="row between"><span>{T('Lương tháng', 'Lohn für')}</span><b>{monthLabel(period)}</b></div>
        <div className="row between"><span>{T('Số người', 'Personen')}</span><b>{sel.length}</b></div>
        <div className="row between"><span>{T('Tổng tiền', 'Summe')}</span><b>{eur(total)}</b></div>
        <div className="row between"><span>{T('Ngày chuyển', 'Ausführung')}</span><b>{dmy(exec)}</b></div>
        <div className="row between"><span>{T('Từ', 'Von')}</span><b style={{ textAlign: 'right' }}>{company}<br /><span className="small muted">{from}</span></b></div>
        {sel.filter((x) => x.notes.length > 0).map((x) => <div key={x.e.id} className="alert warn"><b>{fullName(x.e)}</b>: {x.notes.join(', ')}</div>)}
        {acc?.balance != null && Number(acc.balance) < total && <div className="alert warn">{T(`Số dư đọc lần cuối (${dmy(acc.balance_at)}) thấp hơn tổng tiền.`, `Letzter Kontostand (${dmy(acc.balance_at)}) liegt unter der Summe.`)}</div>}
        <p className="small muted">{T('App chỉ tạo file. Tiền chỉ đi khi bạn tải file lên ngân hàng và duyệt TAN.', 'Die App erstellt nur die Datei. Überwiesen wird erst nach Upload bei der Bank und TAN-Freigabe.')}</p>
        <button className="primary block" disabled={busy} onClick={create}>{busy ? '…' : T('Tạo và tải file về', 'Erstellen und herunterladen')}</button>
      </Sheet>
    </>
  )
}
