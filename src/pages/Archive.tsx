import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { dropProps } from '../lib/drop'
import { supabase, errMsg, type Doc, type PayMethod, type ZBon } from '../lib/supabase'
import { canManage, catName, useApp, useRole } from '../lib/app'
import { useLang, useT } from '../lib/i18n'
import { dmy, eur, monthLabel, monthRange, parseNum, thisMonth } from '../lib/format'
import { DateField } from '../components/PeriodBar'
import { fillFromMemory } from '../lib/categorize'
import { jobEnd, jobItem, jobNote, jobStart, jobText } from '../lib/jobs'
import { DOC_SELECT, deleteDoc, docsInRange, folderParts, dupKey, lockedPeriods, supplierKey } from '../lib/data'
import { download, filesPdf, folderFiles, folderPdf, scansZip, uploadedPdf, type ExtraBeleg, type Folder } from '../lib/pdf'
import PdfSheet from '../components/PdfSheet'
import { PayTag, Top, toast, useRestaurant } from '../components/ui'
import { MonthBar } from '../components/MonthBar'
import { liveFlags } from '../lib/lines'
import { fillUnits } from '../lib/ai'
import { zChecks } from '../lib/zcheck'
import { bulkUpload, bulkZbon, MAX_MB, MAX_PAGES, type BulkResult, type ZBulkResult } from '../lib/bulk'
import { TileIcon } from '../components/Icons'

const FOLDERS: Folder[] = ['Bargeld', 'Rechnungseingang', 'Rechnungsausgang']
// Tên hiển thị gọn; tên file xuất ra vẫn giữ tên chuyên môn (Rechnungseingang / Rechnungsausgang)
const LABEL: Record<Folder, string> = { Bargeld: 'Bargeld', Rechnungseingang: 'Rechnung', Rechnungsausgang: 'Z-Bon' }

export default function Archive() {
  const { rid } = useParams()
  const t = useT()
  const { lang } = useLang()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const m = canManage(role)
  const { categories, reload } = useApp()
  const [sp] = useSearchParams()
  const nav = useNavigate()
  // Tháng và thư mục nằm trên đường dẫn, để quay lại từ hoá đơn vẫn đúng tháng / thư mục đang xem
  const period = /^\d{4}-\d{2}$/.test(sp.get('m') || '') ? sp.get('m')! : thisMonth()
  // f=up: thư mục "Đã tải lên" = chứng từ tải lên trong tháng này (theo ngày tải lên, không theo ngày hoá đơn)
  const up = sp.get('f') === 'up'
  const folder = up ? null : sp.get('f') as Folder | null
  const url = (f: Folder | null, p: string) => `/r/${rid}/archive?${f ? `f=${f}&` : ''}m=${p}`
  const setFolder = (f: Folder | null) => nav(url(f, period))
  const setPeriod = (p: string) => nav(url(folder, p), { replace: true })
  const [docs, setDocs] = useState<Doc[]>([])
  const [zbons, setZbons] = useState<ZBon[]>([])
  // Z tổng (nhiều ngày / cả tháng): chỉ lưu trong thư mục Z-Bon, không vào Kassenbuch
  const [zrep, setZrep] = useState<{ id: string; date_from: string | null; date_to: string | null; total: number; files: string[] }[]>([])
  const [view, setView] = useState<{ blob: Blob; name: string } | null>(null)
  const [extra, setExtra] = useState<ExtraBeleg[]>([])
  const [locked, setLocked] = useState(false)
  const [unitBusy, setUnitBusy] = useState('')
  // Tìm nhanh hoá đơn (người dùng 08.12.2026): số HĐ / nhà cung cấp / tên hàng, số tiền, khoảng ngày, mọi tháng
  const [q, setQ] = useState('')
  const [qAmt, setQAmt] = useState('')
  const [qFrom, setQFrom] = useState<string | null>(null)
  const [qTo, setQTo] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [found, setFound] = useState<Doc[] | null>(null)
  const [fPay, setFPay] = useState(''); const [fRate, setFRate] = useState(''); const [fCat, setFCat] = useState(''); const [fSup, setFSup] = useState('')
  const [busy, setBusy] = useState('')
  const [tick, setTick] = useState(0)
  const [bulk, setBulk] = useState<BulkResult | null>(null)
  const [zb, setZb] = useState<ZBulkResult | null>(null)
  // Chọn nhiều chứng từ để xoá một lần
  const [pick, setPick] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [delBusy, setDelBusy] = useState('')
  const [ups, setUps] = useState<Doc[] | null>(null)
  // Sắp xếp "Đã tải lên": theo nhà cung cấp (hoá đơn cùng nơi đứng cạnh nhau) hoặc theo giờ tải lên; nhớ lựa chọn
  const [upSort, setUpSort0] = useState<'sup' | 'time'>(() => { try { return localStorage.getItem('upSort') === 'time' ? 'time' : 'sup' } catch { return 'sup' } })
  const setUpSort = (v: 'sup' | 'time') => { setUpSort0(v); try { localStorage.setItem('upSort', v) } catch { /* bỏ qua */ } }
  // Ô tích "đã kiểm tra" cho từng chứng từ (đối chiếu với email/giấy tờ), lưu trên máy này
  const [upChk, setUpChk] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem('upChecked') || '[]')) } catch { return new Set() } })
  const toggleChk = (id: string) => setUpChk((s0) => {
    const n = new Set(s0); if (n.has(id)) n.delete(id); else n.add(id)
    try { localStorage.setItem('upChecked', JSON.stringify([...n].slice(-5000))) } catch { /* bỏ qua */ }
    return n
  })
  const upGroups = useMemo(() => {
    if (!ups) return null
    if (upSort === 'time') return [{ key: '', name: '', list: ups }]
    const g = new Map<string, { key: string; name: string; list: Doc[] }>()
    for (const d of ups) {
      const k = supplierKey(d.supplier) || '—'
      const x = g.get(k) || { key: k, name: d.supplier || '—', list: [] }
      x.list.push(d); g.set(k, x)
    }
    const out = [...g.values()].sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }))
    out.forEach((x) => x.list.sort((a, b) => a.doc_date.localeCompare(b.doc_date)))
    return out
  }, [ups, upSort])
  useEffect(() => {
    if (!rid) return
    setUps(null)
    const { from, to } = monthRange(period)
    // lấy rộng thêm 1 ngày mỗi bên rồi lọc theo giờ Berlin
    const a = new Date(Date.parse(from) - 864e5).toISOString(), b = new Date(Date.parse(to) + 2 * 864e5).toISOString()
    supabase.from('nh_documents').select(DOC_SELECT).eq('restaurant_id', rid).gte('created_at', a).lt('created_at', b).order('created_at', { ascending: false }).limit(2000)
      .then(({ data, error }) => {
        if (error) { toast(errMsg(error)); return }
        const list = ((data || []) as Doc[]).filter((d) => new Date(d.created_at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }).slice(0, 7) === period)
        setUps(list)
        fillFromMemory(list).then((n) => { if (n) setUps([...list]) }).catch(() => {})
      })
  }, [rid, period, tick])
  useEffect(() => { setPick(false); setSel(new Set()) }, [folder, period])

  useEffect(() => {
    if (!rid) return
    const { from, to } = monthRange(period)
    docsInRange(rid, from, to, true).then(async (ds) => { setDocs(ds); if (await fillFromMemory(ds).catch(() => 0)) setDocs([...ds]) }).catch((e) => toast(errMsg(e)))
    if (m) supabase.from('nh_zbons').select('*').eq('restaurant_id', rid).eq('period', period).order('z_date').then(({ data }) => setZbons((data || []) as ZBon[]))
    if (m) supabase.from('nh_zbon_reports').select('id, date_from, date_to, total, files').eq('restaurant_id', rid).eq('period', period).order('created_at').then(({ data }) => setZrep((data || []) as typeof zrep))
    lockedPeriods(rid).then((s) => setLocked(s.has(period)))
    // Chi/thu khác trong Kassenbuch có ảnh hoá đơn -> thuộc thư mục Bargeld
    if (m) supabase.from('nh_cash_moves').select('move_date, type, description, files').eq('restaurant_id', rid).eq('period', period).then(({ data }) =>
      setExtra((data || []).filter((x) => x.files?.length).map((x) => ({ date: x.move_date, name: x.description || (x.type === 'sonstige_einnahme' ? 'Sonstige Einnahme' : 'Sonstige Ausgabe'), files: x.files }))))
  }, [rid, period, m, tick])

  const qActive = q.trim().length >= 2 || parseNum(qAmt) > 0 || !!qFrom || !!qTo
  useEffect(() => {
    if (!qActive) { setFound(null); return }
    const id = setTimeout(async () => {
      setSearching(true)
      try {
        const text = q.trim().replace(/[,()%*]/g, ' ').trim()
        const amt = parseNum(qAmt)
        let qq = supabase.from('nh_documents').select(DOC_SELECT).eq('restaurant_id', rid!).order('doc_date', { ascending: false }).limit(300)
        if (qFrom) qq = qq.gte('doc_date', qFrom)
        if (qTo) qq = qq.lte('doc_date', qTo)
        if (amt > 0) qq = qq.gte('gross', amt - 0.05).lte('gross', amt + 0.05)
        if (text.length >= 2) {
          const { data: ls } = await supabase.from('nh_document_lines').select('document_id').ilike('name', `%${text}%`).limit(300)
          const ids = [...new Set((ls || []).map((x) => x.document_id))]
          const conds = [`supplier.ilike.%${text}%`, `invoice_no.ilike.%${text.replace(/\s+/g, '%')}%`, ...(ids.length ? [`id.in.(${ids.join(',')})`] : [])]
          qq = qq.or(conds.join(','))
        }
        const { data, error } = await qq
        if (error) throw error
        setFound((data || []) as Doc[])
      } catch (e) { toast(errMsg(e)) } finally { setSearching(false) }
    }, 400)
    return () => clearTimeout(id)
  }, [q, qAmt, qFrom, qTo, rid]) // eslint-disable-line
  const clearSearch = () => { setQ(''); setQAmt(''); setQFrom(null); setQTo(null) }

  const subs = categories.filter((c) => c.parent_id)
  const suppliers = useMemo(() => [...new Set(docs.map((d) => d.supplier).filter(Boolean))].sort() as string[], [docs])

  // Chứng từ trùng trong tháng: cùng số HĐ + ngày + số tiền (xem dupKey).
  // Mỗi nhóm giữ 1 bản gốc (ưu tiên bản đã duyệt, rồi bản tải lên sớm nhất), chỉ các bản còn lại mang dấu "trùng".
  const dupIds = useMemo(() => {
    const groups = new Map<string, Doc[]>(), out = new Set<string>()
    for (const d of docs) {
      const k = dupKey(d); if (!k) continue
      const g = groups.get(k); if (g) { if (!g.some((x) => x.id === d.id)) g.push(d) } else groups.set(k, [d])
    }
    const rank = (d: Doc) => (d.status === 'uploaded' ? 1 : 0)
    for (const g of groups.values()) {
      if (g.length < 2) continue
      g.sort((a, b) => rank(a) - rank(b) || String(a.created_at || '').localeCompare(String(b.created_at || '')) || a.id.localeCompare(b.id))
      for (const d of g.slice(1)) out.add(d.id)
    }
    return out
  }, [docs])
  const items = useMemo(() => {
    const src = found || docs
    const out: { d: Doc; amount: number; method: string; folder: Folder }[] = []
    for (const d of src) for (const p of folderParts(d)) {
      if (!found && p.folder !== folder) continue
      if (fPay && p.method !== fPay) continue
      if (fRate && !(d.nh_document_taxes || []).some((x) => String(Number(x.rate)) === fRate)) continue
      if (fCat && !(d.nh_document_lines || []).some((l) => l.category_id === fCat)) continue
      if (fSup && d.supplier !== fSup) continue
      out.push({ d, amount: p.amount, method: p.method, folder: p.folder })
    }
    return out
  }, [docs, found, folder, fPay, fRate, fCat, fSup])

  // Kassenbuch khoá: máy chủ chặn xoá hoá đơn tiền mặt, còn lại xoá được
  const canDel = !!m
  const ids = [...new Set(items.map((x) => x.d.id))]
  const picked = ids.filter((id) => sel.has(id))
  const dupVisible = ids.filter((id) => dupIds.has(id))
  const pickDups = () => { setPick(true); setSel(new Set(dupVisible)) }
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const delPicked = async () => {
    const list = docs.concat(found || []).filter((d, i, a) => sel.has(d.id) && a.findIndex((x) => x.id === d.id) === i)
    if (!list.length) return
    const total = list.reduce((s, d) => s + Number(d.gross || 0), 0)
    if (!confirm(`${t('confirmDelete')}\n${t('delN', { n: String(list.length) })} · ${eur(total)}`)) return
    let ok = 0; const gone = new Set<string>(); let lastErr: unknown = null
    for (const d of list) {
      setDelBusy(`${ok + 1}/${list.length}`)
      try { await deleteDoc(d); ok++; gone.add(d.id) } catch (e) { lastErr = e }
    }
    setDelBusy('')
    setDocs((ds) => ds.filter((x) => !gone.has(x.id)))
    setFound((fs) => fs && fs.filter((x) => !gone.has(x.id)))
    setSel(new Set()); setPick(false)
    toast(lastErr ? `${t('deleted')}: ${ok}/${list.length} · ${errMsg(lastErr)}` : `${t('deleted')}: ${ok}`)
  }
  // Đổi cách thanh toán cho mọi chứng từ đã chọn (người dùng yêu cầu 05.12.2026): thay toàn bộ phần thanh toán bằng 1 dòng
  const PAY_L: Record<PayMethod, [string, string]> = { cash: ['Tiền mặt', 'Bar'], card: ['Thẻ', 'Karte'], transfer: ['Chuyển khoản', 'Überweisung'] }
  const payPicked = async (method: PayMethod) => {
    const list = docs.concat(found || []).filter((d, i, a) => sel.has(d.id) && a.findIndex((x) => x.id === d.id) === i)
      .filter((d) => { const p = d.nh_document_payments || []; return !(p.length === 1 && p[0].method === method) })
    const L2 = (x: [string, string]) => (lang === 'de' ? x[1] : x[0])
    if (!list.length) { toast(lang === 'de' ? 'Bereits so erfasst' : 'Các hoá đơn đã chọn đã là cách thanh toán này'); return }
    const mixed = list.filter((d) => (d.nh_document_payments || []).length > 1).length
    if (!confirm(lang === 'de'
      ? `${list.length} Belege auf „${L2(PAY_L[method])}" umstellen?${mixed ? `\n${mixed} davon sind gemischt bezahlt und werden komplett umgestellt.` : ''}`
      : `Đổi ${list.length} hoá đơn sang "${L2(PAY_L[method])}"?${mixed ? `\n${mixed} hoá đơn đang trả kết hợp sẽ đổi toàn bộ.` : ''}`)) return
    let ok = 0; let lastErr: unknown = null
    for (const d of list) {
      setDelBusy(`${ok + 1}/${list.length}`)
      try {
        const { error: e1 } = await supabase.from('nh_document_payments').delete().eq('document_id', d.id)
        if (e1) throw e1
        const { error: e2 } = await supabase.from('nh_document_payments').insert({ document_id: d.id, method, amount: Math.abs(Number(d.gross) || 0) })
        if (e2) throw e2
        ok++
      } catch (e) { lastErr = e }
    }
    setDelBusy(''); setSel(new Set()); setPick(false); setTick((x) => x + 1)
    toast(`✓ ${ok}/${list.length}${lastErr ? ` · ${errMsg(lastErr)}` : ''}`)
  }

  if (!r || !m) return null
  const sum = items.reduce((s, i) => s + i.amount, 0)
  const zSum = zbons.reduce((s, z) => s + Number(z.total), 0)
  const safe = r.name.replace(/\W+/g, '_')

  const fail = (e: unknown) => toast(errMsg(e))
  // Tải PDF: nội dung đã đọc (danh sách + từng chứng từ), không kèm ảnh
  async function pdfFolder(f: Folder) {
    setBusy('PDF…')
    try { download(await folderPdf(f, docs, f === 'Rechnungsausgang' ? zbons : [], r!, period, categories, setBusy, false), `${safe}_${period}_${f}.pdf`) } catch (e) { fail(e) }
    setBusy('')
  }
  // Tải file gốc: ZIP, mỗi hoá đơn / Z-Bon một PDF
  async function scans(f: Folder) {
    setBusy('PDF…')
    try {
      const items = [...folderFiles(f, docs, zbons, extra), ...(f === 'Rechnungsausgang' ? zrep.map((x) => ({ date: x.date_to || period, name: 'Z-Gesamtbericht', files: x.files || [] })) : [])]
      const b = await scansZip(items, setBusy); if (b) download(b, `${safe}_${period}_${f}_Original.zip`); else toast(t('noData'))
    } catch (e) { fail(e) }
    setBusy('')
  }
  // "Đã tải lên": Lưu PDF (danh sách + nội dung đã đọc) và Lưu file gốc, theo thứ tự đang hiển thị
  const upOrdered = () => (upGroups || []).flatMap((g) => g.list)
  async function upPdf() {
    setBusy('PDF…')
    try { download(await uploadedPdf(upOrdered(), r!, period, categories, setBusy), `${safe}_${period}_Hochgeladen.pdf`) } catch (e) { fail(e) }
    setBusy('')
  }
  async function upScans() {
    setBusy('PDF…')
    try { const b = await scansZip(upOrdered().map((d) => ({ date: d.doc_date, name: d.supplier || 'Beleg', files: d.files || [] })), setBusy); if (b) download(b, `${safe}_${period}_Hochgeladen_Original.zip`); else toast(t('noData')) } catch (e) { fail(e) }
    setBusy('')
  }
  // Tải dữ liệu lên: 1 file PDF chứa nhiều hoá đơn
  async function upload(f: Folder, file: File | undefined) {
    if (!file || (f !== 'Bargeld' && f !== 'Rechnungseingang')) return
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) { toast('PDF'); return }
    setBulk(null); setBusy('…'); jobStart()
    try {
      const res = await bulkUpload({ rid: rid!, file, folder: f, period, categories, onProgress: (s) => { setBusy(s); jobText(`${file.name} ${s}`) } })
      const ok = res.added.filter((x) => x.ok).length
      for (const x of res.added) jobItem(true, `${file.name} ${x.pages}: ${x.supplier || '—'} · ${eur(x.gross)}${x.ok ? '' : ` (${t('toReview')})`}`)
      for (const x of res.skipped) jobItem(false, `${file.name} ${x.pages}: ${x.supplier || '—'}${x.gross ? ` · ${eur(x.gross)}` : ''} – ${x.why === 'dup' ? t('dupShort') : x.why === 'bank' ? 'Kontoauszug' : x.why === 'AI' ? t('bulkUnread') : x.why}`)
      jobNote(`${file.name}: ${t('bulkAdded', { n: String(res.added.length) })} (${t('autoOk')}: ${ok}${res.added.length - ok ? ` · ${t('toReview')}: ${res.added.length - ok}` : ''})${res.skipped.length ? ` · ${t('bulkSkipped', { n: String(res.skipped.length) })}` : ''}`)
      setBulk(res); setTick((x) => x + 1); reload()
    } catch (e) { fail(e); jobNote(`⚠ ${file.name}: ${errMsg(e)}`) }
    jobEnd(); setBusy('')
  }
  async function uploadZ(list: FileList | null) {
    const files = [...(list || [])]
    if (!files.length) return
    setZb(null); setBusy('…'); jobStart()
    try {
      const res = await bulkZbon({ rid: rid!, files, onProgress: (s) => { setBusy(s); jobText(`Z-Bon ${s}`) } })
      for (const x of res.added) jobItem(true, `Z-Bon ${dmy(x.date)} · ${eur(x.total)} (${x.src})`)
      for (const x of res.skipped) jobItem(false, `Z-Bon ${x.src}${x.date ? ` ${dmy(x.date)}` : ''} – ${x.why === 'dup' ? t('zDup') : x.why === 'AI' ? t('bulkUnread') : x.why}`)
      jobNote(`Z-Bon: ${t('zAdded', { n: String(res.added.length) })}${res.skipped.length ? ` · ${t('bulkSkipped', { n: String(res.skipped.length) })}` : ''}`)
      setZb(res); setTick((x) => x + 1)
    } catch (e) { fail(e); jobNote(`⚠ Z-Bon: ${errMsg(e)}`) }
    jobEnd(); setBusy('')
  }

  // Lưu PDF / tải dữ liệu lên: trong thư mục thì nằm đầu trang (người dùng yêu cầu 01.12.2026)
  const actions = (
          <div className="card">
            {folder && <div className="grid2">
              {folder ? <>
                <button disabled={!!busy} onClick={() => pdfFolder(folder)}>📄 {t('exportPdf')}</button>
                <button disabled={!!busy} onClick={() => scans(folder)}>🗂 {t('originals')}</button>
              </> : null}
            </div>}
            {folder && (folder !== 'Bargeld' || !locked) && folder !== 'Rechnungsausgang' && (
              <label className={`btn primary block drop${busy ? ' disabled' : ''}`} style={{ marginTop: 8, textAlign: 'center' }} {...dropProps(async (fl) => { for (const f of Array.from(fl)) await upload(folder, f) }, !!busy)}>
                ⬆ {t('uploadData')}<span className="drop-hint">{t('dropHint')}</span>
                <input type="file" accept="application/pdf,.pdf" hidden disabled={!!busy} onChange={(e) => { upload(folder, e.target.files?.[0]); e.target.value = '' }} />
              </label>
            )}
            {folder === 'Rechnungsausgang' && !locked && (
              <label className={`btn primary block drop${busy ? ' disabled' : ''}`} style={{ marginTop: 8, textAlign: 'center' }} {...dropProps((fl) => uploadZ(fl), !!busy)}>
                ⬆ {t('uploadZ')}<span className="drop-hint">{t('dropHint')}</span>
                <input type="file" accept="application/pdf,.pdf,image/*" multiple hidden disabled={!!busy} onChange={(e) => { uploadZ(e.target.files); e.target.value = '' }} />
              </label>
            )}
            {folder === 'Rechnungsausgang' && !locked && !busy && !zb && <div className="small muted" style={{ marginTop: 6 }}>{t('uploadZHint')}</div>}
            {folder === 'Rechnungsausgang' && zb && (
              <div style={{ marginTop: 10 }}>
                <div className="alert ok">✓ {t('zAdded', { n: String(zb.added.length) })}{zb.skipped.length > 0 && ` · ${t('bulkSkipped', { n: String(zb.skipped.length) })}`}</div>
                <div className="small">
                  {zb.added.map((x, i) => <div key={'a' + i}>{x.warn ? '⚠️' : '✓'} {dmy(x.date)} · {eur(x.total)} <span className="muted">({x.src})</span>{x.warn && <> · <span className="tag warn">{t('zCheck')}</span></>}</div>)}
                  {zb.reports.map((x, i) => <div key={'r' + i}>📁 {lang === 'de' ? 'Z-Gesamtbericht' : 'Z tổng'} {x.from ? `${dmy(x.from)}–` : ''}{dmy(x.to)} · {eur(x.total)} <span className="muted">({x.src} · {lang === 'de' ? 'nur abgelegt, nicht im Kassenbuch' : 'chỉ lưu, không vào Kassenbuch'})</span></div>)}
                  {zb.skipped.map((x, i) => <div key={'s' + i} className="muted">✕ {x.src}{x.date && ` · ${dmy(x.date)}`} ({x.why === 'dup' ? t('zDup') : x.why === 'AI' ? t('bulkUnread') : x.why})</div>)}
                </div>
                {zb.added.length > 0 && <Link className="btn block" style={{ marginTop: 8, textAlign: 'center' }} to={`/r/${rid}/kb`}>Kassenbuch →</Link>}
              </div>
            )}
            {folder && (folder !== 'Bargeld' || !locked) && folder !== 'Rechnungsausgang' && !busy && !bulk && <div className="small muted" style={{ marginTop: 6 }}>{t('uploadHint', { p: String(MAX_PAGES), mb: String(MAX_MB) })}</div>}
            {bulk && (
              <div style={{ marginTop: 10 }}>
                <div className="alert ok">✓ {t('bulkAdded', { n: String(bulk.added.length) })} ({t('autoOk')}: {bulk.added.filter((x) => x.ok).length}){bulk.skipped.length > 0 && ` · ${t('bulkSkipped', { n: String(bulk.skipped.length) })}`}</div>
                <div className="small">
                  {bulk.added.map((x, i) => <div key={'a' + i}>{x.ok ? '✓' : '🔎'} {x.pages}: {x.supplier || '—'} · {dmy(x.date)} · {eur(x.gross)}{!x.ok && <> · <span className="tag warn">{x.held ? `🔒 ${t('locked')}` : t('toReview')}</span></>}</div>)}
                  {bulk.skipped.map((x, i) => <div key={'s' + i} className="muted">✕ {x.pages}: {x.supplier || '—'}{x.gross ? ` · ${eur(x.gross)}` : ''} ({x.why === 'dup' ? t('dupShort') : x.why === 'bank' ? (lang === 'de' ? 'Kontoauszug, nicht gelesen' : 'Kontoauszug, bỏ qua') : x.why === 'AI' ? t('bulkUnread') : x.why})</div>)}
                </div>
                {bulk.added.some((x) => !x.ok) && <Link className="btn block" style={{ marginTop: 8, textAlign: 'center' }} to={`/r/${rid}?v=review`}>{t('toReview')} →</Link>}
              </div>
            )}
            {busy && <div className="small muted" style={{ marginTop: 8 }}>{busy}</div>}
          </div>
  )

  return (
    <>
      <Top title={up ? t('uploadedIn') : folder ? LABEL[folder] : t('archive')} sub={r.name} back={folder || up ? `/r/${rid}/archive?m=${period}` : `/r/${rid}`} />
      <div className="page">
        {m && !folder && !up && (
          <details className="card" style={{ marginBottom: 12 }} open={qActive || undefined}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>🔎 {lang === 'de' ? 'Beleg schnell suchen' : 'Tìm hoá đơn nhanh'}</summary>
            <div style={{ marginTop: 10 }}>
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={lang === 'de' ? 'Rechnungsnr., Lieferant oder Artikel' : 'Số hoá đơn, nhà cung cấp hoặc tên hàng'} />
              <div className="grid3" style={{ marginTop: 8, alignItems: 'end' }}>
                <label className="f"><span>{lang === 'de' ? 'Betrag (€)' : 'Số tiền (€)'}</span><input inputMode="decimal" value={qAmt} onChange={(e) => setQAmt(e.target.value)} placeholder="0,00" /></label>
                <label className="f"><span>{lang === 'de' ? 'Von' : 'Từ ngày'}</span><DateField value={qFrom} onChange={setQFrom} allowEmpty /></label>
                <label className="f"><span>{lang === 'de' ? 'Bis' : 'Đến ngày'}</span><DateField value={qTo} onChange={setQTo} allowEmpty /></label>
              </div>
              {qActive && <div className="row between small" style={{ marginTop: 8 }}>
                <span className="muted">{searching ? '…' : `${found?.length ?? 0}${(found?.length ?? 0) >= 300 ? '+' : ''} ${lang === 'de' ? 'Treffer (alle Monate)' : 'kết quả (mọi tháng)'}`}</span>
                <button className="ghost small" onClick={clearSearch}>✕ {lang === 'de' ? 'Suche löschen' : 'Xoá tìm'}</button>
              </div>}
            </div>
          </details>
        )}
        {!found && (
          <>
            <MonthBar value={period} onChange={setPeriod} />
            {locked && <div className="alert warn">🔒 {t('locked')} {monthLabel(period)} · {t('lockedHint')}</div>}
            {up && (
              <>
                <div className="small muted" style={{ marginBottom: 8 }}>{t('uploadedHint')}</div>
                {ups && ups.length > 0 && <div className="grid2" style={{ marginBottom: 8 }}>
                  <button disabled={!!busy} onClick={upPdf}>📄 {t('exportPdf')}</button>
                  <button disabled={!!busy} onClick={upScans}>🗂 {t('originals')}</button>
                </div>}
                {busy && <div className="small muted" style={{ marginBottom: 8 }}>{busy}</div>}
                <div className="row" style={{ gap: 6, marginBottom: 8, alignItems: 'center' }}>
                  <span className="small muted">{lang === 'de' ? 'Sortieren:' : 'Sắp xếp:'}</span>
                  <div className="seg" style={{ flex: 'none' }}>
                    <button className={upSort === 'sup' ? 'sel' : ''} onClick={() => setUpSort('sup')}>{lang === 'de' ? 'Lieferant' : 'Nhà cung cấp'}</button>
                    <button className={upSort === 'time' ? 'sel' : ''} onClick={() => setUpSort('time')}>{lang === 'de' ? 'Hochgeladen' : 'Giờ tải lên'}</button>
                  </div>
                </div>
                {ups === null ? <div className="list"><div className="it muted">…</div></div> : !ups.length ? <div className="list"><div className="it muted">{t('noData')}</div></div> : upGroups!.map((grp) => (
                <div key={grp.key} style={{ marginBottom: grp.name ? 12 : 0 }}>
                  {grp.name && <div className="row between small" style={{ padding: '2px 4px 4px' }}><b>{grp.list.every((d) => upChk.has(d.id)) && <span style={{ color: 'var(--ok)' }}>✓ </span>}{grp.name}{grp.list.length > 1 && <span className="muted"> · {grp.list.length}</span>}</b><b>{eur(grp.list.reduce((s, d) => s + Number(d.gross), 0))}</b></div>}
                <div className="list">
                  {grp.list.map((d) => {
                    const other = d.period !== period
                    const parts = folderParts(d)
                    return (
                      <Link className="it" key={d.id} to={`/r/${rid}/doc/${d.id}`}>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="t">{grp.name ? (d.invoice_no ? `Nr. ${d.invoice_no}` : dmy(d.doc_date)) : d.supplier || '—'}</div>
                          <div className="small muted">{dmy(d.doc_date)}{other && <> · <span className="tag warn">{lang === 'de' ? 'Beleg' : 'HĐ'} {monthLabel(d.period)}</span></>} · {parts.map((p) => LABEL[p.folder]).filter((x, i, a) => a.indexOf(x) === i).join(' + ')}{d.status === 'uploaded' && <> · <span className="tag warn">{t('uploaded')}</span></>}</div>
                          <div className="small muted">⬆ {new Date(d.created_at).toLocaleString(lang === 'de' ? 'de-DE' : 'vi-VN', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div>
                        </div>
                        <div className="right"><div className="num">{eur(Number(d.gross))}</div>{parts[0]?.method && <PayTag m={parts[0].method.split('+')[0]} />}</div>
                        <button className={`chk${upChk.has(d.id) ? ' on' : ''}`} aria-pressed={upChk.has(d.id)} title={lang === 'de' ? 'Geprüft' : 'Đã kiểm tra'}
                          onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggleChk(d.id) }}>{upChk.has(d.id) ? '✓' : ''}</button>
                      </Link>
                    )
                  })}
                </div>
                </div>
                ))}
                {ups && ups.length > 0 && <div className="row between small muted" style={{ marginTop: 8 }}><span>{ups.length} Belege · ✓ {ups.filter((d) => upChk.has(d.id)).length}/{ups.length}</span><b>{eur(ups.reduce((s, d) => s + Number(d.gross), 0))}</b></div>}
              </>
            )}
            {!folder && !up && (
              <div className="tiles">
                {FOLDERS.map((f) => (
                  <button key={f} className="tile" onClick={() => setFolder(f)}>
                    <TileIcon name={f === 'Bargeld' ? 'cash' : f === 'Rechnungseingang' ? 'inbox' : 'outbox'} />
                    <span>{LABEL[f]}</span>
                    <span className="small muted">{folderFiles(f, docs, f === 'Rechnungsausgang' ? zbons : [], extra).length} Belege</span>
                  </button>
                ))}
                <button className="tile" onClick={() => nav(`/r/${rid}/archive?f=up&m=${period}`)}>
                  <TileIcon name="inbox" /><span>{t('uploadedIn')}</span>
                  <span className="small muted">{ups ? `${ups.length} Belege` : '…'}</span>
                </button>
                <Link className="tile" to={`/r/${rid}/statements`}>
                  <TileIcon name="bank" /><span>Kontoauszug</span>
                </Link>
                <Link className="tile" to={`/r/${rid}/contracts`}>
                  <TileIcon name="contract" /><span>{t('contracts')}</span><span className="small muted">Lastschrift</span>
                </Link>
                {m && <Link className="tile" to={`/r/${rid}/tg?m=${period}`}>
                  <TileIcon name="people" /><span>Trinkgeld</span><span className="small muted">Abrechnung & Auszahlung</span>
                </Link>}
              </div>
            )}
          </>
        )}
        {m && !found && folder && <div style={{ marginBottom: 12 }}>{actions}</div>}
        {(folder || found) && <>
        <details style={{ marginBottom: 10 }}>
          <summary className="small muted">Filter</summary>
          <div className="grid2" style={{ marginTop: 8 }}>
            <select value={fPay} onChange={(e) => setFPay(e.target.value)}><option value="">{t('payment')}: {t('all')}</option><option value="cash">{t('cash')}</option><option value="card">{t('card')}</option><option value="transfer">{t('transfer')}</option></select>
            <select value={fRate} onChange={(e) => setFRate(e.target.value)}><option value="">{t('taxRate')}: {t('all')}</option><option value="7">7%</option><option value="19">19%</option><option value="0">0%</option></select>
            <select value={fCat} onChange={(e) => setFCat(e.target.value)}><option value="">{t('category')}: {t('all')}</option>{subs.map((c) => <option key={c.id} value={c.id}>{catName(categories.find((p) => p.id === c.parent_id), lang)} · {catName(c, lang)}</option>)}</select>
            <select value={fSup} onChange={(e) => setFSup(e.target.value)}><option value="">{t('supplier')}: {t('all')}</option>{suppliers.map((s) => <option key={s}>{s}</option>)}</select>
          </div>
        </details>

        {m && (() => {
          const miss = [...new Set(items.map((x) => x.d))].filter((d) => (d.nh_document_lines || []).length > 0 && (d.nh_document_lines || []).every((l) => !l.unit))
          if (!miss.length) return null
          return <button className="block" style={{ marginBottom: 10 }} disabled={!!unitBusy} onClick={async () => {
            let done = 0, filled = 0
            try {
              for (const d of miss) { setUnitBusy(`${++done}/${miss.length}`); filled += await fillUnits(d) }
              toast(lang === 'de' ? `${filled} Positionen ergänzt` : `Đã bổ sung đơn vị cho ${filled} dòng`)
              setDocs((ds) => [...ds])
            } catch (e) { toast(errMsg(e)) } finally { setUnitBusy('') }
          }}>{unitBusy ? `… ${t('reading')} ${unitBusy}` : `📏 ${lang === 'de' ? `Einheiten ergänzen (${miss.length} Rechnungen)` : `Bổ sung đơn vị cho ${miss.length} hoá đơn`}`}</button>
        })()}
        {canDel && items.length > 0 && (pick ? (
          <div className="card" style={{ marginBottom: 10, padding: 10, position: 'sticky', top: 0, zIndex: 2 }}>
            <div className="row between" style={{ gap: 8, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input type="checkbox" checked={picked.length === ids.length} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && picked.length < ids.length }}
                  onChange={() => setSel(picked.length === ids.length ? new Set() : new Set(ids))} />
                <span>{t('selectAll')}{picked.length > 0 && ` (${picked.length})`}</span>
              </label>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {dupVisible.length > 0 && <button className="ghost small" disabled={!!delBusy} onClick={pickDups}>⧉ {t('pickDups', { n: String(dupVisible.length) })}</button>}
                <select className="small" style={{ width: 'auto' }} disabled={!picked.length || !!delBusy} value="" onChange={(e) => { const v = e.target.value as PayMethod; e.target.value = ''; if (v) payPicked(v) }}>
                  <option value="">💳 {lang === 'de' ? 'Zahlungsart ändern' : 'Đổi thanh toán'}{picked.length ? ` (${picked.length})` : ''}</option>
                  {(['cash', 'card', 'transfer'] as PayMethod[]).map((x) => <option key={x} value={x}>{lang === 'de' ? PAY_L[x][1] : PAY_L[x][0]}</option>)}
                </select>
                <button className="danger small" disabled={!picked.length || !!delBusy} onClick={delPicked}>🗑 {delBusy ? `… ${delBusy}` : t('delN', { n: String(picked.length) })}</button>
                <button className="ghost small" disabled={!!delBusy} onClick={() => { setPick(false); setSel(new Set()) }}>{t('cancel')}</button>
              </div>
            </div>
          </div>
        ) : (
          <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 6, gap: 6 }}>
            {dupVisible.length > 0 && <button className="ghost small" onClick={pickDups}>⧉ {t('pickDups', { n: String(dupVisible.length) })}</button>}
            <button className="ghost small" onClick={() => setPick(true)}>☑ {t('pickMany')}</button>
          </div>
        ))}
        <div className="list">
          {items.map(({ d, amount, method, folder: fo }, i) => (
            <Link className="it" key={d.id + i} to={`/r/${rid}/doc/${d.id}`} onClick={pick ? (e) => { e.preventDefault(); toggle(d.id) } : undefined}>
              {pick && <input type="checkbox" checked={sel.has(d.id)} readOnly style={{ flex: 'none', alignSelf: 'center', marginRight: 8, pointerEvents: 'none' }} aria-label={d.supplier || ''} />}
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="t">{d.supplier || '—'}{folderParts(d).length > 1 && <span className="tag" style={{ marginLeft: 6 }}>⇄</span>}</div>
                <div className="small muted">{dmy(d.doc_date)}{found && ` · ${LABEL[fo]}`}{d.status === 'uploaded' && <> · <span className="tag warn">{t('uploaded')}</span></>}{liveFlags(d).length > 0 && <> · <span className="tag err">!</span></>}{dupIds.has(d.id) && <> · <span className="tag err">⧉ {t('dupShort')}</span></>}{d.kind === 'purchase' && (d.nh_document_lines || []).some((l) => !l.category_id) && <> · <span className="tag err">⚠ {t('uncategorized')}</span></>}{d.is_credit && <> · <span className="tag ok">Gutschrift</span></>}</div>
              </div>
              <div className="right"><div className="num">{eur(amount)}</div>{method && <PayTag m={method.split('+')[0]} />}</div>
              {canDel && !pick && <button className="ghost small" title={t('delete')} style={{ marginLeft: 4 }} onClick={async (e) => {
                e.preventDefault(); e.stopPropagation()
                if (!confirm(`${t('confirmDelete')}\n${d.supplier || '—'} · ${dmy(d.doc_date)} · ${eur(d.gross)}`)) return
                try { await deleteDoc(d); setDocs((ds) => ds.filter((x) => x.id !== d.id)); toast(t('deleted')) } catch (err) { toast(errMsg(err)) }
              }}>🗑</button>}
            </Link>
          ))}
          {!found && folder === 'Rechnungsausgang' && zbons.map((z) => (
            <Link className="it" key={z.id} to={`/r/${rid}/z/${z.id}`}>
              <div className="grow"><div className="t">Z-Bon {zChecks(z).bad && <span className="tag err">⚠ {lang === 'de' ? 'Abweichung' : 'Lệch số'}</span>}</div><div className="small muted">{dmy(z.z_date)}</div></div>
              <div className="num">{eur(z.total)}</div>
            </Link>
          ))}
          {!found && folder === 'Rechnungsausgang' && zrep.map((x) => (
            <div className="it click" key={x.id} onClick={async () => {
              setBusy('…')
              try { const b = await filesPdf(x.files); if (b) setView({ blob: b, name: `Z-Gesamtbericht_${x.date_to || period}.pdf` }); else toast(t('noData')) } catch (e) { toast(errMsg(e)) }
              setBusy('')
            }}>
              <div className="grow"><div className="t">📁 {lang === 'de' ? 'Z-Gesamtbericht' : 'Z tổng'}</div><div className="small muted">{x.date_from ? `${dmy(x.date_from)} – ` : ''}{x.date_to ? dmy(x.date_to) : ''} · {lang === 'de' ? 'nicht im Kassenbuch' : 'không vào Kassenbuch'}</div></div>
              <div className="num muted">{eur(x.total)}</div>
              {<button className="ghost small" title={t('delete')} onClick={async (e) => {
                e.stopPropagation()
                if (!confirm(lang === 'de' ? 'Z-Gesamtbericht löschen?' : 'Xoá Z tổng này?')) return
                const { error } = await supabase.from('nh_zbon_reports').delete().eq('id', x.id)
                if (error) { toast(errMsg(error)); return }
                setZrep((l) => l.filter((y) => y.id !== x.id)); toast(t('deleted'))
              }}>🗑</button>}
            </div>
          ))}
          {!items.length && !(folder === 'Rechnungsausgang' && (zbons.length || zrep.length)) && <div className="it muted">{t('noData')}</div>}
        </div>
        {!found && <div className="row between small muted" style={{ marginBottom: 12 }}><span>{items.length + (folder === 'Rechnungsausgang' ? zbons.length : 0)} Belege</span><b>{eur(sum + (folder === 'Rechnungsausgang' ? zSum : 0))}</b></div>}

        </>}

        {m && !found && !folder && actions}
      </div>
      {view && <PdfSheet pdf={view.blob} title={view.name} onClose={() => setView(null)} actions={[{ label: t('exportPdf'), primary: true, onClick: () => download(view.blob, view.name) }]} />}
    </>
  )
}
