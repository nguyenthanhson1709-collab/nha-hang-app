// Ký tên trên màn hình (chuột, ngón tay, bút iPad). Kết quả: PNG nền trong suốt, nét mực xanh đen.
import { useEffect, useRef, useState } from 'react'

export function SignaturePad({ onSave, onCancel, vi, busy }: { onSave: (png: Blob) => void; onCancel?: () => void; vi: boolean; busy?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const last = useRef<[number, number] | null>(null)
  const [empty, setEmpty] = useState(true)

  useEffect(() => {
    const c = ref.current!
    const r = c.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr)
    const g = c.getContext('2d')!
    g.scale(dpr, dpr); g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#1F2A44'; g.lineWidth = 2.4
  }, [])

  const pos = (e: React.PointerEvent): [number, number] => { const r = ref.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] }
  const down = (e: React.PointerEvent) => {
    e.preventDefault(); ref.current!.setPointerCapture(e.pointerId)
    drawing.current = true; last.current = pos(e)
    const g = ref.current!.getContext('2d')!, [x, y] = last.current
    g.beginPath(); g.arc(x, y, 1.1, 0, Math.PI * 2); g.fillStyle = '#1F2A44'; g.fill()
    setEmpty(false)
  }
  const move = (e: React.PointerEvent) => {
    if (!drawing.current || !last.current) return
    const g = ref.current!.getContext('2d')!, p = pos(e)
    g.beginPath(); g.moveTo(...last.current); g.lineTo(...p); g.stroke(); last.current = p
  }
  const up = () => { drawing.current = false; last.current = null }
  const clear = () => { const c = ref.current!; c.getContext('2d')!.clearRect(0, 0, c.width, c.height); setEmpty(true) }
  const save = () => ref.current!.toBlob((b) => { if (b) onSave(b) }, 'image/png')

  return (
    <div>
      <canvas ref={ref} className="sig-pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={up} />
      <p className="small muted" style={{ margin: '4px 0 10px' }}>{vi ? 'Ký bằng chuột, ngón tay hoặc bút vào ô trắng.' : 'Mit Maus, Finger oder Stift im weißen Feld unterschreiben.'}</p>
      <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
        {onCancel && <button className="ghost" onClick={onCancel}>{vi ? 'Huỷ' : 'Abbrechen'}</button>}
        <button onClick={clear} disabled={empty}>{vi ? 'Xoá nét' : 'Löschen'}</button>
        <button className="primary" onClick={save} disabled={empty || busy}>{vi ? 'Lưu chữ ký' : 'Unterschrift speichern'}</button>
      </div>
    </div>
  )
}
