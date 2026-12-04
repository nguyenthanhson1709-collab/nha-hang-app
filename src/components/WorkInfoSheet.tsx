// Gửi thông tin công việc cho nhân viên qua WhatsApp: giờ/tuần, buổi/tuần, giờ/ngày, lương brutto…
// Tin nhắn soạn sẵn theo tiếng Việt hoặc tiếng Đức (đoán theo quốc tịch), chọn mục muốn gửi, sửa tay được.
// Mở chat WhatsApp với số trong hồ sơ qua wa.me (người dùng yêu cầu 04.12.2026). Chỉ Chủ/Phụ trách thấy (trang Nhân sự).
import { useEffect, useMemo, useState } from 'react'
import { EMP_TYPES, jobInfo, type Employee } from '../lib/hr'
import { dmy, eur } from '../lib/format'
import { Sheet, toast } from './ui'

type MsgLang = 'vi' | 'de'
type Key = 'type' | 'job' | 'days' | 'hpd' | 'week' | 'month' | 'gross' | 'hourly' | 'vacation' | 'entry'
const KEYS: Key[] = ['type', 'job', 'days', 'hpd', 'week', 'month', 'gross', 'hourly', 'vacation', 'entry']
/** Nhãn ô chọn trong giao diện [Việt, Đức] */
const LABELS: Record<Key, [string, string]> = {
  type: ['Loại hợp đồng', 'Beschäftigungsart'], job: ['Vị trí', 'Tätigkeit'],
  days: ['Số buổi / tuần', 'Arbeitstage / Woche'], hpd: ['Số giờ / ngày', 'Stunden / Tag'], week: ['Số giờ / tuần', 'Stunden / Woche'],
  month: ['Số giờ / tháng (ước tính)', 'Stunden / Monat (ca.)'], gross: ['Lương brutto / tháng', 'Bruttolohn / Monat'],
  hourly: ['Lương giờ (brutto)', 'Stundenlohn (brutto)'], vacation: ['Ngày phép / năm', 'Urlaubstage / Jahr'], entry: ['Ngày vào làm', 'Eintritt'],
}

/** Số theo kiểu Đức: 7,5 */
const num = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 2 })
const has = (n: number | null | undefined): n is number => n != null && !Number.isNaN(Number(n)) && Number(n) !== 0

/** Số điện thoại → dạng quốc tế cho wa.me (0176… → 49176…) */
export function waPhone(raw: string | null | undefined) {
  let ph = (raw || '').replace(/[^\d+]/g, '')
  if (ph.startsWith('+')) ph = ph.slice(1); else if (ph.startsWith('00')) ph = ph.slice(2); else if (ph.startsWith('0')) ph = `49${ph.slice(1)}`
  return ph
}

/** Giờ/tuần: lấy từ hồ sơ, nếu trống thì tính = buổi/tuần × giờ/ngày */
function weekHours(e: Employee) {
  if (has(e.weekly_hours)) return Number(e.weekly_hours)
  if (has(e.work_days) && has(e.daily_hours)) return Number(e.work_days) * Number(e.daily_hours)
  return null
}

function values(e: Employee, l: MsgLang): Partial<Record<Key, string>> {
  const vi = l === 'vi'
  const w = weekHours(e)
  const j = jobInfo(e.job_title)
  const v: Partial<Record<Key, string>> = {}
  if (e.employment_type) v.type = EMP_TYPES[e.employment_type][vi ? 0 : 1]
  if (e.job_title) v.job = j ? (vi ? j[1] : j[0]) : e.job_title
  if (has(e.work_days)) v.days = vi ? `${num(Number(e.work_days))} buổi` : `${num(Number(e.work_days))} Tage`
  if (has(e.daily_hours)) v.hpd = vi ? `${num(Number(e.daily_hours))} giờ` : `${num(Number(e.daily_hours))} Stunden`
  if (w != null) v.week = vi ? `${num(w)} giờ` : `${num(w)} Stunden`
  // Giờ/tháng theo cách tính thường dùng ở Đức: giờ/tuần × 13 / 3 (≈ 4,33 tuần)
  if (w != null) v.month = vi ? `khoảng ${num(Math.round(w * 13 / 3 * 10) / 10)} giờ` : `ca. ${num(Math.round(w * 13 / 3 * 10) / 10)} Stunden`
  if (has(e.gross_monthly)) v.gross = eur(Number(e.gross_monthly))
  if (has(e.hourly_wage)) v.hourly = eur(Number(e.hourly_wage))
  else if (has(e.gross_monthly) && w) v.hourly = `${vi ? 'khoảng' : 'ca.'} ${eur(Number(e.gross_monthly) / (w * 13 / 3))}`
  if (has(e.vacation_days)) v.vacation = vi ? `${num(Number(e.vacation_days))} ngày` : `${num(Number(e.vacation_days))} Tage`
  if (e.entry_date) v.entry = dmy(e.entry_date)
  return v
}

/** Nhãn trong tin nhắn (theo ngôn ngữ tin nhắn, không theo giao diện) */
const MSG_LABEL: Record<Key, [string, string]> = {
  type: ['Hợp đồng', 'Beschäftigung'], job: ['Vị trí', 'Tätigkeit'], days: ['Số buổi mỗi tuần', 'Arbeitstage pro Woche'],
  hpd: ['Số giờ mỗi ngày', 'Stunden pro Tag'], week: ['Số giờ mỗi tuần', 'Stunden pro Woche'], month: ['Số giờ mỗi tháng', 'Stunden pro Monat'],
  gross: ['Lương brutto mỗi tháng', 'Bruttolohn pro Monat'], hourly: ['Lương giờ (brutto)', 'Stundenlohn (brutto)'],
  vacation: ['Ngày phép mỗi năm', 'Urlaubstage pro Jahr'], entry: ['Ngày bắt đầu', 'Beginn'],
}

function compose(e: Employee, l: MsgLang, on: Set<Key>, company: string) {
  const vi = l === 'vi'
  const v = values(e, l)
  const name = (e.first_name || '').trim() || `${e.first_name} ${e.last_name}`.trim()
  const lines = KEYS.filter((k) => on.has(k) && v[k]).map((k) => `• ${MSG_LABEL[k][vi ? 0 : 1]}: ${v[k]}`)
  return [
    vi ? `Chào ${name},` : `Hallo ${name},`,
    '',
    vi ? `đây là thông tin công việc của bạn tại ${company}:` : `hier sind deine Arbeitsdaten bei ${company}:`,
    '',
    ...lines,
    '',
    vi ? 'Nếu có gì chưa đúng, bạn báo lại cho mình nhé.' : 'Wenn etwas nicht stimmt, sag bitte Bescheid.',
    vi ? `Cảm ơn bạn, ${company}` : `Viele Grüße, ${company}`,
  ].join('\n')
}

export function WorkInfoSheet({ emp, company, uiDe, onClose }: { emp: Employee | null; company: string; uiDe: boolean; onClose: () => void }) {
  const T = (vi: string, g: string) => (uiDe ? g : vi)
  const [lang, setLang] = useState<MsgLang>('de')
  const [on, setOn] = useState<Set<Key>>(new Set())
  const [text, setText] = useState('')
  const [edited, setEdited] = useState(false)

  const avail = useMemo(() => (emp ? values(emp, 'de') : {}), [emp])
  // Mở cho nhân viên mới: tiếng Việt nếu quốc tịch Việt Nam, chọn sẵn các mục chính đang có dữ liệu
  useEffect(() => {
    if (!emp) return
    setLang(/viet/i.test(emp.nationality || '') ? 'vi' : 'de')
    const def: Key[] = ['type', 'days', 'hpd', 'week', 'gross', 'hourly']
    setOn(new Set(def.filter((k) => avail[k])))
    setEdited(false)
  }, [emp?.id]) // eslint-disable-line
  useEffect(() => { if (emp && !edited) setText(compose(emp, lang, on, company)) }, [emp, lang, on, company, edited])

  if (!emp) return null
  const ph = waPhone(emp.phone)
  const toggle = (k: Key) => { const n = new Set(on); if (n.has(k)) n.delete(k); else n.add(k); setOn(n); setEdited(false) }
  const copy = async () => { try { await navigator.clipboard.writeText(text); toast(T('Đã chép tin nhắn', 'Nachricht kopiert')) } catch { toast(T('Không chép được', 'Kopieren fehlgeschlagen')) } }
  const empty = !Object.keys(avail).length

  return (
    <Sheet open onClose={onClose} title={T('Gửi thông tin qua WhatsApp', 'Infos per WhatsApp senden')}>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {`${emp.first_name} ${emp.last_name}`.trim()} · {emp.phone || T('chưa có số điện thoại', 'keine Telefonnummer')}
      </div>
      {empty && <div className="alert warn">{T('Hồ sơ chưa có giờ làm hay lương. Hãy điền ở mục Công việc / Lương trước.', 'In der Personalakte fehlen Arbeitszeit und Lohn.')}</div>}
      <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
        <span className="small muted">{T('Ngôn ngữ tin nhắn:', 'Sprache der Nachricht:')}</span>
        <button className={lang === 'vi' ? 'primary' : 'btn'} onClick={() => { setLang('vi'); setEdited(false) }}>Tiếng Việt</button>
        <button className={lang === 'de' ? 'primary' : 'btn'} onClick={() => { setLang('de'); setEdited(false) }}>Deutsch</button>
      </div>
      <div className="wi-keys">
        {KEYS.map((k) => (
          <label key={k} className={`wi-key${avail[k] ? '' : ' off'}`}>
            <input type="checkbox" checked={on.has(k)} disabled={!avail[k]} onChange={() => toggle(k)} />
            <span>{LABELS[k][uiDe ? 1 : 0]}</span>
            <b>{avail[k] ? values(emp, uiDe ? 'de' : 'vi')[k] : '—'}</b>
          </label>
        ))}
      </div>
      <label className="f" style={{ marginTop: 10 }}>
        <span>{T('Tin nhắn (sửa được trước khi gửi)', 'Nachricht (vor dem Senden änderbar)')}</span>
        <textarea rows={11} value={text} onChange={(ev) => { setText(ev.target.value); setEdited(true) }} />
      </label>
      {edited && <button className="ghost small" onClick={() => setEdited(false)}>{T('↺ Soạn lại tự động', '↺ Neu erstellen')}</button>}
      <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
        <a className={`btn primary wi-wa${ph ? '' : ' disabled'}`} href={ph ? `https://wa.me/${ph}?text=${encodeURIComponent(text)}` : undefined} target="_blank" rel="noreferrer"
          onClick={(ev) => { if (!ph) { ev.preventDefault(); toast(T('Hồ sơ chưa có số điện thoại', 'Keine Telefonnummer in der Personalakte')) } }}>
          WhatsApp
        </a>
        <button className="btn" onClick={copy}>{T('Chép tin nhắn', 'Kopieren')}</button>
        {'share' in navigator && <button className="btn" onClick={() => navigator.share({ text }).catch(() => {})}>{T('Chia sẻ', 'Teilen')}</button>}
      </div>
      {!ph && <p className="small muted" style={{ marginBottom: 0 }}>{T('Chưa có số điện thoại: bấm Chép rồi dán vào WhatsApp, hoặc thêm số trong hồ sơ.', 'Ohne Telefonnummer: Kopieren und in WhatsApp einfügen.')}</p>}
    </Sheet>
  )
}
