// Việc đọc file chạy ở nền (Scan, Tải dữ liệu lên, Tải Z-Bon): đếm chung để thanh báo trên mọi trang biết
// app còn đang đọc hay đã xong (người dùng yêu cầu 05.12.2026). Chi tiết từng file (lưu / trùng / lỗi) được giữ lại
// đến khi bấm ✕, kể cả khi tải lại trang, để không bị "trôi mất" như thông báo nhỏ.
import { useEffect, useState } from 'react'

export type JobItem = { ok: boolean; text: string }
const KEY = 'nh-jobs-last'
const load = (): { notes: string[]; items: JobItem[]; at: string } | null => {
  try { const x = JSON.parse(localStorage.getItem(KEY) || 'null'); return x && Array.isArray(x.items) ? x : null } catch { return null }
}
const saved = load()
export const jobs = { n: 0, text: '', notes: saved?.notes || [] as string[], items: saved?.items || [] as JobItem[], at: saved?.at || '', done: !!saved, subs: new Set<() => void>() }
const emit = () => jobs.subs.forEach((f) => f())
const persist = () => { try { localStorage.setItem(KEY, JSON.stringify({ notes: jobs.notes, items: jobs.items.slice(-500), at: jobs.at })) } catch { /* bỏ qua */ } }

export function jobStart() {
  if (!jobs.n) { jobs.notes = []; jobs.items = []; jobs.done = false; jobs.at = new Date().toISOString() }
  jobs.n++; emit()
}
export function jobText(s: string) { if (jobs.n) { jobs.text = s; emit() } }
/** Ghi kết quả một lượt, hiện trong thanh "Đã đọc xong" */
export function jobNote(s: string) { jobs.notes.push(s); persist(); emit() }
/** Ghi chi tiết một file / một hoá đơn: ok = đã lưu, false = không lưu (kèm lý do) */
export function jobItem(ok: boolean, text: string) { jobs.items.push({ ok, text }); persist(); emit() }
export function jobEnd() {
  jobs.n = Math.max(0, jobs.n - 1)
  if (!jobs.n) { jobs.text = ''; jobs.done = true; persist() }
  emit()
}
export function jobDismiss() { jobs.done = false; jobs.notes = []; jobs.items = []; try { localStorage.removeItem(KEY) } catch { /* bỏ qua */ } emit() }

export function useJobs() {
  const [, set] = useState(0)
  useEffect(() => { const f = () => set((x) => x + 1); jobs.subs.add(f); return () => { jobs.subs.delete(f) } }, [])
  return jobs
}

if (typeof window !== 'undefined') window.addEventListener('beforeunload', (e) => { if (jobs.n > 0) { e.preventDefault(); e.returnValue = '' } })
