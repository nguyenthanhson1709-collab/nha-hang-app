import type { ZBon } from './supabase'

type ZNums = Pick<ZBon, 'net7' | 'tax7' | 'gross7' | 'net19' | 'tax19' | 'gross19' | 'total' | 'cash_pos' | 'card_pos'> & { gross0?: number | null; transfer_pos?: number | null }

/** Kiểm tra số Z-Bon (giống trang duyệt Z-Bon): Netto+MwSt=Brutto, tổng các mức = tổng, tiền mặt+thẻ+chuyển khoản = tổng */
export function zChecks(z: ZNums) {
  const n = (v: unknown) => Number(v) || 0
  const bad7 = Math.abs(n(z.net7) + n(z.tax7) - n(z.gross7)) > 0.02
  const bad19 = Math.abs(n(z.net19) + n(z.tax19) - n(z.gross19)) > 0.02
  const badTotal = Math.abs(n(z.gross7) + n(z.gross19) + n(z.gross0) - n(z.total)) > 0.02
  const badPay = Math.abs(n(z.cash_pos) + n(z.card_pos) + n(z.transfer_pos) - n(z.total)) > 0.02
  return { bad7, bad19, badTotal, badPay, bad: bad7 || bad19 || badTotal || badPay }
}
