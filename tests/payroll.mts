// Chuyển lương: file SEPA pain.001, đối chiếu tiền đã chuyển, IBAN che trên bảng lương. npx tsx tests/payroll.mts
import { buildPain001, maskMatches, paidByBank, readPain001, sepaText, totalOf, wagePeriod } from '../src/lib/payroll'
import { writeFileSync } from 'node:fs'

let fail = 0
const ok = (c: unknown, m: string) => { if (!c) { fail++; console.error('✗', m) } else console.log('✓', m) }

ok(sepaText('Đặng Thị Mỹ Hạnh', 70) === 'Dang Thi My Hanh', 'bỏ dấu tiếng Việt')
ok(sepaText('Müller & Söhne <GmbH>', 70) === 'Mueller + Soehne GmbH', 'umlaut, & và ký tự lạ')
ok(sepaText('a'.repeat(90), 70).length === 70, 'cắt đúng 70 ký tự')

ok(wagePeriod('Gehalt 1126 SecureGo plus IBAN: DE12') === '2026-11', 'Gehalt 1126')
ok(wagePeriod('Lohn 10.2026 SecureGo plus') === '2026-10', 'Lohn 10.2026')
ok(wagePeriod('Lohn Vorschuss 10.2026') === '2026-10', 'Lohn Vorschuss 10.2026')
ok(wagePeriod('Gehalt 12/2026') === '2026-12', 'nội dung do app ghi')
ok(wagePeriod('Rechnung 1126') === null, 'không phải lương')

const I = 'DE89370400440532013000', J = 'DE02120300000000202051'
const tx = (amount: number, booking_date: string, purpose: string | null, counterparty_iban = I) => ({ amount, booking_date, purpose, counterparty_iban })
ok(paidByBank([tx(-581.29, '2026-11-27', 'Gehalt 1126')], I, '2026-12', 581.29).sum === 0, 'lương tháng trước cùng số tiền không tính cho tháng này')
ok(paidByBank([tx(-581.29, '2026-12-07', 'Gehalt 1126')], I, '2026-11', 581.29).sum === 581.29, 'chuyển muộn vẫn nhận ra tháng')
ok(paidByBank([tx(-1987.34, '2026-10-26', 'Gehalt 1026'), tx(-1984.34, '2026-10-26', 'Gehalt 1026'), tx(1987.34, '2026-11-17', null)], I, '2026-10', 1984.34).sum === 1984.34, 'khoản chuyển nhầm đã trả lại không tính')
ok(paidByBank([tx(-2412.84, '2026-10-26', 'Gehalt 1026')], I, '2026-10', 2421.84).sum === 2412.84, 'chuyển thiếu: báo đúng số đã chuyển')
ok(paidByBank([tx(-500, '2026-12-28', null)], I, '2026-12', 500).sum === 500 && paidByBank([tx(-500, '2026-12-03', null)], I, '2026-12', 500).sum === 0, 'nội dung trống: theo số tiền và ngày')
ok(paidByBank([tx(-500, '2026-12-28', 'Gehalt 1226', J)], I, '2026-12', 500).sum === 0, 'IBAN khác không tính')

ok(maskMatches('DE89 3704 0044 0532 0XXX XX', I) && !maskMatches('DE89 3704 0044 0999 0XXX XX', I) && maskMatches(null, I), 'IBAN che trên bảng lương')

const items = [{ name: 'Thị Lan Nguyễn', iban: 'DE89 3704 0044 0532 0130 00', amount: 1984.34, ref: 'LOHN-2026-12-00057' }, { name: 'Jörg & Co', iban: J, amount: 0.1 + 0.2, ref: 'LOHN-2026-12-00058' }]
const base = { msgId: 'LOHN-2026-12-20261222173000', created: '2026-12-22T17:30:00', execDate: '2026-12-28', debtorName: 'Vietbowl Mitte GmbH', debtorIban: I, period: '2026-12' }
const xml = buildPain001({ ...base, items })
ok((xml.match(/<CtrlSum>1984\.64<\/CtrlSum>/g) || []).length === 2 && (xml.match(/<NbOfTxs>2<\/NbOfTxs>/g) || []).length === 2, 'tổng tiền và số khoản')
ok(xml.includes('<InstdAmt Ccy="EUR">0.30</InstdAmt>') && xml.includes('<Nm>Thi Lan Nguyen</Nm>') && xml.includes('Gehalt 12/2026'), 'số tiền, tên, nội dung')
const back = readPain001(xml)
ok(back.execDate === '2026-12-28' && back.items.length === 2 && back.items[0].iban === I && totalOf(back.items) === 1984.64, 'đọc lại file đã tạo')
for (const [bad, m] of [[{ ...items[0], amount: 0 }, 'số tiền 0'], [{ ...items[0], iban: '' }, 'thiếu IBAN'], [{ ...items[0], amount: -5 }, 'số tiền âm']] as const) {
  let threw = false; try { buildPain001({ ...base, items: [bad] }) } catch { threw = true }
  ok(threw, `chặn ${m}`)
}
if (process.argv[2]) writeFileSync(process.argv[2], xml)
if (fail) { console.error(`${fail} lỗi`); process.exit(1) }
console.log('Tất cả đạt')
