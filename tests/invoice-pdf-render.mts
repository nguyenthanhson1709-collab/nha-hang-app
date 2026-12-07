// Dựng thử PDF hoá đơn với dữ liệu mẫu. npx tsx --tsconfig tsconfig.app.json tests/invoice-pdf-render.mts out.pdf [1|2 = Mahnung]
import { renderToBuffer } from '@react-pdf/renderer'
import { createElement } from 'react'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { InvoicePdf } from '../src/hoadon/InvoicePdf'

const logo = existsSync('/mnt/project-files/hoadon/vietbowl-logo.png') ? 'data:image/png;base64,' + readFileSync('/mnt/project-files/hoadon/vietbowl-logo.png').toString('base64') : null
const company = { name: 'Testfirma GmbH', street: 'Musterplatz 1', zip: '10785', city: 'Berlin', phone: '030 1234567', email: 'info@example.de', website: 'https://www.example.de', logo_url: logo, payment_days: 7, intro_text: 'vielen Dank für Ihren Auftrag. Wir berechnen Ihnen folgende Leistungen:', closing_text: 'Bitte überweisen Sie den Betrag innerhalb von {tage} Tagen.', footer_text: '', managing_director: 'Max Muster', register_court: 'Charlottenburg', register_number: '12345 B', vat_id: 'DE000000000', account_holder: 'Testfirma GmbH', bank_name: 'Testbank', iban: 'DE00 0000 0000 0000 0000 00', bic: 'TESTDEFF' } as never
const invoice = { doc_type: 'invoice', invoice_number: '202612004', invoice_date: '2026-12-07', due_date: '2026-12-14', delivery_type: 'service_date', delivery_date: '2026-12-05', price_mode: 'gross', language: 'de', customer_snapshot: { name: 'Kunde Beispiel', supplement: 'Restaurant', street: 'Beispielstraße 156', zip: '10719', city: 'Berlin', country: 'DE', customer_number: 10006 } } as never
const items = [{ name: 'Catering Buffet', quantity: 20, unit: 'Pers.', unit_price_gross: 18.5, tax_rate: 7 }, { name: 'Getränke', quantity: 1, unit: 'Pausch.', unit_price_gross: 120, tax_rate: 19 }] as never
const lvl = Number(process.argv[3] || 0)
const dunning = lvl ? { level: lvl as 1 | 2, date: '2026-12-21', dueDate: '2026-12-28', fee: lvl === 2 ? 5 : 0 } : null
const buf = await renderToBuffer(createElement(InvoicePdf, { company, invoice, items, dunning }) as never)
writeFileSync(process.argv[2] || 'invoice.pdf', buf)
console.log('ok', buf.length)
