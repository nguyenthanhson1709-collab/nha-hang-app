import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { listDunnings, listInvoices, setInvoiceStatus } from '../api'
import DunningDialog from '../DunningDialog'
import { setPendingKasse } from '../kasse'
import { dropProps } from '../../lib/drop'
import type { Dunning, Invoice, InvoiceStatus } from '../types'
import { supabase } from '../../lib/supabase'
import { fmtDate, fmtEur, todayIso } from '../money'
import { InvShell, StatusBadge, useL } from '../ui'

type Filter = 'all' | InvoiceStatus | 'overdue'

export default function Invoices({ docType = 'invoice' }: { docType?: 'invoice' | 'quote' }) {
  const { rid } = useParams()
  const L = useL()
  const quote = docType === 'quote'
  const base = `/r/${rid}/inv`
  const [rows, setRows] = useState<Invoice[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const nav = useNavigate()
  const [busyId, setBusyId] = useState<string | null>(null)

  async function togglePaid(r: Invoice) {
    const next = r.status === 'paid' ? 'open' : 'paid'
    setBusyId(r.id); setErr('')
    try {
      await setInvoiceStatus(r.id, next)
      setRows((rs) => rs.map((x) => x.id === r.id ? { ...x, status: next, paid_at: next === 'paid' ? todayIso() : null } : x))
    } catch (e) { setErr((e as Error).message) } finally { setBusyId(null) }
  }

  const [bankBusy, setBankBusy] = useState(false)
  const [bankMsg, setBankMsg] = useState('')
  async function checkBank() {
    setBankBusy(true); setErr(''); setBankMsg('')
    try {
      const { data, error } = await supabase.rpc('nh_inv_match_payments', { p_restaurant: rid })
      if (error) throw error
      const n = Number(data) || 0
      setBankMsg(n ? L(`Đã đánh dấu ${n} hoá đơn đã thanh toán theo tiền về ngân hàng.`, `${n} Rechnung(en) per Bankeingang als bezahlt markiert.`)
        : L('Chưa thấy tiền về khớp với hoá đơn nào đang chờ.', 'Kein passender Zahlungseingang gefunden.'))
      if (n) setRows(await listInvoices(rid!, docType))
    } catch (e) { setErr((e as Error).message) } finally { setBankBusy(false) }
  }

  const [duns, setDuns] = useState<Dunning[]>([])
  const [dunFor, setDunFor] = useState<{ inv: Invoice; level: 1 | 2; prevFee: number } | null>(null)
  const loadDuns = () => { if (!quote) listDunnings(rid!).then(setDuns).catch(() => setDuns([])) }
  useEffect(loadDuns, [rid, quote]) // eslint-disable-line react-hooks/exhaustive-deps
  const dunsOf = useMemo(() => {
    const m = new Map<string, Dunning[]>()
    for (const d of duns) m.set(d.invoice_id, [...(m.get(d.invoice_id) ?? []), d])
    return m
  }, [duns])

  useEffect(() => {
    setLoading(true); setFilter('all')
    listInvoices(rid!, docType).then(setRows).catch((e) => setErr(e.message)).finally(() => setLoading(false))
  }, [rid, docType])

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    const today = todayIso()
    return rows.filter((r) => {
      if (filter === 'overdue' ? !(r.status === 'open' && r.due_date && r.due_date < today) : filter !== 'all' && r.status !== filter) return false
      if (!t) return true
      return (r.invoice_number ?? '').toLowerCase().includes(t) || (r.customer_snapshot?.name ?? '').toLowerCase().includes(t)
    })
  }, [rows, q, filter])

  // Thả / chọn bon Kasse: mở hoá đơn mới đã đánh dấu trả ở Kasse, app tự đọc món
  function fromKasse(files: File[]) {
    if (!files.length) return
    const bad = files.filter((f) => !(f.type.startsWith('image/') || f.type === 'application/pdf' || /\.pdf$/i.test(f.name)))
    if (bad.length) { setErr(L(`Chỉ nhận ảnh hoặc PDF bon Kasse: ${bad.map((f) => f.name).join(', ')}`, `Nur Bild oder PDF des Kassenbons: ${bad.map((f) => f.name).join(', ')}`)); return }
    setPendingKasse(files)
    nav(`${base}/new?kasse=1`)
  }

  const openSum = rows.filter((r) => r.status === 'open').reduce((s, r) => s + Number(r.total_gross), 0)

  return (
    <InvShell>
      <div className="toolbar">
        <h1 className="ititle grow">{quote ? L('Angebot (báo giá)', 'Angebote') : L('Hoá đơn', 'Rechnungen')}</h1>
        {quote ? <Link to={`${base}/quotes/new`} className="btn primary">+ {L('Angebot mới', 'Neues Angebot')}</Link> : <>
          <Link to={`${base}/quotes/new`} className="btn">+ Angebot</Link>
          <Link to={`${base}/new`} className="btn primary">+ {L('Hoá đơn mới', 'Neue Rechnung')}</Link>
        </>}
      </div>
      {!quote && <label className="btn drop kasse-drop" {...dropProps((fl) => fromKasse([...fl]))}
        title={L('Khách đã ăn và trả tiền, cần hoá đơn (trên 250 € phải có tên, địa chỉ khách). App đọc bon, điền món và ghi "đã thanh toán".', 'Gast hat bereits bezahlt und braucht eine Rechnung (über 250 € mit Name und Anschrift).')}>
        🧾 {L('Hoá đơn A4 từ bon Kasse (khách đã trả tiền)', 'A4-Rechnung aus Kassenbon (bereits bezahlt)')}
        <span className="drop-hint">{L('chọn hoặc kéo thả PDF / ảnh bon vào đây', 'PDF / Foto wählen oder hierher ziehen')}</span>
        <input type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => { fromKasse([...(e.target.files ?? [])]); e.target.value = '' }} />
      </label>}
      {err && <div className="err">{err}</div>}
      <div className="toolbar">
        {!quote && <span className="muted small src-legend"><span className="src-tag k">K</span>{L('từ bon Kasse', 'Kassenbon')} <span className="src-tag w">R</span>{L('hoá đơn viết', 'geschrieben')}</span>}
        <input className="grow" placeholder={L('Tìm số hoá đơn hoặc tên khách…', 'Nummer oder Kunde suchen…')} value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} style={{ width: 'auto' }}>
          <option value="all">{L('Tất cả', 'Alle')}</option>
          <option value="draft">{L('Nháp', 'Entwurf')}</option>
          {quote ? <>
            <option value="open">{L('Đang chờ', 'Offen')}</option>
            <option value="overdue">{L('Hết hạn', 'Abgelaufen')}</option>
            <option value="accepted">{L('Đã chuyển hoá đơn', 'Angenommen')}</option>
            <option value="cancelled">{L('Bị từ chối', 'Abgelehnt')}</option>
          </> : <>
            <option value="open">{L('Chưa thanh toán', 'Offen')}</option>
            <option value="overdue">{L('Quá hạn', 'Überfällig')}</option>
            <option value="paid">{L('Đã thanh toán', 'Bezahlt')}</option>
            <option value="cancelled">{L('Đã huỷ', 'Storniert')}</option>
          </>}
        </select>
      </div>
      <p className="sum">{quote ? L('Đang chờ', 'Offen') : L('Chưa thanh toán', 'Offen')}: <b>{fmtEur(openSum)}</b>
        {!quote && <button className="btn" style={{ marginLeft: 12, padding: "4px 10px", fontSize: 13 }} disabled={bankBusy} onClick={checkBank}
          title={L('Tự kiểm tra hằng ngày lúc 13:00. Khớp khi tiền về đúng số tiền và nội dung có số hoá đơn hoặc tên người chuyển giống tên khách.', 'Täglich 13:00 automatisch. Abgleich: gleicher Betrag und Rechnungsnummer im Verwendungszweck oder Kundenname als Auftraggeber.')}>
          🏦 {bankBusy ? '…' : L('Kiểm tra ngân hàng', 'Bankabgleich')}</button>}
      </p>
      {bankMsg && <p className="muted" style={{ marginTop: -4 }}>{bankMsg} {L('(Tự chạy mỗi ngày 13:00)', '(Automatisch täglich 13:00)')}</p>}
      {loading ? <div className="center" style={{ minHeight: 160 }}><div className="spinner" /></div> : shown.length === 0 ? <div className="card muted">{quote ? L('Chưa có Angebot nào.', 'Noch keine Angebote.') : L('Chưa có hoá đơn nào.', 'Noch keine Rechnungen.')}</div> : (
        <div className="tcard">
          <table className="itab">
            <thead><tr><th>{L('Số', 'Nr.')}</th><th className="hide-m">{L('Ngày', 'Datum')}</th><th>{L('Khách hàng', 'Kunde')}</th><th>{L('Trạng thái', 'Status')}</th><th className="n">{L('Tổng', 'Betrag')}</th>{!quote && <th className="n">{L('Thanh toán', 'Bezahlt')}</th>}</tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="click" onClick={() => nav(`${base}/${quote ? 'quotes/' : ''}${r.id}`)}>
                  <td className="nowrap">{!quote && (() => {
                    // Từ Kasse: đánh dấu trả ở Kasse hoặc số bắt đầu bằng 0 (số bon); còn lại là hoá đơn viết (YYYYMM###)
                    const fromKasse = !!r.kasse_paid || /^0/.test(r.invoice_number ?? r.desired_number ?? '')
                    return <span className={`src-tag ${fromKasse ? 'k' : 'w'}`} title={fromKasse ? L('Hoá đơn từ bon Kasse', 'Aus Kassenbon') : L('Hoá đơn viết', 'Geschriebene Rechnung')}>{fromKasse ? 'K' : 'R'}</span>
                  })()}{r.invoice_number ?? <span className="muted">—</span>}</td>
                  <td className="hide-m">{fmtDate(r.invoice_date)}</td>
                  <td>{r.customer_snapshot?.name || <span className="muted">{L('(chưa có khách)', '(ohne Kunde)')}</span>}</td>
                  <td onClick={(e) => { if ((e.target as HTMLElement).closest('button')) e.stopPropagation() }}>
                    <StatusBadge inv={r} />
                    {!quote && (() => {
                      const ds = dunsOf.get(r.id) ?? []
                      const today = todayIso()
                      const last = ds[ds.length - 1]
                      const overdue = r.status === 'open' && !!r.due_date && r.due_date < today
                      const next: 1 | 2 | null = !overdue ? null : !last ? 1 : last.level === 1 && last.due_date < today ? 2 : null
                      return <>
                        {ds.map((d) => <div key={d.level} className="muted small" style={{ marginTop: 3 }} title={`${d.sent_via === 'email' ? d.sent_to ?? '' : L('gửi bằng thư', 'per Post')}`}>
                          📨 {d.level === 1 ? 'Zahlungserinnerung' : 'Mahnung'} {fmtDate(d.dunning_date)} · {L('hạn', 'Frist')} {fmtDate(d.due_date)}{Number(d.fee) ? ` · +${fmtEur(d.fee)}` : ''}</div>)}
                        {next && <button className="dun-btn" onClick={() => setDunFor({ inv: r, level: next, prevFee: ds.reduce((a, d) => a + Number(d.fee || 0), 0) })}>📨 {next === 1 ? L('Gửi Zahlungserinnerung', 'Zahlungserinnerung senden') : L('Gửi Mahnung', 'Mahnung senden')}</button>}
                      </>
                    })()}
                  </td>
                  <td className="n">{fmtEur(r.total_gross)}</td>
                  {!quote && <td className="n" onClick={(e) => e.stopPropagation()}>
                    {r.kasse_paid ? <span className="kasse-tag" title={r.kasse_receipt ? `Bon ${r.kasse_receipt}` : ''}>🧾 {L('Trả ở Kasse', 'Kasse')}</span>
                    : (r.status === 'open' || r.status === 'paid') && (
                      <label className={`paid-toggle${r.status === 'paid' ? ' on' : ''}`}>
                        <input type="checkbox" checked={r.status === 'paid'} disabled={busyId === r.id} onChange={() => togglePaid(r)} />
                        <span>{L('Đã thanh toán', 'Bezahlt')}{r.status === 'paid' && r.paid_tx_id && <span title={L(`Khớp tự động với tiền về ngân hàng ngày ${fmtDate(r.paid_at)}`, `Automatisch per Bankeingang vom ${fmtDate(r.paid_at)}`)}> 🏦</span>}</span>
                      </label>
                    )}
                  </td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dunFor && <DunningDialog inv={dunFor.inv} level={dunFor.level} prevFee={dunFor.prevFee} onClose={() => setDunFor(null)} onDone={() => { setDunFor(null); loadDuns() }} />}
    </InvShell>
  )
}
