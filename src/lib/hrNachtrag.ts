// Nachtrag zum Arbeitsvertrag (Word): mẫu của quán (người dùng gửi 30.12.2026), có chỗ {{DATE}} {{SINCE}} {{ANREDE}} {{NAME}}
// {{STREET}} {{CITY}} {{HOURS}} {{SALARY}} {{VACATION}}. Mẫu có IBAN/Steuernummer ở chân trang nên KHÔNG để trong repo (công khai):
// lưu trong bucket riêng tư nh-personal/<rid>/_vorlagen/nachtrag.docx, quán tự tải lên một lần.
// Điền ngày bắt đầu thay đổi (cũng là ngày viết), giờ/tuần, lương tháng, ngày Urlaub, tên + địa chỉ, ngày hợp đồng gốc.
import JSZip from 'jszip'
import { supabase } from './supabase'
import { dmy } from './format'
import { docxToPdf } from './hrContract'
import type { Employee } from './hr'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const num = (v: number) => v.toLocaleString('de-DE', { maximumFractionDigits: 2 })
/** Lương như mẫu: số tròn "3000,-", còn lẻ "2150,50" */
const money = (v: number) => (Number.isInteger(v) ? `${v},-` : v.toFixed(2).replace('.', ','))
const DOTS = '............'

export type NachtragOpts = { date: string; since: string | null; anrede: 'Herr' | 'Frau'; vacation: number | null; nr?: number }

const tplPath = (rid: string) => `${rid}/_vorlagen/nachtrag.docx`
export class NoTemplate extends Error {}
/** Tải mẫu lên (thay mẫu cũ nếu có). Mẫu phải có chỗ {{DATE}}…; báo lỗi nếu thiếu. */
export async function uploadNachtragTemplate(rid: string, f: File) {
  const xml = await (await JSZip.loadAsync(await f.arrayBuffer())).file('word/document.xml')?.async('string')
  if (!xml || !xml.includes('{{DATE}}')) throw new Error('Mẫu chưa có chỗ điền {{DATE}}, {{SALARY}}… Hãy dùng file nachtrag-mau.docx đã chuẩn bị.')
  await supabase.storage.from('nh-personal').remove([tplPath(rid)])
  const { error } = await supabase.storage.from('nh-personal').upload(tplPath(rid), f, { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  if (error) throw error
}

export async function nachtrag(rid: string, e: Employee, o: NachtragOpts): Promise<{ docx: Blob; pdf: Blob }> {
  const { data, error } = await supabase.storage.from('nh-personal').download(tplPath(rid))
  if (error || !data) throw new NoTemplate('no template')
  const zip = await JSZip.loadAsync(await data.arrayBuffer())
  let xml = await zip.file('word/document.xml')!.async('string')
  const name = [e.first_name, e.last_name].map((x) => (x || '').trim()).filter(Boolean).join(' ')
  // Địa chỉ "Straße 1, 12345 Berlin": dòng đường, dòng PLZ + thành phố
  const parts = (e.address || '').split(/\s*[,\n]\s*/).filter(Boolean)
  const cityAt = parts.findIndex((x) => /^\d{5}\b/.test(x))
  const street = (cityAt > 0 ? parts.slice(0, cityAt) : parts.slice(0, 1)).join(', ')
  const city = cityAt >= 0 ? parts.slice(cityAt).join(', ') : parts.slice(1).join(', ')
  const vals: Record<string, string> = {
    DATE: dmy(o.date),
    SINCE: o.since ? dmy(o.since) : DOTS,
    ANREDE: o.anrede === 'Frau' ? 'Frau' : 'Herrn',
    NAME: name || DOTS,
    STREET: street || DOTS,
    CITY: city || DOTS,
    HOURS: e.weekly_hours != null ? num(Number(e.weekly_hours)) : DOTS,
    SALARY: e.gross_monthly != null ? money(Number(e.gross_monthly)) : DOTS,
    VACATION: o.vacation != null ? num(o.vacation) : DOTS,
  }
  for (const [k, v] of Object.entries(vals)) xml = xml.split(`{{${k}}}`).join(esc(v))
  // Số thứ tự: {{NR}} nếu mẫu có, không thì thêm "1. " trước tiêu đề "Nachtrag zum Arbeitsvertrag"
  if (o.nr) xml = xml.includes('{{NR}}') ? xml.split('{{NR}}').join(String(o.nr)) : xml.replace('>Nachtrag zum Arbeitsvertrag', `>${o.nr}. Nachtrag zum Arbeitsvertrag`)
  else xml = xml.split('{{NR}}').join('')
  zip.file('word/document.xml', xml)
  const docx = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  return { docx, pdf: docxToPdf(xml, null, null) }
}
