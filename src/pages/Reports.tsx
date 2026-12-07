import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { supabase, errMsg, type Category, type Doc, type ZBon } from '../lib/supabase'
import { aiCategorize, fillFromMemory, remember } from '../lib/categorize'
import { canManage, catName, useApp, useRole } from '../lib/app'
import { DayBar, QuarterBar, YearBar } from '../components/PeriodBar'
import { MonthBar } from '../components/MonthBar'
import { useFollowMonth } from '../lib/useMonthParam'
import { useLang, useT } from '../lib/i18n'
import { addMonths, daysOfMonth, dmy, eur, monthLabel, monthRange, r2, thisMonth } from '../lib/format'
import { grossDoc, signCredit } from '../lib/lines'
import { docsInRange, zbonsInRange } from '../lib/data'
import { download, reportPdf } from '../lib/pdf'
import { Spinner, Top, toast, useRestaurant } from '../components/ui'
import { TileIcon } from '../components/Icons'
import { KEY_ITEMS, keyOf, lineKg } from '../lib/keyItems'

type Mode = 'day' | 'month' | 'quarter' | 'year' | 'custom'
type Tab = 'umsatz' | 'supplier' | 'food' | 'drink' | 'nonfood'
type Item = { name: string; qty: number; sum: number; n: number; last: string; suppliers: Set<string>; ids: string[]; cid: string | null; unit: string; kg: number; kgN: number; kgSum: number; key: string }
type IGroup = { id: string; name: string; members: string[] }
type GRow = { id: string; label: string; custom: boolean; items: Item[]; sum: number; kg: number; kgSum: number; other: Map<string, number> }
type DL = NonNullable<Doc['nh_document_lines']>[number]

const TABS: { k: Tab; icon: string; vi: string; de: string }[] = [
  { k: 'umsatz', icon: 'trend', vi: 'Umsatz', de: 'Umsatz' },
  { k: 'supplier', icon: 'store', vi: 'Theo nhà cung cấp', de: 'Nach Lieferant' },
  { k: 'food', icon: 'food', vi: 'Thực phẩm', de: 'Lebensmittel' },
  { k: 'drink', icon: 'drink', vi: 'Đồ uống', de: 'Getränke' },
  { k: 'nonfood', icon: 'box', vi: 'Nonfood', de: 'Non-Food' },
]

// Mốc tiền tròn số cho trục dọc: 0, 2.000, 4.000 …
function niceTicks(max: number, n = 5) {
  if (max <= 0) return [0, 1]
  const raw = max / n, p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw) || 10 * p
  const out: number[] = []
  for (let v = 0; v < max + step - 1e-9; v += step) out.push(Math.round(v * 100) / 100)
  return out
}
const short = (v: number) => (v >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : v >= 1000 ? `${+(v / 1000).toFixed(1)}K` : String(v)).replace('.', ',')

/** Cột chồng (tiền mặt dưới, thẻ trên) có trục tiền bên trái và các đường gạch đứt ngang */
function StackChart({ rows }: { rows: { key: string; title: string; label: string; a: number; b: number }[] }) {
  const ticks = niceTicks(Math.max(...rows.map((r) => r.a + r.b), 0))
  const top = ticks[ticks.length - 1] || 1
  return (
    <div className="schart">
      <div className="sc-axis">
        <span className="sc-w">€{short(top)}</span>
        {ticks.map((v) => <span key={v} style={{ bottom: `${(v / top) * 100}%` }}>€{short(v)}</span>)}
      </div>
      <div className="sc-plot">
        {ticks.map((v) => <div key={v} className={`sc-grid${v === 0 ? ' zero' : ''}`} style={{ bottom: `${(v / top) * 100}%` }} />)}
        <div className="sc-bars" style={{ gap: rows.length > 20 ? 2 : 4 }}>
          {rows.map((r) => (
            <div className="sc-col" key={r.key} title={r.title}>
              <div className="sc-b" style={{ height: `${(r.b / top) * 100}%` }} />
              <div className="sc-a" style={{ height: `${(r.a / top) * 100}%` }} />
            </div>
          ))}
        </div>
      </div>
      <div />
      <div className="sc-x" style={{ gap: rows.length > 20 ? 2 : 4 }}>{rows.map((r) => <span key={r.key}>{r.label}</span>)}</div>
    </div>
  )
}

function Bars({ data }: { data: { label: string; value: number }[] }) {
  const max = Math.max(...data.map((d) => d.value), 1)
  return (
    <div>
      {data.map((d) => (
        <div key={d.label} style={{ marginBottom: 8 }}>
          <div className="row between small"><span>{d.label}</span><b className="num">{eur(d.value)}</b></div>
          <div className="bar-bg"><div className="bar" style={{ width: `${(d.value / max) * 100}%` }} /></div>
        </div>
      ))}
    </div>
  )
}

/** Khoá gộp mặt hàng trùng: bỏ hoa/thường, dấu, ký tự thừa và đơn vị đứng cuối ("Kaiserschoten Kg" = "Kaiserschoten") */
function itemKey(name: string) {
  let k = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9äöüß]+/g, ' ').trim()
  for (let i = 0; i < 2; i++) k = k.replace(/\s+(kg|g|stk|st|stuck|kiste|ki|bund|pck|pack|pak|karton|krt|ka|fl|flasche|dose|ds|sack|schale|l|liter|netz|beutel|btl)$/, '').trim()
  return k
}
/** Gộp dòng hàng theo tên */
function addItem(map: Map<string, Item>, l: DL, date: string, supplier: string) {
  const k = itemKey(l.name)
  if (!k) return
  const it = map.get(k) || { name: l.name.trim(), qty: 0, sum: 0, n: 0, last: '', suppliers: new Set<string>(), ids: [], cid: null, unit: '', kg: 0, kgN: 0, kgSum: 0, key: k }
  const kg = lineKg({ name: l.name, qty: l.qty ?? null, unit: l.unit ?? null, total: l.total })
  if (kg != null) { it.kg += kg; it.kgN++; it.kgSum += Number(l.total) }
  it.qty += Number(l.qty || 1); it.sum += Number(l.total); it.n++
  if (l.id) it.ids.push(l.id)
  if (date >= it.last) { it.last = date; it.cid = l.category_id; if (l.unit) it.unit = l.unit }
  else if (!it.unit && l.unit) it.unit = l.unit
  it.suppliers.add(supplier)
  map.set(k, it)
}
const qtyFmt = (n: number) => String(r2(n)).replace('.', ',')

export default function Reports() {
  const { rid } = useParams()
  const t = useT()
  const { lang } = useLang()
  const { categories, profile } = useApp()
  const r = useRestaurant(rid)
  const role = useRole(rid)
  const nav = useNavigate()
  // Nhớ báo cáo/nhà cung cấp đang xem, để mở hoá đơn rồi bấm quay lại vẫn ở đúng chỗ
  const ssGet = (k: string) => { try { return sessionStorage.getItem(`rep:${rid}:${k}`) } catch { return null } }
  const [tab, setTab] = useState<Tab | null>(() => ssGet('tab') as Tab | null)
  const [mode, setMode] = useState<Mode>('month')
  const [anchor, setAnchor] = useState(thisMonth())
  useFollowMonth((m) => { setMode('month'); setAnchor(m) })
  const [day, setDay] = useState(() => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }))
  const [custom, setCustom] = useState(monthRange(thisMonth()))
  const [docs, setDocs] = useState<Doc[] | null>(null)
  const [zs, setZs] = useState<ZBon[]>([])
  const [sup, setSup] = useState<string | null>(() => ssGet('sup'))
  useEffect(() => {
    try {
      for (const [k, v] of [['tab', tab], ['sup', sup]] as const) { if (v) sessionStorage.setItem(`rep:${rid}:${k}`, v); else sessionStorage.removeItem(`rep:${rid}:${k}`) }
    } catch { /* bỏ qua */ }
  }, [rid, tab, sup])

  const range = useMemo(() => {
    if (mode === 'custom') return custom
    if (mode === 'day') return { from: day, to: day }
    const [y, m] = anchor.split('-').map(Number)
    if (mode === 'month') return monthRange(anchor)
    if (mode === 'quarter') { const q0 = Math.floor((m - 1) / 3) * 3 + 1; const a = `${y}-${String(q0).padStart(2, '0')}`; return { from: monthRange(a).from, to: monthRange(addMonths(a, 2)).to } }
    return { from: `${y}-01-01`, to: `${y}-12-31` }
  }, [mode, anchor, custom, day])

  useEffect(() => {
    setDocs(null)
    ;(async () => {
      const [d, z] = await Promise.all([docsInRange(rid || null, range.from, range.to, false), zbonsInRange(rid || null, range.from, range.to)])
      await fillFromMemory(d).catch(() => 0)
      setDocs(d.filter((x) => x.kind === 'purchase' && x.status === 'reviewed').map(grossDoc).map(signCredit)); setZs(z)
    })().catch((e) => toast(errMsg(e)))
  }, [rid, range.from, range.to])

  // Nhóm của một nhóm hàng: theo nhóm cha
  const kindOf = useMemo(() => {
    const m = new Map<string, Category>(categories.map((c) => [c.id, c]))
    return (cid: string | null) => {
      const c = cid ? m.get(cid) : undefined
      if (!c) return null
      const p = c.parent_id ? m.get(c.parent_id) : c
      return (p?.kind || c.kind) as 'food' | 'drink' | 'nonfood'
    }
  }, [categories])

  const label = mode === 'day' ? dmy(day) : mode === 'month' ? monthLabel(anchor) : mode === 'quarter' ? `Q${Math.floor((Number(anchor.slice(5)) - 1) / 3) + 1}/${anchor.slice(0, 4)}` : mode === 'year' ? anchor.slice(0, 4) : `${dmy(range.from)}–${dmy(range.to)}`

  // Umsatz theo ngày (tháng / tự chọn ≤ 62 ngày) hoặc theo tháng
  const umsatz = useMemo(() => {
    const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 864e5) + 1
    const byDay = mode === 'month' || mode === 'day' || (mode === 'custom' && days <= 62)
    const keys: string[] = []
    if (byDay) { if (mode === 'month') keys.push(...daysOfMonth(anchor)); else for (let i = 0; i < days; i++) keys.push(new Date(Date.parse(range.from) + i * 864e5).toISOString().slice(0, 10)) }
    else { let p = range.from.slice(0, 7); while (p <= range.to.slice(0, 7)) { keys.push(p); p = addMonths(p, 1) } }
    const map = new Map(keys.map((k) => [k, { k, total: 0, cash: 0, card: 0 }]))
    for (const z of zs) {
      const row = map.get(byDay ? z.z_date : z.z_date.slice(0, 7)); if (!row) continue
      row.total += Number(z.total); row.cash += Number(z.cash_revenue); row.card += Number(z.total) - Number(z.cash_revenue)
    }
    const rows = [...map.values()]
    return { byDay, rows, total: rows.reduce((s, x) => s + x.total, 0), cash: rows.reduce((s, x) => s + x.cash, 0), card: rows.reduce((s, x) => s + x.card, 0) }
  }, [zs, range, mode, anchor])

  // Nhà cung cấp
  const suppliers = useMemo(() => {
    const m = new Map<string, { sum: number; n: number; noCat: number; items: Map<string, Item>; docs: Doc[] }>()
    for (const d of docs || []) {
      const k = d.supplier || '—'
      const s = m.get(k) || { sum: 0, n: 0, noCat: 0, items: new Map(), docs: [] as Doc[] }
      s.sum += Number(d.gross); s.n++; s.docs.push(d)
      if ((d.nh_document_lines || []).some((l) => !l.category_id)) s.noCat++
      for (const l of d.nh_document_lines || []) addItem(s.items, l, d.doc_date, k)
      m.set(k, s)
    }
    return [...m.entries()].sort((a, b) => b[1].sum - a[1].sum)
  }, [docs])

  // Thực phẩm / đồ uống / nonfood
  const group = useMemo(() => {
    const res: Record<'food' | 'drink' | 'nonfood', { sum: number; subs: Map<string, number>; items: Map<string, Item> }> = {
      food: { sum: 0, subs: new Map(), items: new Map() }, drink: { sum: 0, subs: new Map(), items: new Map() }, nonfood: { sum: 0, subs: new Map(), items: new Map() },
    }
    let none = 0
    const noneItems = new Map<string, Item>()
    for (const d of docs || []) for (const l of d.nh_document_lines || []) {
      const k = kindOf(l.category_id)
      if (!k) { none += Number(l.total); addItem(noneItems, l, d.doc_date, d.supplier || '—'); continue }
      const g = res[k]
      g.sum += Number(l.total)
      g.subs.set(l.category_id!, (g.subs.get(l.category_id!) || 0) + Number(l.total))
      addItem(g.items, l, d.doc_date, d.supplier || '—')
    }
    return { ...res, none, noneItems }
  }, [docs, kindOf])

  // Nhóm mặt hàng: nhóm người dùng tự gom (nh_item_groups) + 5 nguyên liệu chính tìm theo tên (bò, gà, tofu, Lachs, Tuna)
  const [igroups, setIgroups] = useState<IGroup[]>([])
  const [igMissing, setIgMissing] = useState(false)
  const loadGroups = () => supabase.from('nh_item_groups').select('id,name,members').order('name').then(({ data, error }) => {
    if (error) { setIgMissing(true); return }
    setIgMissing(false); setIgroups((data || []) as IGroup[])
  })
  useEffect(() => { loadGroups() }, [])
  const userGroups = igroups.filter((g) => !g.name.startsWith('~'))
  const [keyOpen, setKeyOpen] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const groupRows = (src: Map<string, Item>[], withKeys: boolean): GRow[] => {
    const all = new Map<string, Item>()
    for (const m of src) for (const [k, it] of m) { const o = all.get(k); if (!o) all.set(k, it); else all.set(k, { ...o, qty: o.qty + it.qty, sum: o.sum + it.sum, n: o.n + it.n, kg: o.kg + it.kg, kgN: o.kgN + it.kgN, kgSum: o.kgSum + it.kgSum, ids: [...o.ids, ...it.ids], suppliers: new Set([...o.suppliers, ...it.suppliers]) }) }
    const owner = new Map<string, string>()
    for (const g of userGroups) for (const m of g.members) owner.set(m, g.id)
    // Mặt hàng bị loại khỏi nhóm tự nhận (vd "Tamarinde" bị nhận nhầm là bò): lưu ở dòng tên "~beef"
    const excl = new Set(igroups.filter((g) => g.name.startsWith('~')).flatMap((g) => g.members.map((m) => g.name.slice(1) + '|' + m)))
    const rows: GRow[] = [
      ...userGroups.map((g) => ({ id: g.id, label: g.name, custom: true })),
      ...(withKeys ? KEY_ITEMS.map((d) => ({ id: 'key:' + d.k, label: lang === 'de' ? d.de : d.vi, custom: false })) : []),
    ].map((r) => ({ ...r, items: [] as Item[], sum: 0, kg: 0, kgSum: 0, other: new Map<string, number>() }))
    const byId = new Map(rows.map((r) => [r.id, r]))
    for (const [k, it] of all) {
      const kd = withKeys ? keyOf(it.name) : null
      const gid = owner.get(k) || (kd && !excl.has(kd.k + '|' + k) ? 'key:' + kd.k : null)
      const r = gid ? byId.get(gid) : null
      if (!r) continue
      r.items.push(it); r.sum += it.sum; r.kg += it.kg; r.kgSum += it.kgSum
      if (!it.kgN) { const u = it.unit || 'Stk'; r.other.set(u, (r.other.get(u) || 0) + it.qty) }
    }
    return rows.filter((r) => r.custom ? r.items.length || withKeys : true)
  }
  const keyQty = (x: GRow) => [x.kg ? `${qtyFmt(x.kg)} kg` : '', ...[...x.other].map(([u, q]) => `${qtyFmt(q)} ${u}`)].filter(Boolean).join(' + ') || '—'
  const L = (vi: string, de: string) => (lang === 'de' ? de : vi)
  async function groupPicked() {
    if (!picked.size) return
    const names = userGroups.map((g) => g.name).join(', ')
    const name = prompt(L(`Tên nhóm cho ${picked.size} mặt hàng${names ? ` (gõ tên có sẵn để thêm vào: ${names})` : ''}`, `Gruppenname für ${picked.size} Artikel${names ? ` (vorhandenen Namen eingeben zum Hinzufügen: ${names})` : ''}`))?.trim()
    if (!name) return
    try {
      const keysSel = [...picked]
      // Mỗi mặt hàng chỉ thuộc một nhóm: bỏ khỏi nhóm cũ
      for (const g of igroups) {
        if (g.name.toLowerCase() === name.toLowerCase()) continue
        const rest = g.members.filter((m) => !picked.has(m))
        if (rest.length !== g.members.length) { const { error } = await supabase.from('nh_item_groups').update({ members: rest, updated_at: new Date().toISOString() }).eq('id', g.id); if (error) throw error }
      }
      const ex = igroups.find((g) => g.name.toLowerCase() === name.toLowerCase())
      const { error } = ex
        ? await supabase.from('nh_item_groups').update({ members: [...new Set([...ex.members, ...keysSel])], updated_at: new Date().toISOString() }).eq('id', ex.id)
        : await supabase.from('nh_item_groups').insert({ name, members: keysSel })
      if (error) throw error
      setPicked(new Set()); await loadGroups(); toast(t('saved'))
    } catch (e) { toast(errMsg(e)) }
  }
  async function ungroup(g: GRow, key: string) {
    if (!g.custom) {
      // Nhóm tự nhận theo tên: ghi mặt hàng vào danh sách loại trừ
      const nm = '~' + g.id.slice(4), ex = igroups.find((x) => x.name === nm)
      const { error } = ex
        ? await supabase.from('nh_item_groups').update({ members: [...new Set([...ex.members, key])], updated_at: new Date().toISOString() }).eq('id', ex.id)
        : await supabase.from('nh_item_groups').insert({ name: nm, members: [key] })
      if (error) toast(errMsg(error)); else loadGroups()
      return
    }
    const cur = igroups.find((x) => x.id === g.id); if (!cur) return
    const { error } = await supabase.from('nh_item_groups').update({ members: cur.members.filter((m) => m !== key), updated_at: new Date().toISOString() }).eq('id', g.id)
    if (error) toast(errMsg(error)); else loadGroups()
  }
  async function delGroup(g: GRow) {
    if (!confirm(L(`Xoá nhóm "${g.label}"? Các mặt hàng vẫn giữ nguyên.`, `Gruppe "${g.label}" löschen? Artikel bleiben erhalten.`))) return
    const { error } = await supabase.from('nh_item_groups').delete().eq('id', g.id)
    if (error) toast(errMsg(error)); else loadGroups()
  }
  async function renGroup(g: GRow) {
    const name = prompt(L('Tên mới', 'Neuer Name'), g.label)?.trim(); if (!name || name === g.label) return
    const { error } = await supabase.from('nh_item_groups').update({ name }).eq('id', g.id)
    if (error) toast(errMsg(error)); else loadGroups()
  }

  // Đổi nhóm của một mặt hàng: sửa mọi dòng cùng tên trong kỳ đang xem + nhớ cho lần sau
  async function setCat(it: Item, cid: string | null) {
    try {
      for (let i = 0; i < it.ids.length; i += 100) {
        const { error } = await supabase.from('nh_document_lines').update({ category_id: cid }).in('id', it.ids.slice(i, i + 100))
        if (error) throw error
      }
      if (cid) await remember(it.name, cid)
      const ids = new Set(it.ids)
      setDocs((ds) => ds && ds.map((d) => ({ ...d, nh_document_lines: (d.nh_document_lines || []).map((l) => (l.id && ids.has(l.id) ? { ...l, category_id: cid } : l)) })))
      toast(t('saved'))
    } catch (e) { toast(errMsg(e)) }
  }
  const catSel = { categories, lang, onChange: setCat }

  // AI xếp lại nhóm cho mọi mặt hàng đang xem (sửa cả nhóm gán nhầm trước đây), lưu và nhớ cho lần sau
  const [aiBusy, setAiBusy] = useState('')
  async function aiFix(list: Item[]) {
    if (!rid || !list.length) return
    if (!confirm(lang === 'de' ? `KI prüft die Warengruppen von ${list.length} Artikeln und korrigiert falsche Zuordnungen. Fortfahren?` : `AI sẽ kiểm tra nhóm của ${list.length} mặt hàng và sửa những chỗ xếp nhầm. Tiếp tục?`)) return
    let changed = 0
    try {
      for (let i = 0; i < list.length; i += 150) {
        const part = list.slice(i, i + 150)
        setAiBusy(`${i}/${list.length}`)
        const res = await aiCategorize(rid, part.map((it) => ({ name: it.name, supplier: [...it.suppliers][0] || null })))
        if (!res) throw new Error('AI: ' + (lang === 'de' ? 'keine Antwort' : 'không trả lời được'))
        const upd = new Map<string, string>()
        for (let k = 0; k < part.length; k++) {
          const cid = res[k], it = part[k]
          if (!cid || cid === it.cid) continue
          for (let j = 0; j < it.ids.length; j += 100) {
            const { error } = await supabase.from('nh_document_lines').update({ category_id: cid }).in('id', it.ids.slice(j, j + 100))
            if (error) throw error
          }
          await remember(it.name, cid)
          it.ids.forEach((id) => upd.set(id, cid)); changed++
        }
        if (upd.size) setDocs((ds) => ds && ds.map((d) => ({ ...d, nh_document_lines: (d.nh_document_lines || []).map((l) => (l.id && upd.has(l.id) ? { ...l, category_id: upd.get(l.id)! } : l)) })))
      }
      toast(lang === 'de' ? `✓ ${changed} Artikel neu zugeordnet` : `✓ Đã sửa nhóm cho ${changed} mặt hàng`)
    } catch (e) { toast(errMsg(e)) } finally { setAiBusy('') }
  }
  const aiBtn = (list: Item[]) => list.length > 0 && (
    <button className="small" disabled={!!aiBusy} onClick={() => aiFix(list)} style={{ marginBottom: 8 }}>
      🤖 {aiBusy ? `… ${aiBusy}` : lang === 'de' ? `KI: Warengruppen prüfen (${list.length})` : `AI kiểm tra lại nhóm (${list.length})`}
    </button>
  )

  if (rid && !canManage(role)) return null
  if (!rid && !profile.is_owner) return null

  const tabName = (k: Tab) => { const x = TABS.find((y) => y.k === k)!; return lang === 'de' ? x.de : x.vi }
  const itemCols = [{ h: 'Artikel', w: 76 }, { h: 'Menge', w: 18, right: true }, { h: 'kg', w: 16, right: true }, { h: 'Ø Preis', w: 22, right: true }, { h: 'Summe', w: 26, right: true }, { h: 'Zuletzt', w: 22 }, { h: 'Käufe', w: 18, right: true }]
  const itemRows = (m: Map<string, Item>) => [...m.values()].sort((a, b) => b.sum - a.sum)
  const itemAoa = (m: Map<string, Item>) => itemRows(m).map((i) => [i.name, `${qtyFmt(i.qty)}${i.unit ? ' ' + i.unit : ''}`, i.kgN ? qtyFmt(i.kg) : '', `${eur(i.sum / (i.qty || 1))}${i.unit ? '/' + i.unit : ''}`, eur(i.sum), dmy(i.last), String(i.n)])
  const umsatzLabel = (k: string) => (umsatz.byDay ? dmy(k) : monthLabel(k))

  function sections(): Parameters<typeof reportPdf>[3] {
    if (tab === 'umsatz') return [{
      title: `Umsatz ${label}`, cols: [{ h: umsatz.byDay ? 'Datum' : 'Monat', w: 60 }, { h: 'Bar', w: 40, right: true }, { h: 'Karte', w: 40, right: true }, { h: 'Gesamt', w: 42, right: true }],
      rows: umsatz.rows.map((x) => [umsatzLabel(x.k), eur(x.cash), eur(x.card), eur(x.total)]), foot: ['Summe', eur(umsatz.cash), eur(umsatz.card), eur(umsatz.total)],
    }]
    if (tab === 'supplier') {
      const list = sup ? suppliers.filter(([k]) => k === sup) : suppliers
      return [
        ...(sup ? [] : [{ title: 'Lieferanten', cols: [{ h: 'Lieferant', w: 110 }, { h: 'Belege', w: 36, right: true }, { h: 'Brutto', w: 36, right: true }], rows: suppliers.map(([k, v]) => [k, String(v.n), eur(v.sum)]) }]),
        ...list.map(([k, v]) => ({ title: `Artikel: ${k}`, cols: itemCols, rows: itemAoa(v.items), foot: ['Summe', '', '', '', eur(v.sum), '', ''] })),
      ]
    }
    if (tab === 'food' || tab === 'drink' || tab === 'nonfood') {
      const g = group[tab]
      return [
        ...((() => { const gr = groupRows([g.items, group.noneItems], tab === 'food').filter((x) => x.items.length); return gr.length ? [{ title: 'Artikelgruppen', cols: [{ h: 'Gruppe', w: 60 }, { h: 'Menge', w: 50, right: true }, { h: 'Ø €/kg', w: 30, right: true }, { h: 'Brutto', w: 42, right: true }],
          rows: gr.map((x) => [x.label, keyQty(x), x.kg ? eur(x.kgSum / x.kg) : '—', eur(x.sum)]) }] : [] })()),
        { title: `${tabName(tab)} nach Warengruppe`, cols: [{ h: 'Warengruppe', w: 140 }, { h: 'Brutto', w: 42, right: true }],
          rows: [...g.subs.entries()].sort((a, b) => b[1] - a[1]).map(([cid, v]) => [categories.find((c) => c.id === cid)?.name_de || '?', eur(v)]), foot: ['Summe', eur(g.sum)] },
        { title: `${tabName(tab)}: Artikel`, cols: itemCols, rows: itemAoa(g.items) },
      ]
    }
    return []
  }
  const fname = () => `Bericht_${tab}_${(r?.name || 'Alle').replace(/\W+/g, '_')}_${label.replace(/\W+/g, '-')}`
  function pdf() { download(reportPdf(`${tabName(tab!)} ${label}`, r || null, label, sections()), fname() + '.pdf') }
  function excel() {
    const wb = XLSX.utils.book_new()
    sections().forEach((s, i) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([s.cols.map((c) => c.h), ...s.rows, ...(s.foot ? [s.foot] : [])]), `${i + 1} ${s.title}`.slice(0, 30).replace(/[\\/?*[\]:]/g, ' ')))
    download(new Blob([XLSX.write(wb, { type: 'array', bookType: 'xlsx' })]), fname() + '.xlsx')
  }

  // Màn hình chọn báo cáo
  if (!tab) return (
    <>
      <Top title={t('reports')} sub={r?.name || t('allRestaurants')} back={!rid ? '/restaurants' : `/r/${rid}`} />
      <div className="page">
        <div className="tiles">
          {TABS.map((x) => (
            <button key={x.k} className="tile" onClick={() => { setTab(x.k); setSup(null) }}>
              <TileIcon name={x.icon} /><span>{lang === 'de' ? x.de : x.vi}</span>
            </button>
          ))}
          {rid && canManage(role) && (
            <button className="tile" onClick={() => nav(`/r/${rid}/bwa`)}>
              <TileIcon name="chart" /><span>BWA</span>
            </button>
          )}
        </div>
      </div>
    </>
  )

  const groupTab = tab === 'food' || tab === 'drink' || tab === 'nonfood' ? group[tab] : null
  const supData = sup ? suppliers.find(([k]) => k === sup)?.[1] : null

  return (
    <>
      <Top title={tabName(tab)} sub={`${r?.name || t('allRestaurants')} · ${label}`}
        onBack={() => (sup ? setSup(null) : setTab(null))} />
      <div className="page">
        <div className="seg" style={{ marginBottom: 8 }}>
          {(['day', 'month', 'quarter', 'year', 'custom'] as Mode[]).map((x) => <button key={x} className={mode === x ? 'sel' : ''} onClick={() => setMode(x)}>{t(x)}</button>)}
        </div>
        {mode === 'day' && <DayBar value={day} onChange={setDay} />}
        {mode === 'month' && <MonthBar value={anchor} onChange={setAnchor} />}
        {mode === 'quarter' && <QuarterBar value={anchor} onChange={setAnchor} />}
        {mode === 'year' && <YearBar value={anchor} onChange={setAnchor} />}
        {mode === 'custom' && (
          <div className="period-custom">
            <DayBar arrows={false} prefix={lang === 'de' ? 'Von' : 'Từ'} value={custom.from} onChange={(d) => setCustom({ from: d, to: d > custom.to ? d : custom.to })} />
            <DayBar arrows={false} prefix={lang === 'de' ? 'Bis' : 'Đến'} value={custom.to} onChange={(d) => setCustom({ from: d < custom.from ? d : custom.from, to: d })} />
          </div>
        )}
        <div className="grid2" style={{ marginBottom: 12 }}>
          <button disabled={!docs} onClick={pdf}>⬇ PDF</button>
          <button disabled={!docs} onClick={excel}>⬇ Excel</button>
        </div>

        {!docs ? <Spinner /> : <>
          {tab === 'umsatz' && (
            <div className="card">
              <div className="grid3" style={{ marginBottom: 8 }}>
                <div><div className="small muted">{t('total')}</div><b>{eur(umsatz.total)}</b></div>
                <div><div className="small muted">{t('cash')}</div><b>{eur(umsatz.cash)}</b></div>
                <div><div className="small muted">{t('card')}</div><b>{eur(umsatz.card)}</b></div>
              </div>
              <StackChart rows={umsatz.rows.map((x, i) => ({
                key: x.k, title: `${umsatzLabel(x.k)}: ${eur(x.total)}`, a: x.cash, b: x.card,
                label: umsatz.byDay ? (umsatz.rows.length > 16 && i % 5 !== 0 && i !== umsatz.rows.length - 1 ? '' : x.k.slice(8)) : x.k.slice(5),
              }))} />
              <div className="row small" style={{ gap: 12, marginTop: 6 }}>
                <span><span style={{ display: 'inline-block', width: 10, height: 10, background: 'var(--brand)', borderRadius: 2 }} /> {t('cash')}</span>
                <span><span style={{ display: 'inline-block', width: 10, height: 10, background: 'var(--cardc)', borderRadius: 2 }} /> {t('card')}</span>
              </div>
              <div className="tbl-wrap" style={{ marginTop: 10 }}>
                <table>
                  <thead><tr><th>{umsatz.byDay ? t('date') : t('month')}</th><th className="num">{t('cash')}</th><th className="num">{t('card')}</th><th className="num">{t('total')}</th></tr></thead>
                  <tbody>{umsatz.rows.filter((x) => x.total).map((x) => <tr key={x.k}><td>{umsatzLabel(x.k)}</td><td className="num">{eur(x.cash, false)}</td><td className="num">{eur(x.card, false)}</td><td className="num"><b>{eur(x.total, false)}</b></td></tr>)}</tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'supplier' && !sup && aiBtn(suppliers.flatMap(([, v]) => [...v.items.values()]))}
          {tab === 'supplier' && !sup && (
            <div className="list">
              {suppliers.map(([k, v]) => (
                <button key={k} className="it" style={{ width: '100%', textAlign: 'left' }} onClick={() => setSup(k)}>
                  <div className="grow"><div className="t">{k}</div><div className="small muted">{v.n} Belege · {v.items.size} Artikel{v.noCat > 0 && <> · <span className="tag err">⚠ {v.noCat} {t('uncategorized')}</span></>}</div></div>
                  <div className="num">{eur(v.sum)}</div><span className="muted">›</span>
                </button>
              ))}
              {!suppliers.length && <div className="it muted">{t('noData')}</div>}
            </div>
          )}
          {tab === 'supplier' && sup && supData && (
            <div className="card">
              <div className="row between" style={{ marginBottom: 8 }}><b>{sup}</b><b>{eur(supData.sum)}</b></div>
              {aiBtn([...supData.items.values()])}
              <ItemTable items={itemRows(supData.items)} t={t} cat={catSel} />
            </div>
          )}
          {tab === 'supplier' && sup && supData && (
            <div className="list" style={{ marginTop: 10 }}>
              {[...supData.docs].sort((a, b) => b.doc_date.localeCompare(a.doc_date)).map((d) => {
                const nc = (d.nh_document_lines || []).filter((l) => !l.category_id).length
                return (
                  <Link key={d.id} className="it" to={`/r/${d.restaurant_id}/doc/${d.id}`}>
                    <div className="grow"><div className="t">{dmy(d.doc_date)}{d.invoice_no && <span className="muted"> · Nr. {d.invoice_no}</span>}</div>
                      <div className="small muted">{(d.nh_document_lines || []).length} Artikel{nc > 0 && <> · <span className="tag err">⚠ {nc} {t('uncategorized')}</span></>}{d.is_credit && <> · <span className="tag ok">Gutschrift</span></>}</div></div>
                    <div className="num">{eur(Number(d.gross))}</div><span className="muted">›</span>
                  </Link>
                )
              })}
            </div>
          )}

          {groupTab && (
            <>
              <div className="card">
                <div className="row between" style={{ marginBottom: 8 }}><b>{tabName(tab)}</b><b>{eur(groupTab.sum)}</b></div>
                <Bars data={[...groupTab.subs.entries()].sort((a, b) => b[1] - a[1]).map(([cid, v]) => ({ label: catName(categories.find((c) => c.id === cid), lang), value: v }))} />
                {group.none > 0 && <div className="small muted">{t('uncategorized')}: {eur(group.none)}</div>}
              </div>
              {(() => {
                const gr = groupRows([groupTab.items, group.noneItems], tab === 'food')
                if (!gr.length) return null
                return (
                  <div className="card">
                    <b>{L('Nhóm mặt hàng', 'Artikelgruppen')}</b>
                    <div className="tbl-wrap" style={{ marginTop: 8 }}>
                      <table>
                        <thead><tr><th>{L('Nhóm', 'Gruppe')}</th><th className="num">{t('qty')}</th><th className="num">Ø €/kg</th><th className="num">{t('total')}</th></tr></thead>
                        <tbody>
                          {gr.map((x) => (
                            <tr key={x.id} style={{ cursor: x.items.length ? 'pointer' : undefined }} onClick={() => x.items.length && setKeyOpen(keyOpen === x.id ? null : x.id)}>
                              <td><b>{x.label}</b>{x.items.length > 0 && <span className="muted"> ({x.items.length}) {keyOpen === x.id ? '▾' : '›'}</span>}</td>
                              <td className="num" style={{ whiteSpace: 'nowrap' }}>{keyQty(x)}</td>
                              <td className="num">{x.kg ? eur(x.kgSum / x.kg, false) : '—'}</td>
                              <td className="num"><b>{eur(x.sum, false)}</b></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {(() => {
                      const g = gr.find((x) => x.id === keyOpen); if (!g) return null
                      return (
                        <div style={{ marginTop: 8 }}>
                          {g.custom && (
                            <div className="row" style={{ gap: 6, marginBottom: 6, flexWrap: 'wrap' }}>
                              <button className="ghost small" onClick={() => renGroup(g)}>✎ {L('Đổi tên', 'Umbenennen')}</button>
                              <button className="ghost small" onClick={() => delGroup(g)}>🗑 {L('Xoá nhóm', 'Gruppe löschen')}</button>
                            </div>
                          )}
                          <ItemTable items={[...g.items].sort((a, b) => b.sum - a.sum)} t={t} showSupplier onRemove={igMissing ? undefined : (it) => ungroup(g, it.key)} />
                        </div>
                      )
                    })()}
                    <div className="small muted" style={{ marginTop: 6 }}>{L('Gom thêm: tích ô ☐ trước các mặt hàng ở bảng dưới rồi bấm "Gom thành nhóm". 5 nhóm bò, gà, tofu, Lachs, Tuna tự tìm theo tên hàng; mặt hàng nào bị gom nhầm thì mở nhóm và bấm "✕ Loại khỏi nhóm".', 'Weitere gruppieren: Artikel unten ankreuzen und „Gruppieren" tippen. Rind, Hähnchen, Tofu, Lachs, Thunfisch werden automatisch nach Namen erkannt; falsch erkannte Artikel mit „✕ Entfernen" ausschließen.')}</div>
                  </div>
                )
              })()}
              {igMissing && <div className="card small muted">{L('Chưa bật được tính năng gom nhóm: cần chạy file SQL gom-mat-hang.sql trong Supabase.', 'Gruppierung noch nicht aktiv: SQL gom-mat-hang.sql in Supabase ausführen.')}</div>}
              {picked.size > 0 && (
                <div className="card row between" style={{ position: 'sticky', top: 8, zIndex: 5 }}>
                  <span>{L(`Đã chọn ${picked.size} mặt hàng`, `${picked.size} Artikel gewählt`)}</span>
                  <div className="row" style={{ gap: 6 }}>
                    <button className="ghost small" onClick={() => setPicked(new Set())}>✕</button>
                    <button className="small" disabled={igMissing} onClick={groupPicked}>🔗 {L('Gom thành nhóm', 'Gruppieren')}</button>
                  </div>
                </div>
              )}
              <div className="card"><ItemTable items={itemRows(groupTab.items)} t={t} showSupplier cat={catSel} pick={{ sel: picked, set: setPicked }} /></div>
              {group.noneItems.size > 0 && <div className="card"><b>{t('uncategorized')}</b><div style={{ marginTop: 8 }}>{aiBtn([...group.noneItems.values()])}<ItemTable items={itemRows(group.noneItems)} t={t} showSupplier cat={catSel} pick={{ sel: picked, set: setPicked }} /></div></div>}
            </>
          )}
        </>}
      </div>
    </>
  )
}

type CatSel = { categories: Category[]; lang: string; onChange: (it: Item, cid: string | null) => void }
function ItemTable({ items: raw, t, showSupplier, cat, pick, onRemove }: { items: Item[]; t: ReturnType<typeof useT>; showSupplier?: boolean; cat?: CatSel; pick?: { sel: Set<string>; set: (s: Set<string>) => void }; onRemove?: (it: Item) => void }) {
  const [sort, setSort] = useState<{ k: 'name' | 'qty' | 'kg' | 'avg' | 'sum'; asc: boolean }>({ k: 'sum', asc: false })
  const tops = cat ? cat.categories.filter((c) => !c.parent_id).sort((a, b) => a.sort - b.sort) : []
  if (!raw.length) return <div className="muted">{t('noData')}</div>
  const val = (i: Item) => (sort.k === 'name' ? i.name.toLowerCase() : sort.k === 'qty' ? i.qty : sort.k === 'kg' ? (i.kgN ? i.kg : -1) : sort.k === 'avg' ? i.sum / (i.qty || 1) : i.sum)
  const items = [...raw].sort((a, b) => { const x = val(a), y = val(b); const c = x < y ? -1 : x > y ? 1 : 0; return sort.asc ? c : -c })
  const kgTotal = raw.reduce((s, i) => s + i.kg, 0)
  const th = (k: typeof sort.k, label: string, num = true) => (
    <th className={num ? 'num' : ''} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} onClick={() => setSort({ k, asc: sort.k === k ? !sort.asc : k === 'name' })}>
      {label}{sort.k === k ? (sort.asc ? ' ▲' : ' ▼') : ''}
    </th>
  )
  return (
    <div className="tbl-wrap">
      <table>
        <thead><tr>{th('name', t('item'), false)}{th('qty', t('qty'))}{th('kg', 'KG')}{th('avg', `Ø €/${t('unitShort')}`)}{th('sum', t('total'))}</tr></thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.name + i.last} className={cat && !i.cid ? 'no-cat-row' : ''}>
              <td>
                {pick && <input type="checkbox" style={{ width: 'auto', marginRight: 6 }} checked={pick.sel.has(i.key)} onChange={() => { const n = new Set(pick.sel); if (n.has(i.key)) n.delete(i.key); else n.add(i.key); pick.set(n) }} />}
                {i.name}{onRemove && <button className="ghost small" style={{ marginLeft: 6, padding: '0 8px' }} title={t('kgRemove')} onClick={() => onRemove(i)}>✕ {t('kgRemove')}</button>}
                <div className="small muted">{dmy(i.last)}{showSupplier && ` · ${[...i.suppliers].join(', ')}`}</div>
                {cat && (
                  <select className={`cat-sel${i.cid ? '' : ' cat-missing'}`} value={i.cid || ''} onChange={(e) => cat.onChange(i, e.target.value || null)}>
                    <option value="">— {t('category')} —</option>
                    {tops.map((tp) => (
                      <optgroup key={tp.id} label={catName(tp, cat.lang as 'vi' | 'de')}>
                        {cat.categories.filter((c) => c.parent_id === tp.id).sort((a, b) => a.sort - b.sort).map((c) => <option key={c.id} value={c.id}>{catName(c, cat.lang as 'vi' | 'de')}</option>)}
                      </optgroup>
                    ))}
                  </select>
                )}
              </td>
              <td className="num" style={{ whiteSpace: 'nowrap' }}>{qtyFmt(i.qty)}{i.unit && <span className="muted"> {i.unit}</span>}</td>
              <td className="num" style={{ whiteSpace: 'nowrap' }} title={i.kgN && i.kgN < i.n ? `${i.kgN}/${i.n}` : undefined}>{i.kgN ? <b>{qtyFmt(i.kg)}</b> : <span className="muted">—</span>}{i.kgN > 0 && i.kgN < i.n && <span className="muted">*</span>}</td>
              <td className="num" style={{ whiteSpace: 'nowrap' }}>{eur(i.sum / (i.qty || 1), false)}{i.unit && <span className="muted">/{i.unit}</span>}</td>
              <td className="num"><b>{eur(i.sum, false)}</b></td>
            </tr>
          ))}
        </tbody>
        {kgTotal > 0 && <tfoot><tr><td colSpan={2} className="small muted">KG: {t('total')}</td><td className="num"><b>{qtyFmt(kgTotal)}</b></td><td colSpan={2} /></tr></tfoot>}
      </table>
      {items.some((i) => i.kgN > 0 && i.kgN < i.n) && <div className="small muted" style={{ marginTop: 4 }}>* {t('kgPartial')}</div>}
    </div>
  )
}
