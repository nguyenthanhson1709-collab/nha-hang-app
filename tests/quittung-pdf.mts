// Quittung Lohn bar: PDF dựng được, số tiền bằng chữ đúng (dữ liệu thử). npx tsx --tsconfig tsconfig.app.json tests/quittung-pdf.mts [out.pdf]
import { renderToBuffer } from '@react-pdf/renderer'
import { createElement } from 'react'
import { writeFileSync } from 'node:fs'
import { QuittungPdf, inWords } from '../src/lohn/QuittungPdf'

let fails = 0
const eq = (a: unknown, b: unknown, m: string) => { const c = a === b; console.log(`${c ? '✓' : '✗'} ${m}${c ? '' : ` (${a})`}`); if (!c) fails++ }
eq(inWords(1), 'ein Euro', '1 € bằng chữ')
eq(inWords(101), 'einhunderteins Euro', '101 € bằng chữ')
eq(inWords(1450.5), 'eintausendvierhundertfünfzig Euro und 50 Cent', '1.450,50 € bằng chữ')
eq(inWords(999.99), 'neunhundertneunundneunzig Euro und 99 Cent', '999,99 € bằng chữ')
const company = { name: 'Testfirma GmbH', street: 'Teststraße 1', zip: '10115', city: 'Berlin', logo_url: null } as never
const buf = await renderToBuffer(createElement(QuittungPdf, { company, emp: { id: 'x', first_name: 'Max', last_name: 'Muster', personnel_no: '00042' }, w: { receipt_no: 'LQ-2026-001', lohn_period: '2026-11', paid_on: '2026-12-03', amount: 1450.5, note: 'Restzahlung' } }) as never)
eq(buf.subarray(0, 4).toString(), '%PDF', 'PDF dựng được')
if (process.argv[2]) writeFileSync(process.argv[2], buf)
console.log(fails ? `\n${fails} lỗi` : '\nTất cả đạt')
process.exit(fails ? 1 : 0)
