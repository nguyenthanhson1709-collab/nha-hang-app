import { useState } from 'react'
import { jobDismiss, useJobs } from '../lib/jobs'
import { useLang } from '../lib/i18n'

/** Thanh báo cố định trên mọi trang: đang đọc file (x/y) hoặc đã đọc xong + kết quả, chi tiết file không lưu được */
export function JobBar() {
  const j = useJobs()
  const { lang } = useLang()
  const [open, setOpen] = useState(false)
  const T = (vi: string, de: string) => (lang === 'de' ? de : vi)
  const bad = j.items.filter((x) => !x.ok)
  if (j.n > 0) return (
    <div className="jobbar run" role="status">
      <span className="spinner" />
      <span><b>{T('Đang đọc file', 'Dateien werden gelesen')}{j.text ? ` · ${j.text}` : '…'}</b><br />
        <span className="small">{j.n > 1 ? T(`${j.n} lượt tải lên · `, `${j.n} Uploads · `) : ''}{bad.length ? `⚠ ${bad.length} ${T('không lưu', 'nicht gespeichert')} · ` : ''}{T('Đừng đóng trang. Chuyển trang khác trong app vẫn được.', 'Seite nicht schließen. Andere Seiten der App gehen.')}</span></span>
    </div>
  )
  if (!j.done) return null
  return (
    <div className={`jobbar ${bad.length ? 'warn' : 'ok'}`} role="status">
      <span className="jb-ic">{bad.length ? '⚠' : '✓'}</span>
      <span>
        <b>{T('Đã đọc xong tất cả file', 'Alle Dateien gelesen')}{bad.length ? ` · ${bad.length} ${T('không lưu', 'nicht gespeichert')}` : ''}</b>
        {j.notes.length > 0 && <><br /><span className="small">{j.notes.join(' · ')}</span></>}
        {j.items.length > 0 && <><br /><button className="link small" onClick={() => setOpen(!open)}>{open ? T('Ẩn chi tiết', 'Details ausblenden') : T(`Xem chi tiết (${j.items.length})`, `Details (${j.items.length})`)}</button></>}
        {open && (
          <div className="jb-list">
            {[...bad, ...j.items.filter((x) => x.ok)].map((x, i) => <div key={i} className={x.ok ? '' : 'bad'}>{x.ok ? '✓' : '✕'} {x.text}</div>)}
          </div>
        )}
      </span>
      <button className="ghost small" onClick={() => { setOpen(false); jobDismiss() }} aria-label="OK">✕</button>
    </div>
  )
}
