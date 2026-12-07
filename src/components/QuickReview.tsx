// Duyệt nhanh: xem tóm tắt từng hoá đơn chờ kiểm tra, bấm ✓ để duyệt mà không cần mở.
// Chọn nhiều hoá đơn để gán Bar / Thẻ / Chuyển khoản cùng lúc (nhân viên tải lên không chọn cách trả).
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, errMsg, type Doc, type PayMethod } from '../lib/supabase'
import { useLang, useT } from '../lib/i18n'
import { dmy, eur } from '../lib/format'
import { autoProblems } from '../lib/autocheck'
import { deleteDoc } from '../lib/data'
import { PayTag, toast } from './ui'

const P: Record<string, [string, string]> = {
  date: ['ngày', 'Datum'], old: ['HĐ cũ', 'alter Beleg'], supplier: ['nhà cung cấp', 'Lieferant'], invoice_no: ['số HĐ', 'Rechnungsnr.'], gross: ['số tiền', 'Betrag'],
  payment: ['cách trả', 'Zahlart'], tax_id: ['mã số thuế', 'USt-IdNr'], taxes: ['thuế', 'MwSt'], tax_row: ['thuế lệch', 'MwSt-Abweichung'],
  tax_rate: ['% thuế lệch', 'Steuersatz'], tax_sum: ['tổng thuế lệch', 'Summe MwSt'], lines: ['dòng hàng', 'Positionen'], lines_sum: ['tổng dòng lệch', 'Summe Positionen'],
}
const FLAG: Record<string, string> = { tax_row: 'sum_mismatch', tax_sum: 'sum_mismatch', lines_sum: 'lines_mismatch', tax_id: 'missing_tax_id' }

function check(d: Doc) {
  const taxes = (d.nh_document_taxes || []).map((x) => ({ rate: Number(x.rate), net: Number(x.net), tax: Number(x.tax), gross: Number(x.gross) }))
  const raw = (d.nh_document_lines || []).map((l) => ({ ...l, total: Number(l.total), unit_price: l.unit_price == null ? null : Number(l.unit_price), rate: l.rate == null ? null : Number(l.rate) }))
  const lines = raw
  const pay = d.nh_document_payments || []
  const problems = autoProblems({ doc_date: d.doc_date, supplier: d.supplier, invoice_no: d.invoice_no, seller_tax_id: d.seller_tax_id, gross: Number(d.gross), taxes, payment: null, lines },
    pay.length ? pay[0].method : null)
  // Hoá đơn cũ (> 400 ngày, nhập sổ tháng trước) không phải lỗi: chỉ ghi chú "HĐ cũ", vẫn duyệt nhanh được
  const i = problems.indexOf('date')
  if (i >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(d.doc_date || '') && d.doc_date <= new Date().toISOString().slice(0, 10)) problems.splice(i, 1)
  return { lines, problems, canApprove: pay.length > 0 && !!d.doc_date && Number(d.gross) > 0, guess: pay.length ? null : aiPayment(d.ocr_text) }
}

/** Cách trả AI đọc được trên hoá đơn (chỉ để gợi ý) */
function aiPayment(ocr: string | null): PayMethod | null {
  if (!ocr?.startsWith('AI: ')) return null
  try { const p = JSON.parse(ocr.slice(4))?.payment; return p === 'cash' || p === 'card' || p === 'transfer' ? p : null } catch { return null }
}

export function QuickReview({ docs, rid, onDone }: { docs: Doc[]; rid: string; onDone: () => void }) {
  const t = useT()
  const { lang } = useLang()
  const [busy, setBusy] = useState<string | null>(null)
  const [gone, setGone] = useState<Set<string>>(new Set())
  // Hoá đơn có lỗi (thuế lệch, tổng dòng lệch…) hoặc chưa duyệt được luôn nằm trên cùng (người dùng 07.12.2026)
  const rows = useMemo(() => {
    const rank = (x: ReturnType<typeof check>) => x.problems.length ? 0 : !x.canApprove ? 1 : 2
    return docs.filter((d) => !gone.has(d.id)).map((d) => ({ d, ...check(d) })).sort((a, b) => rank(a) - rank(b))
  }, [docs, gone])
  const clean = rows.filter((x) => x.canApprove && !x.problems.length)
  const old = (d: Doc) => d.doc_date < new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const picked = rows.filter((x) => sel.has(x.d.id))
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  async function setPayment(method: PayMethod) {
    setBusy('pay')
    try {
      const ids = picked.map((x) => x.d.id)
      const { error: e1 } = await supabase.from('nh_document_payments').delete().in('document_id', ids)
      if (e1) throw e1
      const { error: e2 } = await supabase.from('nh_document_payments').insert(picked.map((x) => ({ document_id: x.d.id, method, amount: Number(x.d.gross) })))
      if (e2) throw e2
      toast(`✓ ${t(method)}: ${ids.length}`)
      setSel(new Set())
    } catch (e) { toast(errMsg(e)) }
    setBusy(null); onDone()
  }

  async function delPicked() {
    const list = picked.map((x) => x.d)
    const total = list.reduce((s0, d) => s0 + Number(d.gross || 0), 0)
    if (!list.length || !confirm(`${t('confirmDelete')}\n${t('delN', { n: String(list.length) })} · ${eur(total)}`)) return
    setBusy('del')
    const done = new Set<string>(); let err: unknown = null
    for (const d of list) { try { await deleteDoc(d); done.add(d.id) } catch (e) { err = e } }
    setGone((s0) => new Set([...s0, ...done])); setSel(new Set())
    toast(err ? `${t('deleted')}: ${done.size}/${list.length} · ${errMsg(err)}` : `${t('deleted')}: ${done.size}`)
    setBusy(null); onDone()
  }

  async function approve(x: (typeof rows)[number]) {
    const flags = [...new Set(x.problems.map((p) => FLAG[p]).filter(Boolean))]
    const { error } = await supabase.from('nh_documents').update({ status: 'reviewed', flags }).eq('id', x.d.id)
    if (error) throw error
    setGone((s) => new Set(s).add(x.d.id))
  }
  async function one(x: (typeof rows)[number]) {
    if (x.problems.length && !confirm(`${x.d.supplier || ''}: ${x.problems.map((p) => P[p]?.[lang === 'de' ? 1 : 0] || p).join(', ')}\n\n${t('quickAnyway')}`)) return
    setBusy(x.d.id)
    try { await approve(x) } catch (e) { toast(errMsg(e)) }
    setBusy(null); onDone()
  }
  // Duyệt nhanh các hoá đơn đã chọn (người dùng yêu cầu 05.12.2026)
  async function approvePicked() {
    const ok = picked.filter((x) => x.canApprove), warn = ok.filter((x) => x.problems.length).length, skip = picked.length - ok.length
    if (!ok.length) { toast(t('noPayment')); return }
    if (!confirm(`${t('quickAllConfirm', { n: String(ok.length) }).replace(/ không có lỗi| fehlerfreie/, '')}${warn ? `\n⚠ ${warn} × ${lang === 'de' ? 'mit Hinweis' : 'có cảnh báo'}` : ''}${skip ? `\n${skip} × ${t('noPayment')}` : ''}`)) return
    setBusy('pick'); let n = 0
    try { for (const x of ok) { await approve(x); n++ } toast(`✓ ${n}`) } catch (e) { toast(`✓ ${n} · ${errMsg(e)}`) }
    setSel(new Set()); setBusy(null); onDone()
  }
  async function all() {
    if (!confirm(t('quickAllConfirm', { n: String(clean.length) }))) return
    setBusy('all')
    try { for (const x of clean) await approve(x); toast(`✓ ${clean.length}`) } catch (e) { toast(errMsg(e)) }
    setBusy(null); onDone()
  }

  return (
    <>
      {clean.length > 0 && <button className="primary block" disabled={!!busy} style={{ marginBottom: 10 }} onClick={all}>✓ {t('quickAll', { n: String(clean.length) })}</button>}
      {rows.length > 0 && (
        <div className="card" style={{ marginBottom: 10, padding: 10, position: 'sticky', top: 0, zIndex: 2 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={picked.length === rows.length} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && picked.length < rows.length }}
              onChange={() => setSel(picked.length === rows.length ? new Set() : new Set(rows.map((x) => x.d.id)))} />
            <span>{t('selectAll')}{picked.length > 0 && ` (${picked.length})`}</span>
          </label>
          {picked.length > 0 && (
            <>
              <div className="small muted" style={{ margin: '8px 0 6px' }}>{t('setPayFor', { n: String(picked.length) })}</div>
              <div className="grid2" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                {(['cash', 'card', 'transfer'] as PayMethod[]).map((mth) => (
                  <button key={mth} className={mth === 'transfer' ? '' : 'primary'} disabled={!!busy} onClick={() => setPayment(mth)}>
                    {mth === 'cash' ? '💶' : mth === 'card' ? '💳' : '🏦'} {t(mth)}
                  </button>
                ))}
              </div>
              <button className="primary block" disabled={!!busy} style={{ marginTop: 8 }} onClick={approvePicked}>✓ {busy === 'pick' ? '…' : `${t('quickOk')} ${picked.length}`}</button>
              <button className="danger small" disabled={!!busy} style={{ marginTop: 8 }} onClick={delPicked}>🗑 {busy === 'del' ? '…' : t('delN', { n: String(picked.length) })}</button>
            </>
          )}
        </div>
      )}
      <div className="list">
        {rows.map((x) => (
          <div className="it" key={x.d.id}>
            <input type="checkbox" checked={sel.has(x.d.id)} onChange={() => toggle(x.d.id)} style={{ flex: 'none', alignSelf: 'center', marginRight: 4 }} aria-label={x.d.supplier || ''} />
            <Link className="grow" style={{ minWidth: 0, color: 'inherit', textDecoration: 'none' }} to={`/r/${rid}/doc/${x.d.id}`}>
              <div className="t">{x.d.supplier || '—'}</div>
              <div className="small muted">{dmy(x.d.doc_date)}{x.d.invoice_no && ` · Nr. ${x.d.invoice_no}`}</div>
              <div className="small" style={{ marginTop: 2 }}>
                {(x.d.nh_document_taxes || []).map((tx) => <span key={tx.rate} className="muted" style={{ marginRight: 8 }}>{Number(tx.rate)}%: {eur(Number(tx.gross))}</span>)}
              </div>
              {(() => { const n = (x.d.nh_document_lines || []).filter((l) => !l.category_id).length; return n > 0 && <div style={{ marginTop: 4 }}><span className="tag err">{n} {t('noCat')}</span></div> })()}
              {x.problems.length > 0
                ? <div style={{ marginTop: 4 }}>{x.problems.map((p) => <span key={p} className="tag warn" style={{ marginRight: 4 }}>{P[p]?.[lang === 'de' ? 1 : 0] || p}</span>)}</div>
                : <div style={{ marginTop: 4 }}><span className="tag">✓ OK</span>{old(x.d) && <span className="tag" style={{ marginLeft: 4 }}>{P.old[lang === 'de' ? 1 : 0]}</span>}</div>}
            </Link>
            <div className="right" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
              <div className="num">{eur(x.d.gross)}</div>
              <div>{(x.d.nh_document_payments || []).length
                ? (x.d.nh_document_payments || []).map((p) => <PayTag key={p.method} m={p.method} />)
                : <span className="tag err">{t('noPayment')}</span>}</div>
              {x.guess && <div className="small muted">{t('aiGuess')}: {t(x.guess)}</div>}
              {x.canApprove
                ? <button className={x.problems.length ? '' : 'primary'} disabled={!!busy} style={{ minHeight: 36, padding: '6px 12px' }} onClick={() => one(x)}>{busy === x.d.id ? '…' : `✓ ${t('quickOk')}`}</button>
                : <Link className="btn" style={{ minHeight: 36, padding: '6px 12px' }} to={`/r/${rid}/doc/${x.d.id}`}>{t('open')} →</Link>}
              <button className="ghost small" disabled={!!busy} title={t('delete')} onClick={async () => {
                if (!confirm(`${t('confirmDelete')}\n${x.d.supplier || '—'} · ${dmy(x.d.doc_date)} · ${eur(x.d.gross)}`)) return
                try { await deleteDoc(x.d); setGone((s) => new Set(s).add(x.d.id)); toast(t('deleted')); onDone() } catch (e) { toast(errMsg(e)) }
              }}>🗑 {t('delete')}</button>
            </div>
          </div>
        ))}
        {!rows.length && <div className="it muted">{t('noData')}</div>}
      </div>
    </>
  )
}
