import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { dropProps } from '../lib/drop'
import { supabase, errMsg, type Category, type PayMethod } from '../lib/supabase'
import { canManage, useApp, useRole } from '../lib/app'
import { useLang, useT } from '../lib/i18n'
import { monthLabel, todayIso, r2 } from '../lib/format'
import { BLUR_LIMIT, compressImage, parseEInvoice, parseInvoice, parseZbon, pdfEmbeddedXml, readText, sharpness, unlockPdf, type ParsedInvoice } from '../lib/ocr'
import { dupKey, findDuplicate, isKbLocked, saveChildren, uploadFiles } from '../lib/data'
import { splitScan, type ScanGroup } from '../lib/bulk'
import { categorizeLines } from '../lib/categorize'
import { Top, toast, useRestaurant } from '../components/ui'
import Scanner, { type ScannedPage } from '../components/Scanner'
import { aiReadInvoice, aiReadZbonFull, lastAiError, saveZReport } from '../lib/ai'
import { autoProblems } from '../lib/autocheck'
import { jobEnd, jobItem, jobNote, jobs, jobStart, jobText } from '../lib/jobs'

type Kind = 'purchase' | 'zbon' | 'sales'
interface Page { blob: Blob; name: string; type: string; preview: string; blurry: boolean; key?: string }

// Hàng đợi ở nền (không mất khi chuyển trang trong app); thanh báo chung ở JobBar
const queue = jobs
function bump(d: number) { if (d > 0) jobStart(); else jobEnd() }
const say = jobText
// Chung cho mọi lượt trong tab: tránh lưu trùng khi gửi lại cùng file lúc lượt trước chưa xong
const knownKeys = new Set<string>()
const sentFiles = new Set<string>()

/** Chạy tối đa 3 việc cùng lúc (AI đọc mỗi hoá đơn mất vài giây) */
async function eachParallel<T>(items: T[], fn: (x: T) => Promise<void>, n = 5) {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) await fn(items[next++]) }))
}

/** Đọc một hoá đơn (AI, lỗi thì e-Rechnung/Tesseract) và lưu. null = trùng, bỏ qua.
 *  Nhân viên: luôn Chờ kiểm tra, không gán Bar/Thẻ (người phụ trách/chủ quyết định). */
async function saveInvoice(rid: string, g: ScanGroup, o: {
  kind?: 'purchase' | 'sales'; manage: boolean; pay: PayMethod | null; categories: Category[]; known?: Set<string>
  onDup?: (pi: ParsedInvoice, date: string, gross: number) => boolean; onUpload?: () => void; onBank?: () => void
}): Promise<{ id: string; auto: boolean; held: string | null; supplier: string | null; gross: number } | null> {
  const kind = o.kind || 'purchase'
  const files0 = g.blobs.map((blob, i) => ({ blob, type: g.types[i] }))
  const hasXml = g.types.some((x) => x.includes('xml'))
  const aiInv = !hasXml ? await aiReadInvoice(rid, files0.filter((f) => !f.type.includes('xml'))) : null
  // AI lỗi: ghi lý do vào đầu văn bản đọc được, để xem lại sau
  let text = aiInv ? 'AI: ' + JSON.stringify(aiInv) : !hasXml && lastAiError ? `[AI-Fehler: ${lastAiError}]\n` : ''
  let parsedE: ParsedInvoice | null = null
  for (const p of aiInv ? [] : files0) {
    if (p.type.includes('xml')) { const x = await p.blob.text(); parsedE = parseEInvoice(x); text += x.slice(0, 20000); continue }
    if (p.type === 'application/pdf') { const x = await pdfEmbeddedXml(p.blob); if (x) parsedE = parseEInvoice(x) }
    try { text += (await readText(p.blob, p.type)) + '\n' } catch { /* đọc lỗi: nhập tay */ }
  }
  o.onUpload?.()
  // Kontoauszug ngân hàng: không phải hoá đơn, không lưu (người dùng yêu cầu 05.12.2026)
  if (aiInv?.doc_type === 'bank_statement') { o.onBank?.(); return null }
  const pi = parsedE || aiInv || parseInvoice(text)
  const date = pi.doc_date || todayIso()
  const gross = r2(pi.gross || pi.taxes.reduce((s, x) => s + x.gross, 0))
  // Trùng: cùng số HĐ + ngày + số tiền (cả trong cùng lượt scan)
  const key = dupKey({ supplier: pi.supplier, invoice_no: pi.invoice_no, doc_date: date, gross })
  const inBatch = !!key && !!o.known?.has(key)
  if (key) o.known?.add(key) // đánh dấu trước khi chờ, vì các hoá đơn khác đang đọc song song
  const dup = inBatch || await findDuplicate(rid, pi.supplier, date, gross, undefined, pi.invoice_no)
  if (dup && !(o.onDup?.(pi, date, gross))) return null
  const files = await uploadFiles(rid, date, g.blobs, g.names)
  const payment = o.manage ? o.pay || pi.payment : null
  // Chủ/quản lý tải lên, AI (hoặc e-Rechnung) đọc đủ và khớp, không trùng -> duyệt luôn
  // Trả tiền mặt vào tháng Kassenbuch đã khoá: không duyệt, để Chờ kiểm tra và báo mở khoá
  const held = payment === 'cash' && await isKbLocked(rid, date.slice(0, 7)) ? date.slice(0, 7) : null
  const auto = !held && o.manage && kind === 'purchase' && !dup && !!(parsedE || aiInv) && autoProblems({ ...pi, gross }, payment).length === 0
  const { data: doc, error } = await supabase.from('nh_documents').insert({
    restaurant_id: rid, kind, ...(kind === 'purchase' && pi.is_credit ? { is_credit: true, ref_invoice_no: pi.ref_invoice_no || null } : {}), status: auto ? 'reviewed' : 'uploaded', doc_date: date, period: date.slice(0, 7),
    supplier: pi.supplier, invoice_no: pi.invoice_no, seller_tax_id: pi.seller_tax_id, gross, files, ocr_text: text.slice(0, 50000),
  }).select().single()
  if (error) throw error
  // Lưu nhà cung cấp mới vào danh sách
  if (pi.supplier) {
    const { data: ex } = await supabase.from('nh_suppliers').select('id').ilike('name', pi.supplier.replace(/[%_]/g, '')).limit(1)
    if (!ex?.length) await supabase.from('nh_suppliers').insert({ name: pi.supplier, tax_id: pi.seller_tax_id })
  }
  const cids = await categorizeLines(rid, pi.lines, pi.supplier, o.categories)
  await saveChildren(doc.id,
    payment ? [{ method: payment, amount: gross }] : [],
    pi.taxes,
    pi.lines.map((l, i) => ({ pos: i, name: l.name, qty: l.qty, unit: l.unit || null, unit_price: l.unit_price, total: l.total, rate: l.rate, category_id: cids[i] })),
    false)
  return { id: doc.id, auto, held, supplier: pi.supplier, gross }
}

export default function Scan() {
  const { rid } = useParams()
  const [sp] = useSearchParams()
  const t = useT()
  const { lang } = useLang()
  const nav = useNavigate()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const { categories } = useApp()
  const m = canManage(role)
  const [kind, setKind] = useState<Kind>((sp.get('type') as Kind) || 'purchase')
  const [pages, setPages] = useState<Page[]>([])
  const [busy, setBusy0] = useState('')
  const [prep, setPrep] = useState('')
  const setBusy = (x: string) => { setBusy0(x); if (queue.n) say(x) }
  const [pay, setPay] = useState<PayMethod | null>(null)
  const [staffDone, setStaffDone] = useState(false)
  const [scanner, setScanner] = useState(false)
  const cam = useRef<HTMLInputElement>(null)
  const pick = useRef<HTMLInputElement>(null)

  useEffect(() => () => pages.forEach((p) => URL.revokeObjectURL(p.preview)), []) // eslint-disable-line
  // tải sẵn bộ xử lý ảnh khi mở trang scan, để máy scan và ảnh chụp xử lý ngay
  const [, rerender] = useState(0)
  useEffect(() => { const f = () => rerender((x) => x + 1); queue.subs.add(f); return () => { queue.subs.delete(f) } }, [])

  async function addFiles(fl: FileList | null) {
    if (!fl) return
    const add: Page[] = [], list = Array.from(fl)
    for (const [i, f] of list.entries()) {
      if (list.length > 3) setPrep(`🖼 ${i + 1}/${list.length}`)
      const key = `${f.name}|${f.size}|${f.lastModified}`
      if (f.type.startsWith('image/')) {
        // Không cắt mép tự động: giữ nguyên cả tờ hoá đơn, chỉ giảm dung lượng, AI tự đọc
        const blob = await compressImage(f)
        const sh = await sharpness(blob)
        add.push({ blob, name: f.name.replace(/\.\w+$/, '') + '.jpg', type: 'image/jpeg', preview: URL.createObjectURL(blob), blurry: sh < BLUR_LIMIT, key })
      } else {
        const type = f.type || (f.name.endsWith('.xml') ? 'application/xml' : '')
        let blob: Blob = f
        if (type === 'application/pdf') try { blob = await unlockPdf(f) } catch { /* giữ file gốc */ }
        add.push({ blob, name: f.name, type, preview: '', blurry: false, key })
      }
    }
    setPrep('')
    setPages((p) => [...p, ...add])
  }

  async function fromScanner(ps: ScannedPage[]) {
    setScanner(false)
    const add: Page[] = []
    for (const p of ps) {
      const { blob, preview } = p
      add.push({ blob, name: 'scan.jpg', type: 'image/jpeg', preview, blurry: (await sharpness(blob)) < BLUR_LIMIT })
    }
    setPages((x) => [...x, ...add])
  }

  // Nhân viên: bấm Lưu là xong. AI đọc, tách hoá đơn và lưu ở nền (vào Chờ kiểm tra, chưa có Bar/Thẻ),
  // nhân viên scan tiếp được ngay. Người phụ trách/chủ quyết định Bar hay Thẻ trong Chờ kiểm tra.
  function staffSave() {
    const ps = pages, rr = rid!, tt = t
    setPages([]); setPay(null); setStaffDone(true)
    bump(1)
    ;(async () => {
      try {
        const groups = await splitScan(rr, ps)
        const known = knownKeys
        let ok = 0, dup = 0, err = '', bank = 0
        await eachParallel(groups, async (g) => {
          let b = false
          const lb = g.pages || ps.map((p) => p.name).slice(0, 3).join(', ')
          try {
            const res = await saveInvoice(rr, g, { manage: false, pay: null, categories, known, onBank: () => { b = true; bank++ } })
            if (res) { ok++; jobItem(true, `${lb}: ${res.supplier || '—'} · ${res.gross.toFixed(2).replace('.', ',')} €`) }
            else if (!b) { dup++; jobItem(false, `${lb}: ${tt('duplicate')}`) } else jobItem(false, `${lb}: Kontoauszug`)
          } catch (e) { err = errMsg(e); jobItem(false, `${lb}: ${err}`) }
        })
        const msg = `${ok ? '✓' : '⚠'} ${tt('staffResult', { n: String(ok) })}${dup ? ` · ${tt('dupSkipped', { n: String(dup) })}` : ''}${bank ? ` · ${bank} ${(lang === 'de' ? 'Kontoauszug übersprungen' : 'Kontoauszug, bỏ qua')}` : ''}${err ? ` · ${err}` : ''}`
        toast(msg); jobNote(msg)
      } catch (e) { toast(errMsg(e)); jobNote('⚠ ' + errMsg(e)) }
      finally { ps.forEach((p) => p.preview && URL.revokeObjectURL(p.preview)); bump(-1) }
    })()
  }

  async function process() {
    if (!pages.length || !r) return
    const keys = pages.map((p) => p.key).filter(Boolean) as string[]
    if (keys.length && keys.every((k) => sentFiles.has(k)) && !window.confirm(t('resendWarn'))) return
    keys.forEach((k) => sentFiles.add(k))
    if (!m && kind === 'purchase') return staffSave()
    bump(1)
    try {
      setBusy(t('reading'))
      if (kind !== 'zbon') {
        // Nhiều hoá đơn trong một lần scan: AI tách theo trang rồi lưu từng hoá đơn
        const all: ScanGroup = { blobs: pages.map((p) => p.blob), types: pages.map((p) => p.type), names: pages.map((p) => p.name), pages: '' }
        const groups = kind === 'purchase' ? await splitScan(rid!, pages, setBusy) : [all]
        if (groups.length > 1) {
          const known = knownKeys
          let auto = 0, open = 0, dup = 0, done = 0, bank = 0, fail = 0
          const held = new Map<string, string>()
          setBusy(`📄 0/${groups.length}`)
          await eachParallel(groups, async (g) => {
            let b = false
            // Lỗi một hoá đơn không làm dừng các hoá đơn khác; ghi lại để xem chi tiết
            try {
              const res = await saveInvoice(rid!, g, { manage: m, pay, categories, known, onBank: () => { b = true; bank++ } })
              if (!res) { if (!b) { dup++; jobItem(false, `${g.pages}: ${t('duplicate')}`) } else jobItem(false, `${g.pages}: Kontoauszug`) }
              else { if (res.auto) auto++; else open++; jobItem(true, `${g.pages}: ${res.supplier || '—'} · ${res.gross.toFixed(2).replace('.', ',')} €${res.auto ? '' : ` (${t('toReview')})`}`) }
              if (res?.held) held.set(res.id, res.held)
            } catch (e) { fail++; jobItem(false, `${g.pages}: ${errMsg(e)}`) }
            setBusy(`📄 ${++done}/${groups.length}`)
          })
          const msg = `✓ ${t('staffResult', { n: String(auto + open) })}${auto ? ` · ${t('autoOk')}: ${auto}` : ''}${open ? ` · ${t('toReview')}: ${open}` : ''}${dup ? ` · ${t('dupSkipped', { n: String(dup) })}` : ''}${bank ? ` · ${bank} ${lang === 'de' ? 'Kontoauszug übersprungen' : 'Kontoauszug, bỏ qua'}` : ''}${fail ? ` · ⚠ ${fail} ${lang === 'de' ? 'Fehler' : 'lỗi'}` : ''}`
          toast(msg); jobNote(msg)
          if (held.size) alert(t('kbLockedPending', { m: [...new Set(held.values())].map(monthLabel).join(', '), n: String(held.size) }))
          setPages([]); setPay(null); setBusy('')
          if (open) nav(`/r/${rid}?v=review`)
          return
        }
        let bankOne = false
        const res = await saveInvoice(rid!, groups[0], {
          kind, manage: m, pay, categories,
          onDup: (pi, date, gross) => window.confirm(`${t('duplicate')}\n\n${pi.supplier} · ${date.split('-').reverse().join('.')} · ${gross.toFixed(2).replace('.', ',')} €\n\n${t('saveAnyway')}?`),
          onUpload: () => setBusy(t('uploading')),
          onBank: () => { bankOne = true },
        })
        if (lastAiError) toast(`⚠ AI: ${lastAiError}`)
        if (!res && bankOne) { const m0 = lang === 'de' ? 'Kontoauszug erkannt – kein Beleg, nicht gespeichert' : 'Đây là Kontoauszug ngân hàng, không phải hoá đơn – không lưu'; setBusy(''); setPages([]); toast(m0); jobNote(m0); return }
        if (!res) { setBusy(''); toast(t('duplicate')); jobNote(t('duplicate')); return }
        jobNote(`${res.auto ? '✓' : '🔎'} ${res.supplier || '—'} · ${res.gross.toFixed(2).replace('.', ',')} €`)
        if (res.auto) { toast(`✓ ${t('autoOk')}: ${res.supplier} · ${res.gross.toFixed(2).replace('.', ',')} €`); setPages([]); setPay(null); setBusy(''); return }
        if (res.held) alert(t('kbLockedSave', { m: monthLabel(res.held) }))
        nav(`/r/${rid}/doc/${res.id}`)
        return
      }
      // Z-Bon
      const imgs = pages.filter((p) => !p.type.includes('xml'))
      const full = await aiReadZbonFull(rid!, imgs)
      const aiZ = full?.z ?? null
      // Z tổng (nhiều ngày / cả tháng): chỉ lưu vào thư mục Z-Bon, không vào Kassenbuch
      if (aiZ && full?.period && (full.period.to || aiZ.z_date)) {
        setBusy(t('uploading'))
        const end = (full.period.to || aiZ.z_date)!
        const files = await uploadFiles(rid!, end, pages.map((p) => p.blob), pages.map((p) => p.name))
        const rep = await saveZReport(rid!, aiZ, full.period, files, pages.map((p) => p.name).join(', '))
        toast(`✓ ${lang === 'de' ? 'Z-Gesamtbericht im Ordner Z-Bon abgelegt (nicht im Kassenbuch)' : 'Đã lưu Z tổng vào thư mục Z-Bon (không vào Kassenbuch)'}`)
        setPages([]); setBusy('')
        nav(`/r/${rid}/archive?f=Rechnungsausgang&m=${rep.period}`)
        return
      }
      let text = aiZ ? 'AI: ' + JSON.stringify(aiZ) : ''
      if (!aiZ) for (const p of imgs) { try { text += (await readText(p.blob, p.type)) + '\n' } catch { /* đọc lỗi: nhập tay */ } }
      setBusy(t('uploading'))
      const z = aiZ || parseZbon(text, r.pos_type, r.pos_payment_map)
      const date = z.z_date || todayIso()
      const files = await uploadFiles(rid!, date, pages.map((p) => p.blob), pages.map((p) => p.name))
      nav(`/r/${rid}/z/new`, { state: { parsed: z, files, ocr_text: text } })
    } catch (e) {
      toast(errMsg(e)); jobNote('⚠ ' + errMsg(e)); setBusy('')
    } finally { bump(-1) }
  }

  if (!r) return null
  const blurry = pages.some((p) => p.blurry)

  return (
    <>
      <Top title={t('scan')} sub={r.name} back={`/r/${rid}`} />
      <div className="page drop-page" {...dropProps((fl) => { setStaffDone(false); addFiles(fl) })}>
        {m && (
          <div className="seg" style={{ marginBottom: 12 }}>
            {(['purchase', 'zbon', 'sales'] as Kind[]).map((k) => (
              <button key={k} className={kind === k ? 'sel' : ''} onClick={() => setKind(k)}>
                {k === 'purchase' ? t('scanInvoice') : k === 'zbon' ? t('scanZbon') : t('scanSales')}
              </button>
            ))}
          </div>
        )}
        {staffDone && <div className="alert ok">✓ {t('staffQueued')} {t('staffNote')}</div>}
        {prep && <div className="alert warn" style={{ display: 'flex', alignItems: 'center', gap: 8, position: 'sticky', top: 0, zIndex: 3 }}><span className="spinner" style={{ width: 18, height: 18, flex: 'none' }} /><span>{prep ? `${t('preparing')} ${prep}` : <>{queue.text && <b>{queue.text} · </b>}{t('staffWorking', { n: String(queue.n) })}</>}</span></div>}

        <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
        <input ref={pick} type="file" accept="image/*,application/pdf,.xml,text/xml,application/xml" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />

        <button className="primary huge" onClick={() => { setStaffDone(false); setScanner(true) }}>📷 {pages.length ? t('addPage') : t('takePhoto')}</button>
        <button className="block" style={{ marginTop: 8 }} onClick={() => { setStaffDone(false); pick.current?.click() }}>📁 {t('chooseFile')}<span className="drop-hint">{t('dropHint')}</span></button>
        {kind === 'purchase' && <div className="small muted" style={{ marginTop: 8 }}>{t('splitHint')}</div>}
        {scanner && <Scanner plain onDone={fromScanner} onCancel={() => setScanner(false)} onFallback={() => cam.current?.click()} />}

        {pages.length > 0 && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="thumbs">
              {pages.map((p, i) => (
                <div key={i} style={{ position: 'relative' }}>
                  {p.preview ? <img src={p.preview} alt="" style={p.blurry ? { outline: '3px solid var(--warn)' } : undefined} /> : <div className="pdf">{p.type.includes('xml') ? 'XML' : 'PDF'}</div>}
                  <button className="ghost" style={{ position: 'absolute', top: 0, right: 0, minHeight: 30, padding: 4 }} onClick={() => setPages((ps) => ps.filter((_, j) => j !== i))}>✕</button>
                </div>
              ))}
            </div>
            {blurry && <div className="alert warn">{t('blurry')}</div>}

            {m && kind !== 'zbon' && (
              <>
                <h3>{t('payment')}</h3>
                <div className="seg">
                  {(['cash', 'card', 'transfer'] as PayMethod[]).map((x) => (
                    <button key={x} className={pay === x ? 'sel' : ''} onClick={() => setPay(pay === x ? null : x)}>{t(x)}</button>
                  ))}
                </div>
              </>
            )}
            <button className="primary block" style={{ marginTop: 12 }} disabled={!!busy} onClick={process}>
              {busy || (m ? `${t('scan')} →` : t('save'))}
            </button>
          </div>
        )}
        {busy && <div className="center" style={{ minHeight: 120 }}><div className="spinner" /></div>}
      </div>
    </>
  )
}
