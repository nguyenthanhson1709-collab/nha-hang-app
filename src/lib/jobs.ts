// Việc đọc file chạy ở nền (Scan, Tải dữ liệu lên, Tải Z-Bon): đếm chung để thanh báo trên mọi trang biết
// app còn đang đọc hay đã xong (người dùng yêu cầu 05.12.2026)
import { useEffect, useState } from 'react'

export const jobs = { n: 0, text: '', notes: [] as string[], done: false, subs: new Set<() => void>() }
const emit = () => jobs.subs.forEach((f) => f())

export function jobStart() {
  if (!jobs.n) { jobs.notes = []; jobs.done = false }
  jobs.n++; emit()
}
export function jobText(s: string) { if (jobs.n) { jobs.text = s; emit() } }
/** Ghi kết quả một lượt, hiện trong thanh "Đã đọc xong" */
export function jobNote(s: string) { jobs.notes.push(s); emit() }
export function jobEnd() {
  jobs.n = Math.max(0, jobs.n - 1)
  if (!jobs.n) { jobs.text = ''; jobs.done = true }
  emit()
}
export function jobDismiss() { jobs.done = false; jobs.notes = []; emit() }

export function useJobs() {
  const [, set] = useState(0)
  useEffect(() => { const f = () => set((x) => x + 1); jobs.subs.add(f); return () => { jobs.subs.delete(f) } }, [])
  return jobs
}

if (typeof window !== 'undefined') window.addEventListener('beforeunload', (e) => { if (jobs.n > 0) { e.preventDefault(); e.returnValue = '' } })
