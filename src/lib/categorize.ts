import type { Category } from './supabase'
import { supabase } from './supabase'
import { normName } from './format'

// Từ khoá -> nhóm con (theo name_de của danh mục mặc định)
const RULES: [RegExp, string][] = [
  [/(pfand|leergut|mehrweg|(?<!\p{L})vỏ chai(?!\p{L}))/iu, 'Pfand / Leergut / Mehrweg'], // trước Bier/Wasser: "Pfand Bier" là vỏ chai
  [/(bier|pils|weizen|radler|heineken|\bbeck'?s?\b|krombacher|warsteiner|saigon|tiger|333|hanoi)/i, 'Bier'],
  [/((?<!schw)wein|sekt|prosecco|vodka|whisky|\brum\b|\bgin\b|likör|likor|schnaps|sake|soju|spirit)/i, 'Wein und Spirituosen'],
  [/(wasser|mineral|vittel|gerolsteiner|evian|volvic|selters|sprudel|still)/i, 'Wasser'],
  [/(\bcola\b|coca|fanta|sprite|\blimo|saft|juice|eistee|ice tea|schorle|red bull|energy|\bmate\b|nektar)/i, 'Softdrinks und Säfte'],
  [/(kaffee|coffee|tee\b|tea\b|eis\s?würfel|eiswürfel)/i, 'Sonstige Getränke'],
  [/(rind|schwein|hähnchen|hahnchen|huhn|geflügel|\bente\b|lamm|hack|steak|filet|brust|keule|wurst|speck|(?<!\p{L})(?:thịt|bò|gà|heo|vịt)(?!\p{L}))/iu, 'Fleisch und Meeresfrüchte|Fleisch|Fisch und Meeresfrüchte'],
  [/(garnele|shrimp|lachs|fisch|tintenfisch|calamar|muschel|thunfisch|pangasius|(?<!\p{L})(?:tôm|cá|mực)(?!\p{L}))/iu, 'Fleisch und Meeresfrüchte|Fisch und Meeresfrüchte|Fleisch'],
  [/(ei\b|eier|milch|sahne|butter|käse|kase|joghurt|quark|(?<!\p{L})(?:trứng|sữa)(?!\p{L}))/iu, 'Eier und Milchprodukte'],
  [/(salat|zwiebel|knoblauch|tomate|rucola|rukola|gurke|paprika|kohl|möhre|mohre|karotte|kartoffel|zitrone|limette|ingwer|chili|koriander|minze|basilikum|lauch|pilz|champignon|banane|apfel|mango|ananas|sprossen|(?<!\p{L})(?:rau|hành|tỏi|chanh|ớt)(?!\p{L}))/iu, 'Obst und Gemüse'],
  [/(reis|nudel|mehl|bohne|linse|glasnudel|reisnudel|reispapier|\bmie\b|udon|ramen|stärke|starke|(?<!\p{L})(?:gạo|bún|mì|phở)(?!\p{L}))/iu, 'Trockenware'],
  [/(salz|zucker|pfeffer|sojasauce|soja|fischsauce|sauce|soße|essig|öl\b|ol\b|oil|brühe|bruhe|gewürz|gewurz|curry|sesam|(?<!\p{L})(?:mắm|dầu|đường|muối)(?!\p{L}))/iu, 'Gewürze und Saucen'],
  [/(tk |tiefkühl|tiefkuhl|frozen|pommes|gefroren)/i, 'Tiefkühlware'],
  [/(box|becher|deckel|tüte|tute|beutel|serviette|stäbchen|stabchen|alufolie|folie|einweg|strohhalm|karton|verpackung|to go)/i, 'Verpackung und Einwegartikel'],
  [/(spül|spul|reiniger|putz|desinfekt|seife|müllbeutel|mullbeutel|handschuh|schwamm|wc|chlor|klarspüler)/i, 'Reinigung'],
  [/(\bgas\b|propan|butan|kohle|brennstoff|benzin|diesel)/i, 'Gas und Brennstoffe'],
  [/(messer|topf|pfanne|brett|kelle|sieb|wok|schüssel|schussel)/i, 'Werkzeuge und Kleingeräte'],
]

let memory: Map<string, string> | null = null
export async function loadMemory() {
  if (memory) return memory
  const { data } = await supabase.from('nh_item_memory').select('name_norm, category_id')
  memory = new Map((data || []).map((x) => [x.name_norm, x.category_id]))
  return memory
}
/** AI gán nhóm cho các tên hàng (null = không chắc / AI lỗi). Trả null khi không gọi được AI. */
export async function aiCategorize(rid: string, items: { name: string; supplier?: string | null; rate?: number | null }[]): Promise<(string | null)[] | null> {
  if (!items.length) return []
  try {
    const { data, error } = await supabase.functions.invoke('nh-categorize', { body: { restaurant_id: rid, items: items.slice(0, 300) } })
    if (error || !Array.isArray(data?.result)) return null
    return data.result as (string | null)[]
  } catch { return null }
}

/** Nhóm cho các dòng của một hoá đơn: nhớ của người dùng trước, rồi AI, AI lỗi thì theo từ khoá */
export async function categorizeLines(rid: string, lines: { name: string; rate?: number | null }[], supplier: string | null, cats: Category[]): Promise<(string | null)[]> {
  const mem = await loadMemory()
  const out = lines.map((l) => (mem.get(normName(l.name)) ?? null) as string | null)
  const ask = lines.map((l, i) => ({ l, i })).filter((x) => !out[x.i] && x.l.name?.trim())
  const ai = ask.length ? await aiCategorize(rid, ask.map((x) => ({ name: x.l.name, supplier, rate: x.l.rate }))) : []
  const valid = new Set(cats.map((c) => c.id))
  ask.forEach((x, k) => { const id = ai?.[k]; out[x.i] = id && (valid.size === 0 || valid.has(id)) ? id : guessCategory(x.l.name, cats, mem).id })
  return out
}

export async function remember(name: string, categoryId: string) {
  const k = normName(name)
  if (!k) return
  const mem = await loadMemory()
  if (mem.get(k) === categoryId) return
  mem.set(k, categoryId)
  await supabase.from('nh_item_memory').upsert({ name_norm: k, category_id: categoryId, updated_at: new Date().toISOString() })
}

export function guessCategory(name: string, cats: Category[], mem: Map<string, string> | null): { id: string | null; remembered: boolean } {
  const k = normName(name)
  if (mem?.has(k)) return { id: mem.get(k)!, remembered: true }
  for (const [re, de] of RULES) if (re.test(name)) {
    // de có thể liệt kê nhiều tên (cách nhau bởi |), lấy nhóm đầu tiên còn tồn tại
    for (const n of de.split('|')) {
      const c = cats.find((x) => x.parent_id && x.name_de === n)
      if (c) return { id: c.id, remembered: false }
    }
  }
  return { id: null, remembered: false }
}

/** Tài khoản SKR03 cho một dòng hàng (theo sơ đồ tài khoản DATEV của Steuerberater) */
export function accountFor(cat: Category | undefined, rate: number, name?: string): string {
  if (name && /(pfand|leergut|mehrweg)/i.test(name)) return '3830' // Leergut
  if (cat?.skr_account) return cat.skr_account
  if (rate === 7) return '3300'
  if (rate === 19) return '3400'
  return '3200'
}

/** Dòng hàng chưa có nhóm nhưng tên đã có trong nhóm đã nhớ: tự gán và lưu luôn.
 *  Chỉ người quản lý sửa được; chứng từ thuộc tháng đã khoá sổ thì bỏ qua. Sửa thẳng trên danh sách đưa vào, trả về số dòng đã gán. */
export async function fillFromMemory(docs: { kind?: string; nh_document_lines?: { id?: string; name: string; category_id: string | null }[] | null }[]): Promise<number> {
  const todo = docs.filter((d) => d.kind === 'purchase' && (d.nh_document_lines || []).some((l) => !l.category_id && l.name?.trim()))
  if (!todo.length) return 0
  const mem = await loadMemory()
  let n = 0
  for (const d of todo) {
    const byCat = new Map<string, { id?: string; category_id: string | null }[]>()
    for (const l of d.nh_document_lines || []) {
      const c = l.id && !l.category_id && mem.get(normName(l.name || ''))
      if (c) byCat.set(c, [...(byCat.get(c) || []), l])
    }
    for (const [cid, ls] of byCat) {
      const { data, error } = await supabase.from('nh_document_lines').update({ category_id: cid }).in('id', ls.map((l) => l.id!)).select('id')
      if (error) continue
      const ok = new Set((data || []).map((x) => x.id as string))
      for (const l of ls) if (ok.has(l.id!)) { l.category_id = cid; n++ }
    }
  }
  return n
}
