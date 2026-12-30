// Đọc bảng lương DATEV "Abrechnung der Brutto/Netto-Bezüge" từ chữ của PDF (vị trí x/y của pdfjs).
// Không phụ thuộc trình duyệt, để chạy được bài kiểm tra bằng Node.

export interface TextItem { x: number; y: number; s: string }
export interface Lohnart { la: string; name: string; unit: string | null; qty: number | null; factor: number | null; amount: number | null }
export interface Payslip {
  mandant: string | null; pnr: string; period: string; employer: string | null
  name: string; address: string | null
  birth: string | null; taxClass: number | null; svNo: string | null; health: string | null; pgrs: string | null
  entry: string | null; exit: string | null; taxId: string | null
  gross: number | null; net: number | null; payout: number | null; bank: string | null; ibanMasked: string | null
  lohnarten: Lohnart[]
  /** đọc từ mẫu DATEV cũ (~2019) */
  old?: boolean
}

const MONTHS: Record<string, number> = { Januar: 1, Februar: 2, 'März': 3, April: 4, Mai: 5, Juni: 6, Juli: 7, August: 8, September: 9, Oktober: 10, November: 11, Dezember: 12 }

/** "290102" (TTMMJJ) -> "2002-01-29"; JJ <= 40 là 20JJ */
export function d6(s: string | null | undefined): string | null {
  if (!s || !/^\d{6}$/.test(s)) return null
  const d = s.slice(0, 2), m = s.slice(2, 4), yy = Number(s.slice(4))
  if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return null
  return `${yy <= 40 ? 2000 + yy : 1900 + yy}-${m}-${d}`
}
/** "1.234,56" / "1.234,56-" -> number */
export function deNum(s: string | null | undefined): number | null {
  if (!s) return null
  const m = s.trim().match(/^(-?)([\d.]+,\d+)(-?)$/)
  if (!m) return null
  const v = Number(m[2].replace(/\./g, '').replace(',', '.'))
  return m[1] || m[3] ? -v : v
}
const MONEY = /^-?[\d.]+,\d\d-?$/

type Row = { y: number; items: TextItem[] }
function toRows(items: TextItem[]): Row[] {
  const rows: Row[] = []
  for (const it of [...items].filter((i) => i.s.trim()).sort((a, b) => b.y - a.y)) {
    const r = rows.find((x) => Math.abs(x.y - it.y) <= 2.5)
    if (r) r.items.push(it); else rows.push({ y: it.y, items: [it] })
  }
  for (const r of rows) r.items.sort((a, b) => a.x - b.x)
  return rows.sort((a, b) => b.y - a.y)
}
const text = (r: Row | undefined) => (r ? r.items.map((i) => i.s.trim()).join('  ') : '')

/** Trả null nếu trang không phải bảng lương DATEV */
export function parsePayslip(items: TextItem[]): Payslip | null {
  const all = items.map((i) => i.s).join(' ')
  // Bản in chỉ có số (nhãn nằm trên giấy in sẵn, không có trong PDF): nhận theo "73884/…", "für <Monat> <Jahr>", "*Pers.-Nr. …*"
  const bare = !/Abrechnung der Brutto\/Netto-Bez/.test(all) && /\b\d{4,6}\/\d{4,6}\/\d{3,6}\b/.test(all) && /\*Pers\.-Nr\.\s*\d+\*/.test(all) && /für\s+(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+\d{4}/.test(all)
  if (!bare && !/Abrechnung der Brutto\/Netto-Bez/.test(all)) return /Abrechnung der Brutto-Netto-Bez/.test(all) ? parseOld(items) : null
  const rows = toRows(items)
  const find = (re: RegExp) => rows.find((r) => r.items.some((i) => re.test(i.s)))
  const findItem = (re: RegExp) => items.find((i) => re.test(i.s))
  /** dòng ngay dưới dòng tiêu đề (y nhỏ hơn) có chữ ở vùng x cho trước */
  const below = (hdr: Row | undefined, xMin: number, xMax: number) => {
    if (!hdr) return undefined
    return rows.find((r) => r.y < hdr.y - 3 && r.y > hdr.y - 22 && r.items.some((i) => i.x >= xMin && i.x <= xMax && !/^\d$/.test(i.s.trim())))
  }

  let mandant: string | null = null, pnr = ''
  const mn = all.match(/73884\/(\d+)(?:\/(\d+))?/) || all.match(/\b\d{4,6}\/(\d{4,6})\/(\d{3,6})\b/)
  if (mn) { mandant = mn[1]; pnr = mn[2] || '' }
  const pm = all.match(/\*Pers\.-Nr\.\s*(\d+)\*/)
  if (pm) pnr = pm[1]
  const per = all.match(/für\s+(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+(\d{4})/)
  if (!pnr || !per) return null
  const period = `${per[2]}-${String(MONTHS[per[1]]).padStart(2, '0')}`

  // Personal-Nr. / Geburtsdatum / StKl
  const pHdr = find(/^Personal-Nr\./)
  const pRow = pHdr ? below(pHdr, 40, 60) : rows.find((r) => r.items.some((i) => i.x < 60 && /^\d{5}\s+\d{6}(\s|$)/.test(i.s.trim())))
  const pTok = text(pRow).split(/\s+/)
  const birth = d6(pTok[1])
  const taxClass = pTok[2] && /^[1-6]$/.test(pTok[2]) ? Number(pTok[2]) : null

  // SV-Nummer / Krankenkasse / PGRS
  const sHdr = find(/^SV-Nummer/)
  const sRow = sHdr ? below(sHdr, 40, 60) : rows.find((r) => r.items.some((i) => i.x < 60 && /^\d{8}[A-Z]\d{3}\b/.test(i.s.trim())))
  let svNo: string | null = null, health: string | null = null, pgrs: string | null = null
  if (sRow) {
    // Tên Krankenkasse dài có thể dính vào cột số ("AOK Rheinland/Hamburg Die Ges 1789101 1111 1 30")
    const all2 = sRow.items.map((i) => i.s.trim()).join(' ')
    const m = all2.match(/^(\d{8}[A-Z]\d{3})?\s*([^\d\s].*?)?(?=\s\d{3,}|$)(.*)$/)
    if (m) { svNo = m[1] || null; health = m[2]?.trim() || null }
    const g = (m ? m[3] : all2).match(/(\d{3}) (\d{4})/)
    pgrs = g ? g[1] : null
  }

  // Eintritt / Austritt
  const eHdr = find(/^Eintritt$/)
  const eRow = eHdr ? below(eHdr, 300, 420)
    : rows.find((r) => sRow && r.y < sRow.y - 3 && r.y > sRow.y - 40 && r.items.some((i) => i.x >= 300 && i.x < 420 && /^\d{6}(\s+\d{6})?$/.test(i.s.trim())))
  const ds = (eRow?.items.filter((i) => i.x >= 300 && i.x < 420) || []).flatMap((i) => i.s.trim().split(/\s+/)).filter((x) => /^\d{6}$/.test(x))
  const entry = d6(ds[0]), exit = d6(ds[1])

  // Steuer-ID
  const tHdr = find(/^Steuer-ID$/)
  const tRow = tHdr ? below(tHdr, 300, 420) : rows.find((r) => r.items.some((i) => i.x >= 300 && i.x < 420 && /^\d{11}$/.test(i.s.trim())))
  const taxId = (text(tRow).match(/\b(\d{11})\b/) || [])[1] || null

  // Arbeitgeber: "Vietbowl Mitte GmbH*Straße*PLZ Ort"
  const emp = findItem(/^[^*]+\*[^*]+\*/)
  const employer = emp ? emp.s.split('*')[0].trim() : null

  // Tên + địa chỉ: các dòng bên trái giữa "*Pers.-Nr.*" và "Brutto-Bezüge"
  const persY = findItem(/\*Pers\.-Nr\./)?.y ?? 680
  const bruttoY = findItem(/^Brutto-Bezüge$/)?.y ?? 560
  const addr = rows.filter((r) => r.y < persY - 3 && r.y > bruttoY + 3)
    .map((r) => r.items.filter((i) => i.x < 240 && !i.s.includes('*')).map((i) => i.s.trim()).join(' ').trim())
    .filter(Boolean)
  const name = addr[0] || ''

  // Lohnarten
  const lohnarten: Lohnart[] = []
  const gesY = findItem(/^Steuer\/Sozialversicherung$/)?.y ?? 360
  for (const r of rows) {
    if (r.y >= bruttoY - 8 || r.y <= gesY + 3) continue
    const first = r.items[0]
    const m = first?.s.trim().match(/^(\d{4})\s+(.+)$/)
    if (!m || first.x > 60) continue
    const at = (a: number, b: number) => r.items.find((i) => i !== first && i.x >= a && i.x < b)?.s.trim() || null
    lohnarten.push({ la: m[1], name: m[2].trim(), unit: at(250, 290), qty: deNum(at(290, 340)), factor: deNum(at(340, 385)), amount: deNum(r.items.filter((i) => i.x >= 480 && MONEY.test(i.s.trim())).pop()?.s) })
  }

  const moneyRight = (r: Row | undefined) => deNum(r?.items.filter((i) => i.x >= 470 && MONEY.test(i.s.trim())).pop()?.s)
  const gesLabel = !!findItem(/^Steuer\/Sozialversicherung$/)
  const gross = moneyRight(rows.find((r) => Math.abs(r.y - gesY) <= (gesLabel ? 3 : 8)))
  const nHdr = find(/^Netto-Verdienst$/)
  const hasMoney = (r: Row) => r.items.some((i) => i.x >= 470 && MONEY.test(i.s.trim()) && !i.s.trim().endsWith('-'))
  // Không nhãn: Netto = số bên phải đầu tiên dưới dòng SV-Beitrag (dòng bắt đầu bằng "L" có nhiều cột), Auszahlung = số cuối trang
  const svRow = rows.filter((r) => r.y < gesY - 20 && r.items[0]?.s.trim() === 'L').sort((a, b) => a.y - b.y)[0]
  const net = moneyRight(nHdr ? rows.find((r) => r.y < nHdr.y - 3 && r.y > nHdr.y - 16 && r.items.some((i) => i.x >= 470 && MONEY.test(i.s.trim())))
    : svRow ? rows.find((r) => r.y < svRow.y - 5 && hasMoney(r)) : undefined)
  const lastRow = [...rows].filter(hasMoney).sort((a, b) => a.y - b.y)[0]
  const kRow = rows.find((r) => r.items[0]?.s.trim() === 'Konto') ?? (bare ? lastRow : undefined)
  const bRow = rows.find((r) => r.items[0]?.s.trim() === 'Bank') ?? (bare && kRow ? rows.find((r) => r.y > kRow.y + 6 && r.y < kRow.y + 20) : undefined)
  const bank = bRow?.items.filter((i) => i.x > 60 && i.x < 290).map((i) => i.s.trim()).join(' ').trim() || null
  const iban = kRow?.items.filter((i) => i.x > 60 && i.x < 290).map((i) => i.s.trim()).join(' ').trim() || null
  const payout = moneyRight(kRow)

  return {
    mandant, pnr, period, employer, name, address: addr.slice(1).join(', ') || null,
    birth, taxClass, svNo, health, pgrs, entry, exit, taxId,
    gross, net, payout, bank, ibanMasked: iban && /^[A-Z]{2}\d{2}/.test(iban) ? iban : null, lohnarten,
  }
}

/** "Thanh Son Nguyen" -> Vorname "Thanh Son", Name "Nguyen" (bảng lương in Vorname trước) */
export function splitName(full: string): { first_name: string; last_name: string } {
  const p = full.trim().split(/\s+/)
  if (p.length < 2) return { first_name: '', last_name: p[0] || '' }
  return { first_name: p.slice(0, -1).join(' '), last_name: p[p.length - 1] }
}
export const nameKey = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/\s+/).filter(Boolean).sort().join(' ')

/** Personengruppe -> loại hợp đồng */
export function empTypeOf(p: Payslip): { employment_type: 'vollzeit' | 'teilzeit' | 'minijob' | 'werkstudent' | 'aushilfe' | null; job_title: string | null } {
  switch (p.pgrs) {
    case '109': return { employment_type: 'minijob', job_title: null }
    case '110': return { employment_type: 'aushilfe', job_title: null }
    case '106': return { employment_type: 'werkstudent', job_title: null }
    case '900': case '190': return { employment_type: null, job_title: 'Geschäftsführer/in' }
  }
  const base = baseSalary(p)
  if (p.pgrs === '101' || p.pgrs === '102' || p.pgrs === '105') return { employment_type: base != null && base >= 2000 ? 'vollzeit' : base != null ? 'teilzeit' : null, job_title: null }
  return { employment_type: null, job_title: null }
}
/** Lương cố định trong tháng (Gehalt / Festlohn / Aushilfslohn / GF-Gehalt) */
export function baseSalary(p: Payslip): number | null {
  const l = p.lohnarten.filter((x) => /^(Gehalt|Geschäftsführergehalt|Festlohn|Aushilfslohn|Stundenlohn|Monatslohn)/.test(x.name) && x.amount != null)
  return l.length ? l.reduce((a, x) => a + (x.amount || 0), 0) : null
}
/** Lương giờ: Faktor của dòng Zuschlag (Nacht/Sonntag/Feiertag) hoặc dòng Stundenlohn */
export function hourlyOf(p: Payslip): number | null {
  const l = p.lohnarten.find((x) => /zuschlag|Stundenlohn/i.test(x.name) && x.factor != null && x.factor > 5)
  return l?.factor ?? null
}
/** Ngày cuối tháng của "YYYY-MM" */
export function monthEnd(period: string) {
  const [y, m] = period.split('-').map(Number)
  return `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`
}

// ===== Mẫu DATEV cũ (Lohn und Gehalt, ~2019): "Abrechnung der Brutto-Netto-Bezüge", tháng in ở góc phải ("Februar 2019"),
// nhãn và số nằm cùng dòng ("Pers.-Nr. 3", "Eintritt 01.02.2019"), số tiền có " EUR". Người dùng gửi mẫu 30.12.2026.
const dmy10 = (s: string | null | undefined) => { const m = s?.match(/^(\d{2})\.(\d{2})\.(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null }
const eurNum = (s: string | null | undefined) => deNum(s?.replace(/\s*EUR$/, '').trim())
function parseOld(items: TextItem[]): Payslip | null {
  const rows = toRows(items)
  const lines = rows.map((r) => text(r))
  const all = lines.join('\n')
  const g = (re: RegExp) => (all.match(re) || [])[1] || null
  const per = all.match(/(Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)\s+((?:19|20)\d{2})/)
  const pnr = g(/Pers\.-Nr\.\s+(\d+)/)
  if (!pnr || !per) return null
  const period = `${per[2]}-${String(MONTHS[per[1]]).padStart(2, '0')}`
  const tc = g(/St\.\s?Kl\.[^\n]*?Kinder\s+(\d)/)
  // Ô ngay dưới nhãn (Gesamtbrutto, Nettoentgelt, Auszahlungsbetrag bên phải)
  const below = (re: RegExp) => {
    const hs = items.filter((i) => re.test(i.s.trim()))
    const h = hs.sort((a, b) => b.x - a.x)[0]
    if (!h) return null
    const v = items.filter((i) => i.y < h.y - 2 && i.y > h.y - 40 && Math.abs(i.x - h.x) < 120 && /[\d.]+,\d\d/.test(i.s)).sort((a, b) => b.y - a.y)[0]
    return v ? eurNum(v.s.match(/-?[\d.]+,\d\d-?(\s*EUR)?/)?.[0] || null) : null
  }
  // Người nhận: các dòng bên trái dưới "persönlich / vertraulich"
  const pv = items.find((i) => /pers.nlich\s*\/\s*vertraulich/i.test(i.s))
  const lohnY = items.find((i) => /^Lohnart$/.test(i.s.trim()))?.y ?? -1
  const addr = pv ? rows.filter((r) => r.y < pv.y - 3 && r.y > Math.max(pv.y - 140, lohnY + 3))
    .map((r) => r.items.filter((i) => i.x < pv.x + 200).map((i) => i.s.trim()).join(' ').trim())
    .filter((s) => s && !/^(Herrn?|Frau)$/.test(s)) : []
  const emp = items.find((i) => /^-\S/.test(i.s.trim()) && (!pv || i.y > pv.y))
  // Lohnarten: giữa dòng tiêu đề "Lohnart … Betrag" và "Steuer / Sozialversicherung"
  const hdr = items.find((i) => /^Lohnart$/.test(i.s.trim()))
  const end = items.find((i) => /^Steuer\s*\/\s*Sozialversicherung$/.test(i.s.trim()))
  const xMenge = items.find((i) => /bezahlte Menge/.test(i.s))?.x ?? 300
  const xFaktor = items.find((i) => /^Faktor$/.test(i.s.trim()))?.x ?? 350
  const xZu = items.find((i) => /Zuschlag$/.test(i.s.trim()))?.x ?? 385
  const lohnarten: Lohnart[] = []
  if (hdr) for (const r of rows) {
    if (r.y >= hdr.y - 3 || (end && r.y <= end.y + 3)) continue
    const s = text(r)
    const m = s.match(/^(\d{1,4})\s+(.+?)(?:\s{2}|$)/)
    if (!m) continue
    const at = (a: number, b: number) => r.items.find((i) => i.x >= a && i.x < b && /\d/.test(i.s))?.s.trim() || null
    const money = r.items.filter((i) => /[\d.]+,\d\d(-)?(\s*EUR)?$/.test(i.s.trim())).pop()
    lohnarten.push({ la: m[1], name: m[2].trim(), unit: null, qty: deNum(at(xMenge - 5, xFaktor - 5)), factor: deNum(at(xFaktor - 5, xZu - 5)), amount: eurNum(money?.s.trim()) })
  }
  const out = {
    mandant: null, pnr, period, employer: emp ? emp.s.trim().replace(/^-/, '').trim() : null,
    name: addr[0] || '', address: addr.slice(1).join(', ') || null,
    birth: dmy10(g(/Geb\.\s?datum\s+(\d{2}\.\d{2}\.\d{4})/)), taxClass: tc ? Number(tc) : null, childAllowance: null,
    svNo: g(/SV-Nummer\s+(\d{8}[A-Z]\d{3})/), health: g(/Kasse\s+(.+?)\s{2,}St\.\s?Kl/) || g(/Kasse\s+([^\n]+?)\s*$/m), pgrs: g(/Personengruppe\s+(\d{3})/),
    entry: dmy10(g(/Eintritt\s+(\d{2}\.\d{2}\.\d{4})/)), exit: dmy10(g(/Austritt\s+(\d{2}\.\d{2}\.\d{4})/)), taxId: g(/Steuer\s?ID\s?Nr\.?\s+(\d{11})/),
    gross: below(/^Gesamtbrutto$/), net: below(/^Nettoentgelt$/), payout: below(/^Auszahlungsbetrag$/),
    bank: g(/Bank:\s+([^\n]+)/), ibanMasked: g(/IBAN:\s+([A-Z]{2}\d{2}[^\n]*)/), lohnarten, old: true,
  }
  return out as Payslip
}
