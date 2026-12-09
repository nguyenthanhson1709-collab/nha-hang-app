// Mahnung lần 1 / lần 2 cho hoá đơn quá hạn: xem PDF, gửi email hoặc tải PDF (gửi bằng thư) rồi lưu lại.
import { useEffect, useState } from 'react'
import PdfSheet from '../components/PdfSheet'
import { addDunning, customerEmails, loadCompany, loadInvoice, sendInvoiceEmail } from './api'
import type { Company, Invoice, InvoiceItem } from './types'
import { addDays, fmtDate, fmtEur, parseNum, round2, todayIso } from './money'
import { T } from './pdfText'
import { EmailList, splitEmails, useL } from './ui'

const pdfLib = () => import('./pdf')

export default function DunningDialog({ inv, level, prevFee = 0, onClose, onDone }: {
  inv: Invoice; level: 1 | 2; prevFee?: number; onClose: () => void; onDone: () => void
}) {
  const L = useL()
  const [company, setCompany] = useState<Company | null>(null)
  const [items, setItems] = useState<InvoiceItem[] | null>(null)
  const [date] = useState(todayIso())
  const [due, setDue] = useState('')
  const [fee, setFee] = useState('0')
  const [mail, setMail] = useState<{ to: string; subject: string; body: string } | null>(null)
  const [preview, setPreview] = useState<Blob | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const t = T[inv.language === 'en' ? 'en' : 'de']
  const nr = inv.invoice_number ?? ''
  const feeNum = round2(Math.max(0, parseNum(fee) || 0))
  const allFees = round2(Number(prevFee) + feeNum) // Mahnung 2 cộng cả phí lần 1
  const open = round2(Number(inv.total_gross) + allFees)

  useEffect(() => {
    Promise.all([loadCompany(inv.restaurant_id), loadInvoice(inv.id), customerEmails(inv.customer_id)]).then(([c, r, emails]) => {
      setCompany(c); setItems(r.items)
      setDue(addDays(todayIso(), c.dunning_days || 7))
      setFee(String(level === 1 ? c.dunning_fee1 ?? 0 : c.dunning_fee2 ?? 0).replace('.', ','))
      setMail({ to: emails || inv.sent_to || '', subject: '', body: '' })
    }).catch((e) => setErr(e.message))
  }, [inv, level])

  // Tiêu đề và nội dung email cập nhật theo hạn mới / phí, cho đến khi người dùng tự sửa
  const [edited, setEdited] = useState(false)
  useEffect(() => {
    if (!company || edited || !due) return
    setMail((m) => m && { ...m, subject: t.dunSubject(level, nr), body: t.dunBody(level, nr, fmtEur(open), fmtDate(due), company.name) })
  }, [company, due, open, edited]) // eslint-disable-line react-hooks/exhaustive-deps

  const filename = `${inv.language === 'en' ? (level === 1 ? 'Reminder' : 'Reminder2') : (level === 1 ? 'Zahlungserinnerung' : 'Mahnung')}_${nr}.pdf`
  async function render() {
    const { renderInvoicePdf } = await pdfLib()
    return renderInvoicePdf(company!, inv, items!, { level, date, dueDate: due, fee: allFees })
  }
  async function save(via: 'email' | 'pdf', to: string | null) {
    await addDunning({ restaurant_id: inv.restaurant_id, invoice_id: inv.id, level, dunning_date: date, due_date: due, fee: feeNum, sent_via: via, sent_to: to })
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true); setErr('')
    try { await fn() } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }
  const showPdf = () => run(async () => setPreview(await render()))
  const downloadAndSave = () => run(async () => {
    const blob = preview ?? await render()
    const { downloadBlob } = await pdfLib()
    downloadBlob(blob, filename)
    await save('pdf', null)
    onDone()
  })
  const send = () => run(async () => {
    const to = splitEmails(mail?.to)
    if (!to.length) throw new Error(L('Chưa có email người nhận.', 'Keine Empfänger-E-Mail.'))
    const blob = preview ?? await render()
    const { blobToBase64 } = await pdfLib()
    await sendInvoiceEmail({ invoiceId: inv.id, to, subject: mail!.subject, body: mail!.body, pdfBase64: await blobToBase64(blob), filename })
    await save('email', to.join(','))
    onDone()
  })

  const ready = !!company && !!items && !!mail
  return (
    <div className="inv-modal-bg" onClick={() => !busy && onClose()}>
      <div className="inv-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{level === 1 ? 'Zahlungserinnerung' : 'Mahnung'} · {nr}</h2>
        <p className="muted small" style={{ marginTop: -6 }}>
          {inv.customer_snapshot?.name} · {L('hoá đơn', 'Rechnung')} {fmtDate(inv.invoice_date)} · {L('quá hạn từ', 'fällig seit')} {fmtDate(inv.due_date)} · {fmtEur(inv.total_gross)}
        </p>
        {err && <div className="err">{err}</div>}
        {!ready ? (err ? null : <div className="center" style={{ minHeight: 120 }}><div className="spinner" /></div>) : <>
          <div className="frow">
            <div><span className="lbl">{L('Hạn trả mới', 'Neue Frist')}</span>
              <input type="date" value={due} min={date} onChange={(e) => { setDue(e.target.value); setPreview(null) }} /></div>
            <div><span className="lbl">{level === 1 ? L('Phí nhắc (€)', 'Gebühr (€)') : L('Phí Mahnung (€)', 'Mahngebühr (€)')}</span>
              <input inputMode="decimal" value={fee} onChange={(e) => { setFee(e.target.value); setPreview(null) }} />
              {prevFee > 0 && <span className="muted small">+ {fmtEur(prevFee)} {L('phí Zahlungserinnerung', 'aus Zahlungserinnerung')}</span>}</div>
            <div><span className="lbl">{L('Còn phải trả', 'Offener Betrag')}</span><div style={{ padding: '10px 0', fontWeight: 700 }}>{fmtEur(open)}</div></div>
          </div>
          <div className="mt"><span className="lbl">{L('Gửi tới', 'An')}</span>
            <EmailList value={mail!.to} onChange={(v) => setMail((m) => m && { ...m, to: v })} /></div>
          <div className="mt"><span className="lbl">{L('Tiêu đề', 'Betreff')}</span>
            <input value={mail!.subject} onChange={(e) => { setEdited(true); setMail({ ...mail!, subject: e.target.value }) }} /></div>
          <div className="mt"><span className="lbl">{L('Nội dung', 'Text')}</span>
            <textarea style={{ minHeight: 150 }} value={mail!.body} onChange={(e) => { setEdited(true); setMail({ ...mail!, body: e.target.value }) }} /></div>
          <p className="muted small">{L(`File ${filename} sẽ được đính kèm.`, `${filename} wird angehängt.`)}</p>
          <div className="toolbar" style={{ justifyContent: 'flex-end', marginBottom: 0, flexWrap: 'wrap' }}>
            <button onClick={onClose} disabled={busy}>{L('Thôi', 'Abbrechen')}</button>
            <button onClick={showPdf} disabled={busy}>{L('Xem PDF', 'PDF ansehen')}</button>
            <button onClick={downloadAndSave} disabled={busy} title={L('Tải PDF để gửi bằng thư, và ghi nhận đã nhắc', `PDF für den Postversand herunterladen und ${level === 1 ? 'Zahlungserinnerung' : 'Mahnung'} speichern`)}>{L('Tải PDF (gửi thư)', 'PDF (Post)')}</button>
            <button className="primary" onClick={send} disabled={busy}>{busy ? '…' : L('Gửi email', 'Per E-Mail senden')}</button>
          </div>
        </>}
      </div>
      {preview && <div onClick={(e) => e.stopPropagation()}><PdfSheet pdf={preview} title={filename} onClose={() => setPreview(null)}
        actions={[{ label: L('Gửi email', 'Per E-Mail senden'), primary: true, onClick: () => { setPreview(null); send() } }]} /></div>}
    </div>
  )
}
