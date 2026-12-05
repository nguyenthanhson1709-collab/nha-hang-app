// Nhập bao nhiêu → bán được bao nhiêu suất (người dùng yêu cầu 05.12.2026):
// lượng mua theo dòng hàng hoá đơn đã nối với nguyên liệu, chia cho lượng mỗi suất trong thành phần từng món.
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Spinner } from '../../components/ui'
import { MonthBar } from '../../components/MonthBar'
import { docsInRange } from '../../lib/data'
import { monthRange, thisMonth } from '../../lib/format'
import type { Doc } from '../../lib/supabase'
import { BASE_PRICE_LABEL, fmtEur, fmtQty, ingPerPortion, lineMatches, type BaseUnit } from '../rc'
import { useRc } from '../api'
import { RcShell, useL, useRcPerm } from '../ui'

const big = (q: number, u: BaseUnit, L: (a: string, b: string) => string) =>
  u === 'pcs' ? `${fmtQty(q)} ${L('cái', 'Stk.')}` : q >= 1000 ? `${fmtQty(q / 1000)} ${u === 'g' ? 'kg' : 'l'}` : `${fmtQty(q)} ${u}`

export default function Usage() {
  const { rid } = useParams()
  const L = useL()
  const perm = useRcPerm()
  const { s, err } = useRc()
  const [period, setPeriod] = useState(thisMonth())
  const [docs, setDocs] = useState<Doc[] | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    setDocs(null)
    const { from, to } = monthRange(period)
    docsInRange(rid!, from, to).then(setDocs).catch(() => setDocs([]))
  }, [rid, period])

  const data = useMemo(() => {
    if (!s || !docs) return null
    const lines = docs.filter((d) => d.kind === 'purchase' && !d.is_credit).flatMap((d) => (d.nh_document_lines || []).map((l) => ({ l, d })))
    const dishes = s.list.filter((r) => r.kind === 'dish' && r.status !== 'stopped' && (!r.restaurant_ids.length || r.restaurant_ids.includes(rid!)))
    const per = new Map(dishes.map((r) => [r.id, ingPerPortion(r, s)]))
    const rows = s.ingList.map((i) => {
      const hits = i.match_name && i.pack_size ? lines.filter(({ l, d }) => lineMatches(i, l.name, d.supplier)) : []
      const bought = hits.reduce((a, { l }) => a + (Number(l.qty) || 1) * Number(i.pack_size), 0)
      const spent = hits.reduce((a, { l }) => a + Number(l.total || 0), 0)
      const uses = dishes.flatMap((r) => { const q = per.get(r.id)?.get(i.id); return q ? [{ r, q, n: bought / q }] : [] }).sort((a, b) => b.q - a.q)
      return { i, bought, spent, n: hits.length, uses }
    }).filter((x) => x.uses.length || x.n)
      .sort((a, b) => b.spent - a.spent || a.i.name.localeCompare(b.i.name))
    return { rows, noLink: rows.filter((x) => x.uses.length && (!x.i.match_name || !x.i.pack_size)).length }
  }, [s, docs, rid])

  if (err) return <RcShell><div className="err-box">{err}</div></RcShell>
  if (!perm.manager) return <RcShell><p className="muted">{L('Chỉ chủ và người phụ trách xem được.', 'Nur für Inhaber und Leitung.')}</p></RcShell>

  return (
    <RcShell>
      <MonthBar value={period} onChange={setPeriod} />
      <p className="muted small">{L('Lượng nhập lấy từ dòng hàng trên hoá đơn đã nối với nguyên liệu. Số suất = lượng nhập ÷ lượng dùng cho 1 suất (đã tính hao hụt sơ chế), nếu chỉ dùng cho món đó.',
        'Einkaufsmenge aus den mit Zutaten verknüpften Rechnungspositionen. Portionen = Einkauf ÷ Menge pro Portion (inkl. Schwund), wenn nur für dieses Gericht verwendet.')}</p>
      {!data ? <Spinner /> : <>
        {data.noLink > 0 && <div className="rc-warn">⚠ {L(`${data.noLink} nguyên liệu dùng trong món nhưng chưa nối với hoá đơn (hoặc thiếu "1 đơn vị hoá đơn = ? g"), nên chưa biết lượng nhập.`, `${data.noLink} Zutaten sind noch nicht mit Rechnungen verknüpft (oder ohne Packungsgröße).`)} <Link to={`/r/${rid}/rc/ing`}>{L('Nối ở Nguyên liệu & giá →', 'Unter Zutaten & Preise verknüpfen →')}</Link></div>}
        {!data.rows.length && <div className="rc-empty"><p>{L('Chưa có món nào có thành phần.', 'Noch keine Gerichte mit Zutaten.')}</p><p className="muted small">{L('Mở từng món → Sửa → thêm nguyên liệu và lượng cho 1 suất.', 'Gericht öffnen → Bearbeiten → Zutaten und Menge pro Portion eintragen.')}</p></div>}
        <div className="rc-use">
          {data.rows.map(({ i, bought, spent, n, uses }) => {
            const linked = !!(i.match_name && i.pack_size)
            return (
              <div key={i.id} className="card rc-use-row">
                <button className="rc-use-h" onClick={() => setOpen(open === i.id ? null : i.id)}>
                  <span className="grow"><b>{L(i.name, i.name_de || i.name)}</b><br />
                    <span className="small muted">{linked ? `${n} ${L('dòng hoá đơn', 'Rechnungspositionen')} · ${fmtEur(spent)}` : L('chưa nối hoá đơn', 'nicht verknüpft')} · {uses.length} {L('món', 'Gerichte')}</span></span>
                  <span className="rc-use-q">{linked ? big(bought, i.unit, L) : '—'}</span>
                </button>
                {open === i.id && (
                  <table className="rc-use-t">
                    <thead><tr><th>{L('Món', 'Gericht')}</th><th>{L('1 suất', '1 Portion')}</th><th>{L('Đủ cho', 'Reicht für')}</th></tr></thead>
                    <tbody>{uses.map(({ r, q, n: k }) => (
                      <tr key={r.id}><td><Link to={`/r/${rid}/rc/${r.id}`}>{r.number ? `${r.number} · ` : ''}{L(r.name, r.name_de || r.name)}</Link></td>
                        <td className="num">{big(q, i.unit, L)}</td>
                        <td className="num"><b>{linked && bought ? `${Math.floor(k).toLocaleString('de-DE')} ${L('suất', 'Port.')}` : '—'}</b></td></tr>
                    ))}</tbody>
                  </table>
                )}
                {open !== i.id && uses.length > 0 && linked && bought > 0 && (
                  <div className="small rc-use-sum">{uses.slice(0, 3).map(({ r, n: k }) => `${L(r.name, r.name_de || r.name)}: ${Math.floor(k).toLocaleString('de-DE')}`).join(' · ')}{uses.length > 3 ? ' …' : ''}</div>
                )}
                {open === i.id && linked && <div className="small muted" style={{ marginTop: 6 }}>{L('Giá', 'Preis')}: {fmtEur(i.price)} {L(BASE_PRICE_LABEL[i.unit].vi, BASE_PRICE_LABEL[i.unit].de)} · {L('Nối', 'Verknüpft')}: „{i.match_name}" · 1 {L('đơn vị hoá đơn', 'Rechnungseinheit')} = {big(Number(i.pack_size), i.unit, L)}</div>}
              </div>
            )
          })}
        </div>
      </>}
    </RcShell>
  )
}
