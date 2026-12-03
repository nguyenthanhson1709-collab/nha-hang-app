// Trang ký từ xa (#/ky/<token>): nhân viên mở link riêng, không cần đăng nhập, ký một lần.
// Chữ ký lưu qua RPC nh_sign_submit (migration 055) vào hồ sơ nhân viên.
import { useEffect, useState } from 'react'
import { supabase, errMsg } from '../lib/supabase'
import { useLang } from '../lib/i18n'
import { SignaturePad } from '../components/SignaturePad'

const toDataUrl = (b: Blob) => new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(b) })

export default function SignRemote({ token }: { token: string }) {
  const { lang, setLang } = useLang()
  const vi = lang === 'vi'
  const T = (a: string, b: string) => (vi ? a : b)
  const [info, setInfo] = useState<{ first_name: string; last_name: string; restaurant: string } | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    supabase.rpc('nh_sign_info', { p_token: token }).then(({ data, error }) => {
      if (error) { setErr(errMsg(error)); setInfo(null); return }
      setInfo(((data || []) as { first_name: string; last_name: string; restaurant: string }[])[0] || null)
    })
  }, [token])

  async function save(png: Blob) {
    setBusy(true); setErr('')
    try {
      const { data, error } = await supabase.rpc('nh_sign_submit', { p_token: token, p_png: await toDataUrl(png) })
      if (error) throw error
      if (data) setDone(true); else setInfo(null)
    } catch (x) { setErr(errMsg(x)) }
    setBusy(false)
  }

  return (
    <div className="center">
      <div className="card" style={{ width: '100%', maxWidth: 560 }}>
        <div className="row between" style={{ alignItems: 'center', marginBottom: 8 }}>
          <b>{info?.restaurant || ''}</b>
          <div className="seg" style={{ flex: 'none' }}>
            <button className={vi ? 'sel' : ''} style={{ minWidth: 44 }} onClick={() => setLang('vi')}>VI</button>
            <button className={!vi ? 'sel' : ''} style={{ minWidth: 44 }} onClick={() => setLang('de')}>DE</button>
          </div>
        </div>
        {info === undefined ? <p className="muted">…</p>
          : done ? <p>✓ {T('Đã lưu chữ ký. Cảm ơn bạn! Bạn có thể đóng trang này.', 'Unterschrift gespeichert. Vielen Dank! Du kannst diese Seite schließen.')}</p>
          : !info ? <p>{T('Link này không còn hiệu lực (đã ký rồi hoặc đã hết hạn). Hãy hỏi quản lý để lấy link mới.', 'Dieser Link ist nicht mehr gültig (bereits unterschrieben oder abgelaufen). Bitte frage nach einem neuen Link.')}</p>
          : <>
            <h3 style={{ marginTop: 0 }}>{T('Chữ ký điện tử', 'Elektronische Unterschrift')}: {[info.first_name, info.last_name].filter(Boolean).join(' ')}</h3>
            <p className="small muted">{T('Chữ ký này được dùng cho bảng Trinkgeld và phiếu chi tiền của bạn.', 'Diese Unterschrift wird für deine Trinkgeld-Abrechnung und Auszahlungsbelege verwendet.')}</p>
            <SignaturePad vi={vi} busy={busy} onSave={save} />
          </>}
        {err && <p className="small" style={{ color: 'var(--danger, #c33)' }}>{err}</p>}
      </div>
    </div>
  )
}
