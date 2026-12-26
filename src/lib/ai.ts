// Đọc hoá đơn / Z-Bon bằng AI qua edge function nh-read. Lỗi hoặc chưa có khoá -> trả null để dùng bộ đọc miễn phí.
import { supabase, BUCKET } from './supabase'
import { r2 } from './format'
import { flipNegative, repairTaxes, taxesBad, taxesFromLines } from './lines'
import { shrinkImage, unlockPdf, type ParsedInvoice, type ParsedZ } from './ocr'

async function toB64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer())
  let s = ''
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000))
  return btoa(s)
}

type F = { blob: Blob; type: string }
const MAX_FILES = 8 // giới hạn của nh-read
const MB = 1024 * 1024

/** Gộp nhiều ảnh/PDF thành một PDF (khi quá MAX_FILES file) */
async function mergeToPdf(files: F[]): Promise<F> {
  const { PDFDocument } = await import('pdf-lib')
  const out = await PDFDocument.create()
  for (const f of files) {
    const bytes = new Uint8Array(await f.blob.arrayBuffer())
    if (f.type === 'application/pdf') {
      const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
      for (const p of await out.copyPages(src, src.getPageIndices())) out.addPage(p)
    } else {
      const img = f.type === 'image/png' ? await out.embedPng(bytes) : await out.embedJpg(bytes)
      out.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height })
    }
  }
  return { blob: new Blob([await out.save() as BlobPart], { type: 'application/pdf' }), type: 'application/pdf' }
}

/** Ảnh chụp điện thoại rất nặng: thu nhỏ bản gửi AI để yêu cầu không quá lớn (ảnh lưu trữ không đổi) */
export async function prepareForAi(files: F[]): Promise<F[]> {
  let use = files.filter((f) => f.type.startsWith('image/') || f.type === 'application/pdf')
  // PDF mã hoá: AI thấy trang trắng -> vẽ lại thành PDF ảnh
  use = await Promise.all(use.map(async (f) => (f.type === 'application/pdf' ? { ...f, blob: await unlockPdf(f.blob) } : f)))
  const total = () => use.reduce((s, f) => s + f.blob.size, 0)
  const shrink = async (max: number, q: number, over: number) => {
    use = await Promise.all(use.map(async (f) => {
      if (!f.type.startsWith('image/') || f.blob.size <= over) return f
      try { return { blob: await shrinkImage(f.blob, max, q), type: 'image/jpeg' } } catch { return f }
    }))
  }
  await shrink(2000, 0.8, 1.2 * MB)
  if (total() > 8 * MB) await shrink(1500, 0.65, 300 * 1024)
  if (use.length > MAX_FILES) use = [await mergeToPdf(use)]
  return use
}

async function call<T>(kind: 'invoice' | 'zbon' | 'segment' | 'kasse', rid: string, files: F[], pages?: number): Promise<T | null> {
  let use: F[]
  try { use = await prepareForAi(files) } catch (e) { console.warn('nh-read prepare', e); return null }
  if (!use.length) return null
  const body = { kind, restaurant_id: rid, pages, files: await Promise.all(use.map(async (f) => ({ type: f.type, data: await toB64(f.blob) }))) }
  // Mạng di động hay rớt khi gửi file lớn: thử lại 1 lần
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await supabase.functions.invoke('nh-read', { body })
      if (!error && data?.result) { lastAiError = ''; return data.result as T }
      console.warn('nh-read', error || data)
      const res = error && 'context' in error ? (error.context as Response) : null
      let detail = ''
      try { const j = res ? await res.clone().json() : data; detail = [j?.error, j?.status, j?.message].filter(Boolean).join(' · ') } catch { /* không đọc được nội dung lỗi */ }
      lastAiError = `${kind}: ${detail || (error as Error)?.message || 'không rõ'}`.slice(0, 300)
      if (res?.status && res.status < 500) return null
    } catch (e) { console.warn('nh-read', e); lastAiError = `${kind}: ${String((e as Error)?.message || e)}`.slice(0, 300) }
  }
  return null
}

/** Lỗi AI gần nhất (để báo cho người dùng và lưu vào chứng từ). Rỗng khi lần gọi cuối thành công. */
export let lastAiError = ''

export async function aiReadInvoice(rid: string, files: { blob: Blob; type: string }[]): Promise<ParsedInvoice | null> {
  const r = await call<ParsedInvoice>('invoice', rid, files)
  if (!r) return null
  // Dự phòng khi máy chủ chưa trả doc_type: Kontoauszug của ngân hàng (không số HĐ, không bảng thuế)
  if (!r.doc_type && /(volksbank|sparkasse|commerzbank|deutsche bank|postbank|hypovereinsbank|\bdkb\b|\bn26\b|\bing\b|kontoauszug|ums[aä]tze)/i.test(r.supplier || '') && !r.invoice_no && !(r.taxes || []).some((t) => t.tax)) r.doc_type = 'bank_statement'
  r.gross = r2(r.gross || 0)
  r.taxes = (r.taxes || []).filter((t) => t.gross || t.net).map((t) => ({ rate: t.rate, net: r2(t.net), tax: r2(t.tax), gross: r2(t.gross) }))
  r.lines = r.lines || [] // giữ giá dòng như in trên hoá đơn (Netto hoặc Brutto)
  const fl = flipNegative(r.gross, r.taxes, r.lines) // tổng âm = Gutschrift
  if (fl) Object.assign(r, fl, { is_credit: true })
  if (r.is_credit) { r.gross = Math.abs(r.gross); r.taxes = r.taxes.map((t) => ({ ...t, net: Math.abs(t.net), tax: Math.abs(t.tax), gross: Math.abs(t.gross) })) }
  r.taxes = repairTaxes(r.taxes, r.is_credit ? r.lines.map((l) => ({ ...l, total: Math.abs(Number(l.total)) })) : r.lines, r.gross)
  // Vẫn lệch (vd. Thanh Asia in mã A/B cạnh từng dòng, AI đọc sai khối MwSt): tính thuế từ dòng hàng nếu dòng hàng khớp tổng
  if (taxesBad(r.taxes, r.gross) || (!r.taxes.length && r.lines.length)) {
    const fromLines = taxesFromLines(r.is_credit ? r.lines.map((l) => ({ ...l, total: Math.abs(Number(l.total)) })) : r.lines, r.gross)
    if (fromLines?.length) r.taxes = fromLines
  }
  return r
}

/** Z tổng (nhiều ngày / cả tháng): không phải Z-Bon ngày, chỉ lưu vào thư mục Z-Bon, không vào Kassenbuch */
export type ZPeriod = { from: string | null; to: string | null }
type RawZ = ParsedZ & { report_type?: string; period_from?: string | null; period_to?: string | null }
const isDay = (s: string | null | undefined) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s)

export async function aiReadZbonFull(rid: string, files: { blob: Blob; type: string }[]): Promise<{ z: ParsedZ; period: ZPeriod | null } | null> {
  const r = await call<RawZ>('zbon', rid, files)
  if (!r) return null
  const { report_type, period_from, period_to, ...z } = r
  const from = isDay(period_from) ? period_from! : null, to = isDay(period_to) ? period_to! : null
  const multi = report_type === 'period' || (!!from && !!to && from !== to)
  return { z: { ...z, details: {} }, period: multi ? { from, to } : null }
}

export async function aiReadZbon(rid: string, files: { blob: Blob; type: string }[]): Promise<ParsedZ | null> {
  return (await aiReadZbonFull(rid, files))?.z ?? null
}

/** Lưu Z tổng vào thư mục Z-Bon (bảng nh_zbon_reports), không vào Kassenbuch */
export async function saveZReport(rid: string, z: ParsedZ, period: ZPeriod, files: string[], src: string) {
  const end = period.to || z.z_date
  if (!end) throw new Error('Datum')
  const { data, error } = await supabase.from('nh_zbon_reports').insert({
    restaurant_id: rid, period: end.slice(0, 7), date_from: period.from, date_to: end, z_no: z.z_no,
    gross7: z.gross7 || 0, gross19: z.gross19 || 0, gross0: z.gross0 || 0, total: z.total || 0,
    cash_pos: z.cash_pos || 0, card_pos: z.card_pos || 0, tip: z.tip || 0, data: { ...z, src }, files,
  }).select('id, period').single()
  if (error) throw error
  return data as { id: string; period: string }
}

export type Segment = { start_page: number; end_page: number; supplier: string | null; invoice_no: string | null; skip?: boolean }
/** Chia một PDF nhiều hoá đơn thành từng hoá đơn (theo trang). null khi lỗi. */
export async function aiSegment(rid: string, pdf: Blob, pages: number): Promise<Segment[] | null> {
  const r = await call<{ invoices: Segment[] }>('segment', rid, [{ blob: pdf, type: 'application/pdf' }], pages)
  return r?.invoices || null
}

/** Bổ sung đơn vị (và số lượng / giá đơn vị nếu còn trống) cho dòng hàng của hoá đơn cũ.
 *  Chỉ điền ô trống, không đổi thành tiền, nhóm hàng hay tên. Trả về số dòng đã bổ sung. */
export async function fillUnits(d: { restaurant_id: string; files: string[]; nh_document_lines?: { id?: string; name: string; qty: number | null; unit: string | null; unit_price: number | null }[] }): Promise<number> {
  const lines = d.nh_document_lines || []
  if (!lines.length || !d.files.length) return 0
  const files = await Promise.all(d.files.map(async (p) => {
    const { data, error } = await supabase.storage.from(BUCKET).download(p)
    if (error || !data) throw error || new Error('download')
    return { blob: data, type: data.type || (/\.pdf$/i.test(p) ? 'application/pdf' : 'image/jpeg') }
  }))
  const pi = await aiReadInvoice(d.restaurant_id, files)
  const got = pi?.lines || []
  if (!got.length) return 0
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '')
  const byName = new Map(got.map((l) => [norm(l.name), l]))
  let n = 0
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (!l.id || l.unit) continue
    const m = byName.get(norm(l.name)) || (got.length === lines.length ? got[i] : undefined)
    if (!m?.unit) continue
    const patch: Record<string, unknown> = { unit: m.unit }
    if (l.qty == null && m.qty != null) patch.qty = m.qty
    if (l.unit_price == null && m.unit_price != null) patch.unit_price = m.unit_price
    const { error } = await supabase.from('nh_document_lines').update(patch).eq('id', l.id)
    if (error) throw error
    Object.assign(l, patch); n++
  }
  return n
}

export type KasseLine = { qty: number; number: string | null; name: string; unit_price: number | null; total: number | null; rate: number | null }
export type KasseReceipt = { doc_date: string | null; receipt_no: string | null; table: string | null; gross: number | null; tip: number; payment?: 'cash' | 'card' | null; taxes: { rate: number; net: number; tax: number; gross: number }[]; lines: KasseLine[] }
/** Đọc hoá đơn in từ máy Kasse của quán (để viết lại thành Rechnung). null khi lỗi. */
export async function aiReadKasse(rid: string, files: { blob: Blob; type: string }[]): Promise<KasseReceipt | null> {
  return call<KasseReceipt>('kasse', rid, files)
}
