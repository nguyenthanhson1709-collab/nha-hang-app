// Thay đổi hợp đồng sửa từ bảng Lịch làm nhân viên (bảng nh_employee_changes, migration 066)
import { supabase } from './supabase'
import type { Employee } from './hr'

export type EmpField = 'daily_hours' | 'work_days' | 'weekly_hours' | 'gross_monthly' | 'hourly_wage' | 'vacation_year'
export type EmpChange = { id?: string; employee_id: string; field: EmpField; old_value: number | null; new_value: number | null; valid_from: string; created_at?: string }

export const FIELD_LABEL: Record<EmpField, [string, string]> = {
  daily_hours: ['Giờ / ngày', 'tägliche Arbeitszeit'], work_days: ['Ngày / tuần', 'Arbeitstage pro Woche'], weekly_hours: ['Giờ / tuần', 'Wochenstunden'],
  gross_monthly: ['Lương tháng', 'Monatsentgelt'], hourly_wage: ['Lương giờ', 'Stundenlohn'], vacation_year: ['Phép năm', 'Jahresurlaub'],
}
export const isMoney = (f: EmpField) => f === 'gross_monthly' || f === 'hourly_wage'

export async function loadChanges(rid: string, eid?: string): Promise<EmpChange[]> {
  let q = supabase.from('nh_employee_changes').select('*').eq('restaurant_id', rid).order('valid_from').limit(5000)
  if (eid) q = q.eq('employee_id', eid)
  const { data, error } = await q
  if (error) return []   // bảng chưa có (chưa chạy migration 066): coi như chưa có thay đổi
  return (data || []).map((c) => ({ ...c, old_value: c.old_value == null ? null : Number(c.old_value), new_value: c.new_value == null ? null : Number(c.new_value) })) as EmpChange[]
}

/** Hồ sơ như vào tháng ym: trường nào có thay đổi bắt đầu SAU tháng này thì lấy giá trị cũ của thay đổi sớm nhất đó */
export function asOfMonth<T extends Employee & { id: string }>(e: T, ym: string, changes: EmpChange[]): T {
  const start = `${ym}-01`
  const out = { ...e } as Record<string, unknown>
  const later = changes.filter((c) => c.employee_id === e.id && c.valid_from > start).sort((a, b) => a.valid_from.localeCompare(b.valid_from))
  const done = new Set<string>()
  for (const c of later) if (!done.has(c.field)) { out[c.field] = c.old_value; done.add(c.field) }
  return out as T
}
