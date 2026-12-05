import { jobDismiss, useJobs } from '../lib/jobs'
import { useLang } from '../lib/i18n'

/** Thanh báo cố định trên mọi trang: đang đọc file (x/y) hoặc đã đọc xong + kết quả */
export function JobBar() {
  const j = useJobs()
  const { lang } = useLang()
  const T = (vi: string, de: string) => (lang === 'de' ? de : vi)
  if (j.n > 0) return (
    <div className="jobbar run" role="status">
      <span className="spinner" />
      <span><b>{T('Đang đọc file', 'Dateien werden gelesen')}{j.text ? ` · ${j.text}` : '…'}</b><br />
        <span className="small">{j.n > 1 ? T(`${j.n} lượt tải lên · `, `${j.n} Uploads · `) : ''}{T('Đừng đóng trang. Chuyển trang khác trong app vẫn được.', 'Seite nicht schließen. Andere Seiten der App gehen.')}</span></span>
    </div>
  )
  if (!j.done) return null
  return (
    <div className="jobbar ok" role="status">
      <span className="jb-ic">✓</span>
      <span><b>{T('Đã đọc xong tất cả file', 'Alle Dateien gelesen')}</b>{j.notes.length > 0 && <><br /><span className="small">{j.notes.join(' · ')}</span></>}</span>
      <button className="ghost small" onClick={jobDismiss} aria-label="OK">✕</button>
    </div>
  )
}
