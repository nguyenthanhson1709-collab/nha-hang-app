import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Spinner, toast } from '../../components/ui'
import { costPct, fmtEur, fmtPct, recipeAllergens, recipeCost, type Recipe, type Status } from '../rc'
import { refreshPrices, usePhotoUrls, useRc } from '../api'
import { AllergenChips, RcShell, StatusBadge, useL, useRcPerm } from '../ui'
import { ImportMenu } from '../ImportMenu'

export default function Recipes() {
  const { rid } = useParams()
  const L = useL()
  const nav = useNavigate()
  const { s, err, reload } = useRc()
  const perm = useRcPerm()
  const [sp, setSp] = useSearchParams()
  const concept = sp.get('c') || ''
  const [q, setQ] = useState('')
  const [st, setSt] = useState<Status | 'all'>('all')
  const [kind, setKind] = useState<'dish' | 'base'>(sp.get('k') === 'base' ? 'base' : 'dish')
  const [chain, setChain] = useState(false)
  const [imp, setImp] = useState(false)
  // Dạng hiển thị: thẻ ảnh hoặc danh sách (người dùng yêu cầu 05.12.2026), nhớ trên máy
  const [view, setView0] = useState<'grid' | 'list'>(() => { try { return localStorage.getItem('rc-view') === 'list' ? 'list' : 'grid' } catch { return 'grid' } })
  const setView = (v: 'grid' | 'list') => { setView0(v); try { localStorage.setItem('rc-view', v) } catch { /* bỏ qua */ } }
  const [sort, setSort] = useState<{ k: 'no' | 'name' | 'price' | 'cost' | 'pct' | 'ing'; asc: boolean }>({ k: 'no', asc: true })
  const showCost = perm.manager

  // Mở trang: cập nhật giá nguyên liệu từ hoá đơn mới nhất
  useEffect(() => {
    if (!perm.anyManager) return
    refreshPrices().then((n) => { if (n) { reload(); toast(L(`Đã cập nhật giá ${n} nguyên liệu từ hoá đơn`, `${n} Zutatenpreise aus Rechnungen aktualisiert`)) } }).catch(() => { /* bỏ qua */ })
  }, [perm.anyManager]) // eslint-disable-line

  const rows = useMemo(() => {
    if (!s) return []
    const t = q.trim().toLowerCase()
    return s.list
      .filter((r) => r.kind === kind)
      .filter((r) => chain || !r.restaurant_ids.length || r.restaurant_ids.includes(rid!))
      .filter((r) => !concept || r.concept_id === concept)
      .filter((r) => st === 'all' || r.status === st)
      .filter((r) => !t || `${r.number || ''} ${r.name} ${r.name_de || ''}`.toLowerCase().includes(t))
      .map((r) => {
        const c = recipeCost(r, s)
        return { r, c, pct: costPct(r, c.perPortion), al: recipeAllergens(r, s) }
      })
  }, [s, q, st, kind, chain, concept, rid])

  const photos = usePhotoUrls(rows.map((x) => x.r.photo))
  const conceptName = s?.concepts.find((c) => c.id === concept)?.name

  if (err) return <RcShell><div className="err-box">{err}</div></RcShell>
  if (!s) return <RcShell><Spinner /></RcShell>

  const warnN = rows.filter((x) => x.c.rising.length || (x.pct != null && x.pct > x.r.target_pct)).length

  return (
    <RcShell>
      {imp && <ImportMenu rid={rid!} existing={s.list} onClose={() => setImp(false)} onDone={() => { setImp(false); reload() }} />}
      <div className="rc-toolbar">
        <input className="grow" placeholder={L('Tìm món…', 'Gericht suchen…')} value={q} onChange={(e) => setQ(e.target.value)} />
        {perm.manager && kind === 'dish' && <button onClick={() => setImp(true)}>⬇ {L('Nhập món từ thực đơn', 'Aus Speisekarte')}</button>}
        {perm.anyManager && <button className="primary" onClick={() => nav(`/r/${rid}/rc/new${kind === 'base' ? '?k=base' : ''}${concept ? `${kind === 'base' ? '&' : '?'}c=${concept}` : ''}`)}>+ {kind === 'base' ? L('Công thức nền', 'Grundrezept') : L('Món mới', 'Neues Gericht')}</button>}
      </div>
      <div className="rc-chips">
        <button className={kind === 'dish' ? 'sel' : ''} onClick={() => setKind('dish')}>{L('Món ăn', 'Gerichte')}</button>
        <button className={kind === 'base' ? 'sel' : ''} onClick={() => setKind('base')} title={L('Sốt, nước dùng… dùng trong nhiều món', 'Saucen, Brühen… für mehrere Gerichte')}>{L('Công thức nền', 'Grundrezepte')}</button>
        <span className="rc-sep" />
        {(['all', 'active', 'testing', 'stopped'] as const).map((x) => (
          <button key={x} className={st === x ? 'sel' : ''} onClick={() => setSt(x)}>
            {x === 'all' ? L('Mọi trạng thái', 'Alle') : x === 'active' ? L('Đang bán', 'Im Verkauf') : x === 'testing' ? L('Thử nghiệm', 'Test') : L('Ngừng', 'Eingestellt')}
          </button>
        ))}
        {perm.owner && <button className={chain ? 'sel' : ''} onClick={() => setChain(!chain)}>{L('Cả chuỗi quán', 'Alle Filialen')}</button>}
      </div>
      {concept && (
        <div className="rc-filter">
          Concept: <b>{conceptName || '…'}</b>
          <button className="ghost small" onClick={() => { sp.delete('c'); setSp(sp) }}>✕</button>
        </div>
      )}
      {showCost && warnN > 0 && (
        <div className="rc-warn">⚠ {L(`${warnN} món cần xem lại: giá nguyên liệu tăng hoặc giá vốn vượt mục tiêu.`, `${warnN} Gerichte prüfen: Zutatenpreise gestiegen oder Wareneinsatz über Ziel.`)}</div>
      )}
      <div className="rc-viewbar">
        <p className="muted small">{rows.length} {kind === 'base' ? L('công thức nền', 'Grundrezepte') : L('món', 'Gerichte')}</p>
        <div className="rc-view-sw" role="group">
          <button className={view === 'grid' ? 'sel' : ''} onClick={() => setView('grid')} title={L('Dạng thẻ', 'Kacheln')}>▦</button>
          <button className={view === 'list' ? 'sel' : ''} onClick={() => setView('list')} title={L('Dạng danh sách', 'Liste')}>☰</button>
        </div>
      </div>

      {view === 'list' && (() => {
        const v = (x: (typeof rows)[number]) => sort.k === 'no' ? 0 : sort.k === 'name' ? 0 : sort.k === 'price' ? Number(x.r.sell_price ?? -1)
          : sort.k === 'cost' ? (x.r.kind === 'base' ? x.c.total : x.c.perPortion) : sort.k === 'pct' ? (x.pct ?? -1) : (s.items.get(x.r.id) || []).length
        const list = [...rows].sort((a, b) => {
          const c = sort.k === 'no' ? (a.r.number || '\uffff').localeCompare(b.r.number || '\uffff', 'de', { numeric: true }) || a.r.name.localeCompare(b.r.name, 'de')
            : sort.k === 'name' ? a.r.name.localeCompare(b.r.name, 'de') : v(a) - v(b)
          return sort.asc ? c : -c
        })
        const H = ({ k, children, num }: { k: typeof sort.k; children: React.ReactNode; num?: boolean }) => (
          <th className={num ? 'num' : ''}><button className={`rc-sort${sort.k === k ? ' on' : ''}`} onClick={() => setSort(sort.k === k ? { k, asc: !sort.asc } : { k, asc: k === 'no' || k === 'name' })}>{children}{sort.k === k ? (sort.asc ? ' ▲' : ' ▼') : ''}</button></th>
        )
        return (
          <div className="rc-list-wrap">
            <table className="rc-list">
              <thead><tr>
                <H k="no">{L('Số', 'Nr.')}</H><H k="name">{L('Tên món', 'Gericht')}</H>
                {kind === 'dish' && <H k="price" num>{L('Giá bán', 'VK')}</H>}
                {showCost && <><H k="cost" num>{kind === 'base' ? L('Cả mẻ', 'Charge') : L('Giá vốn', 'WE')}</H>{kind === 'dish' && <H k="pct" num>%</H>}<H k="ing" num>{L('Thành phần', 'Zutaten')}</H></>}
              </tr></thead>
              <tbody>{list.map(({ r, c, pct }) => {
                const n = (s.items.get(r.id) || []).length
                return (
                  <tr key={r.id} onClick={() => nav(`/r/${rid}/rc/${r.id}`)}>
                    <td className="muted">{r.number || '—'}</td>
                    <td><b>{L(r.name, r.name_de || r.name)}</b>{r.status !== 'active' && <> <StatusBadge s={r.status} /></>}
                      {showCost && c.rising.length > 0 && <span className="rc-tag warn">↑ {c.rising.slice(0, 2).join(', ')}</span>}</td>
                    {kind === 'dish' && <td className="num">{r.sell_price != null ? fmtEur(r.sell_price) : '—'}</td>}
                    {showCost && <>
                      <td className="num">{n ? fmtEur(r.kind === 'base' ? c.total : c.perPortion) : '—'}{n > 0 && c.missing.length > 0 && <div className="small muted">{L('thiếu giá', 'Preis fehlt')}: {c.missing.length}</div>}</td>
                      {kind === 'dish' && <td className="num">{n && pct != null ? <span className={`rc-pct ${pct > r.target_pct ? 'bad' : 'good'}`}>{fmtPct(pct)}</span> : '—'}</td>}
                      <td className="num">{n ? n : <span className="muted">{L('chưa có', 'keine')}</span>}</td>
                    </>}
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        )
      })()}

      {view === 'grid' && <div className="rc-grid">
        {rows.map(({ r, c, pct, al }) => (
          <Link key={r.id} to={`/r/${rid}/rc/${r.id}`} className="rc-card">
            <div className="rc-card-img">
              {r.photo && photos[r.photo] ? <img src={photos[r.photo]} alt="" loading="lazy" /> : <span className="rc-noimg">{initials(r)}</span>}
              <StatusBadge s={r.status} />
            </div>
            <div className="rc-card-b">
              <div className="rc-card-t">{r.number && <span className="muted">{r.number} · </span>}{L(r.name, r.name_de || r.name)}</div>
              {r.kind === 'dish' && r.sell_price != null && <div className="small muted">{L('Giá bán', 'VK')} {fmtEur(r.sell_price)}</div>}
              {showCost && !(s.items.get(r.id) || []).length && <div className="small muted">{L('Chưa có nguyên liệu', 'Noch keine Zutaten')}</div>}
              {showCost && (s.items.get(r.id) || []).length > 0 && (
                <div className="rc-card-cost">
                  <span>{r.kind === 'base' ? L('Cả mẻ', 'Charge') : L('Giá vốn', 'WE')} <b>{fmtEur(r.kind === 'base' ? c.total : c.perPortion)}</b></span>
                  {pct != null && <span className={`rc-pct ${pct > r.target_pct ? 'bad' : 'good'}`}>{fmtPct(pct)}</span>}
                </div>
              )}
              {showCost && (c.rising.length > 0 || c.missing.length > 0) && (
                <div className="small">
                  {c.rising.length > 0 && <span className="rc-tag warn">↑ {c.rising.slice(0, 2).join(', ')}</span>}
                  {c.missing.length > 0 && <span className="rc-tag">{L('thiếu giá', 'Preis fehlt')}: {c.missing.length}</span>}
                </div>
              )}
              <AllergenChips codes={al} />
            </div>
          </Link>
        ))}
      </div>}
      {!rows.length && (
        <div className="rc-empty">
          <p>{L('Chưa có món nào.', 'Noch keine Gerichte.')}</p>
          {perm.manager && kind === 'dish' && <button className="primary" style={{ marginBottom: 8 }} onClick={() => setImp(true)}>⬇ {L('Nhập món từ thực đơn (Viết hoá đơn)', 'Gerichte aus Speisekarte übernehmen')}</button>}
          {perm.anyManager && <p className="muted small">{L('Bắt đầu bằng "Nguyên liệu & giá" (nối với hoá đơn đã scan để tự tính giá vốn), rồi tạo món.', 'Beginnen Sie mit „Zutaten & Preise" (mit gescannten Rechnungen verknüpfen), dann Gerichte anlegen.')}</p>}
        </div>
      )}
    </RcShell>
  )
}

export const initials = (r: Recipe) => r.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')
