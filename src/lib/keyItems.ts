// Nguyên liệu chính trong báo cáo Thực phẩm: bò, gà, tofu, cá hồi (Lachs), cá ngừ (Tuna).
// Gom mọi dòng hoá đơn theo tên hàng (tiếng Đức/Việt/Anh), quy về kg khi được.

export type KeyLine = { name: string; qty: number | null; unit: string | null; total: number | string }
export type KeyDef = { k: string; vi: string; de: string; re: RegExp; not?: RegExp }
export type KeyRes = { def: KeyDef; sum: number; kg: number; kgSum: number; other: Map<string, number>; lines: number }

export const KEY_ITEMS: KeyDef[] = [
  { k: 'beef', vi: 'Thịt bò', de: 'Rindfleisch', re: /rind|beef|\bbo\b|\bthit bo\b|\bwagyu\b|\br\.\s?\w|hufte|roastbeef|entrecote|rumpsteak|ribeye|rib eye|flank|tafelspitz|brisket|beinscheibe|bavette|\bargent/, not: /tamarind|schwein|\bschw\b|pute|kalb|lamm|hahnchen|ente\b/ },
  { k: 'chicken', vi: 'Thịt gà', de: 'Hähnchen', re: /hahnchen|haehnchen|\bhuhn|huhner|chicken|poulet|\bga\b|\bthit ga\b|hendl|maispoularde|poularde/ },
  { k: 'tofu', vi: 'Tofu', de: 'Tofu', re: /tofu|\bdau phu\b|\bdau hu\b/ },
  { k: 'salmon', vi: 'Cá hồi (Lachs)', de: 'Lachs', re: /lachs|salmon|salmo salar|\bca hoi\b/ },
  { k: 'tuna', vi: 'Cá ngừ (Tuna)', de: 'Thunfisch', re: /thunfisch|\btuna\b|\bahi\b|\bca ngu\b/ },
]

// Không phải thịt/cá thật: nước dùng, bột nêm, sốt, gia vị …
const NOT_MEAT = /bruhe|bouillon|\bfond\b|pulver|gewurz|wurze|sauce|\bsose\b|sosse|paste|aroma|extrakt|chips|bruhwurfel|geschmack|\bhat nem\b|\bbot\b|\bnuoc dung\b/

export const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/ß/g, 'ss')

export function keyOf(name: string): KeyDef | null {
  const n = norm(name)
  if (NOT_MEAT.test(n)) return null
  return KEY_ITEMS.find((d) => d.re.test(n) && !d.not?.test(n)) || null
}

/** Số kg của một dòng: đơn vị kg/g, hoặc cỡ gói ghi trong tên ("2kg", "500 g") khi đơn vị là gói/cái. null = không quy được. */
export function lineKg(l: KeyLine): number | null {
  const q = Number(l.qty ?? 1) || 0
  const u = norm(l.unit || '').replace(/\./g, '').trim()
  if (u === 'kg' || u === 'kilo' || u === 'kgs') return q
  if (u === 'g' || u === 'gr' || u === 'gramm') return q / 1000
  const m = norm(l.name).match(/(?:^|[^\d\-–,.])(\d+(?:[.,]\d+)?)\s*(kg|g|gr)\b/)
  if (!m) return null
  const size = Number(m[1].replace(',', '.'))
  if (!size) return null
  return q * (m[2] === 'kg' ? size : size / 1000)
}

export function keyTotals(lines: KeyLine[]): KeyRes[] {
  const res = new Map<string, KeyRes>(KEY_ITEMS.map((d) => [d.k, { def: d, sum: 0, kg: 0, kgSum: 0, other: new Map(), lines: 0 }]))
  for (const l of lines) {
    const d = keyOf(l.name); if (!d) continue
    const r = res.get(d.k)!
    const tot = Number(l.total) || 0
    r.sum += tot; r.lines++
    const kg = lineKg(l)
    if (kg != null) { r.kg += kg; r.kgSum += tot }
    else { const u = (l.unit || 'Stk').trim(); r.other.set(u, (r.other.get(u) || 0) + (Number(l.qty ?? 1) || 0)) }
  }
  return [...res.values()]
}
