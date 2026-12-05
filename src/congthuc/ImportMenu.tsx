// Tạo danh sách món từ thực đơn trong "Viết hoá đơn" (nh_inv_articles), để chỉ còn điền thành phần (người dùng yêu cầu 05.12.2026)
import { useEffect, useMemo, useState } from 'react'
import { supabase, errMsg } from '../lib/supabase'
import { Sheet, toast } from '../components/ui'
import { fmtEur, type Recipe } from './rc'
import { useL } from './ui'

interface Art { id: string; number: string; name: string; description: string; tax_rate: number; price_gross: number; archived: boolean }
const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

export function ImportMenu({ rid, existing, onDone, onClose }: { rid: string; existing: Recipe[]; onDone: () => void; onClose: () => void }) {
  const L = useL()
  const [arts, setArts] = useState<Art[] | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const have = useMemo(() => new Set(existing.flatMap((r) => [key(r.name), r.number ? `#${key(r.number)}` : ''])), [existing])
  const isHave = (a: Art) => have.has(key(a.name)) || (!!a.number && have.has(`#${key(a.number)}`))

  useEffect(() => {
    supabase.from('nh_inv_articles').select('id, number, name, description, tax_rate, price_gross, archived').eq('restaurant_id', rid).eq('archived', false).order('number').order('name').limit(5000)
      .then(({ data, error }) => {
        if (error) { toast(errMsg(error)); setArts([]); return }
        const list = ((data || []) as Art[]).map((a) => ({ ...a, tax_rate: Number(a.tax_rate), price_gross: Number(a.price_gross) }))
        list.sort((a, b) => a.number.localeCompare(b.number, 'de', { numeric: true }) || a.name.localeCompare(b.name, 'de'))
        setArts(list)
        setSel(new Set(list.filter((a) => !isHave(a) && a.price_gross > 0).map((a) => a.id)))
      })
  }, [rid]) // eslint-disable-line

  async function run() {
    const pick = (arts || []).filter((a) => sel.has(a.id) && !isHave(a))
    if (!pick.length) return
    setBusy(true)
    const rows = pick.map((a, i) => ({
      kind: 'dish', number: a.number || null, name: a.name.trim(), description: a.description || null, status: 'active',
      restaurant_ids: [rid], portions: 1, sell_price: a.price_gross || null, sell_rate: a.tax_rate, sort: i,
    }))
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await supabase.from('nh_rc_recipes').insert(rows.slice(i, i + 200))
      if (error) { toast(errMsg(error)); setBusy(false); return }
    }
    toast(L(`Đã tạo ${rows.length} món`, `${rows.length} Gerichte angelegt`))
    setBusy(false); onDone()
  }

  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const fresh = (arts || []).filter((a) => !isHave(a))
  return (
    <Sheet open onClose={onClose} title={L('Nhập món từ Viết hoá đơn', 'Gerichte aus Rechnungsartikeln')}>
      {!arts ? <p className="muted">…</p> : !arts.length ? <p className="muted">{L('Chưa có món nào trong Viết hoá đơn → Món & dịch vụ.', 'Keine Artikel unter Rechnungen → Artikel.')}</p> : <>
        <p className="small muted">{L('Bỏ chọn đồ uống hoặc dịch vụ không cần tính giá vốn. Món đã có (cùng tên hoặc số) được bỏ qua. Giá bán và % thuế lấy theo thực đơn.',
          'Getränke oder Leistungen ohne Wareneinsatz abwählen. Vorhandene Gerichte (gleicher Name/Nr.) werden übersprungen.')}</p>
        <div className="row wrap" style={{ gap: 6, marginBottom: 8 }}>
          <button className="small" onClick={() => setSel(new Set(fresh.map((a) => a.id)))}>{L('Chọn tất cả', 'Alle')}</button>
          <button className="small" onClick={() => setSel(new Set())}>{L('Bỏ chọn', 'Keine')}</button>
          <span className="small muted" style={{ alignSelf: 'center' }}>{sel.size}/{fresh.length}</span>
        </div>
        <div style={{ maxHeight: '55vh', overflowY: 'auto', marginBottom: 10 }}>
          {arts.map((a) => {
            const h = isHave(a)
            return (
              <label key={a.id} className="row" style={{ gap: 8, padding: '6px 2px', borderBottom: '1px solid var(--line)', opacity: h ? 0.5 : 1 }}>
                <input type="checkbox" disabled={h} checked={!h && sel.has(a.id)} onChange={() => toggle(a.id)} />
                <span className="grow">{a.number && <span className="muted">{a.number} · </span>}{a.name}{h && <span className="small muted"> · {L('đã có', 'vorhanden')}</span>}</span>
                <span className="small muted">{a.tax_rate} %</span>
                <span className="num">{fmtEur(a.price_gross)}</span>
              </label>
            )
          })}
        </div>
        <button className="primary block" disabled={busy || !sel.size} onClick={run}>{busy ? '…' : L(`Tạo ${sel.size} món`, `${sel.size} Gerichte anlegen`)}</button>
      </>}
    </Sheet>
  )
}
