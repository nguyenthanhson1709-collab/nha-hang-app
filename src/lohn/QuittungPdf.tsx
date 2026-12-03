// Quittung über Barauszahlung Lohn/Gehalt (A5 quer). Tải lười cùng @react-pdf/renderer.
import { Document, Page, Text, View, Image, StyleSheet, pdf } from '@react-pdf/renderer'
import { createElement } from 'react'
import type { Company } from '../hoadon/types'
import { trimLogoUrl } from '../hoadon/logo'
import { loadSignatures } from '../trinkgeld/TgPdf'

const MM = 2.835
const NAVY = '#1F3A5F'
const MUTED = '#6B6B6B'
const LINE = '#D9DEE5'
const s = StyleSheet.create({
  page: { paddingTop: 10 * MM, paddingBottom: 14 * MM, paddingHorizontal: 16 * MM, fontSize: 9.5, fontFamily: 'Helvetica', color: '#1F1F1F', lineHeight: 1.3 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 5 * MM },
  logo: { width: 32 * MM, height: 14 * MM, objectFit: 'contain', objectPosition: 'left top' },
  title: { fontSize: 15, fontFamily: 'Helvetica-Bold', color: NAVY, textAlign: 'right', lineHeight: 1.2, marginBottom: 3 },
  no: { fontSize: 9, color: MUTED, textAlign: 'right', marginTop: 2 },
  kv: { flexDirection: 'row', paddingVertical: 2.6, paddingHorizontal: 6, borderBottomWidth: 0.5, borderBottomColor: LINE },
  k: { width: 48 * MM, color: MUTED },
  v: { flex: 1 },
  amount: { flexDirection: 'row', paddingVertical: 5, paddingHorizontal: 6, backgroundColor: '#EEF2F7', marginTop: 2 },
  note: { fontSize: 9, marginTop: 4 * MM, lineHeight: 1.45 },
  signRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 9 * MM },
  signBox: { width: '30%' },
  signLine: { borderBottomWidth: 0.75, borderBottomColor: '#555', height: 12 * MM, justifyContent: 'flex-end' },
  signImg: { height: 11 * MM, maxWidth: 55 * MM, objectFit: 'contain', objectPosition: 'left bottom', marginBottom: -1.5 * MM },
  signLbl: { fontSize: 8, color: MUTED, marginTop: 3 },
  foot: { position: 'absolute', bottom: 5 * MM, left: 16 * MM, right: 16 * MM, textAlign: 'center', fontSize: 7.5, color: '#888' },
})

export interface WageReceipt { receipt_no: string; lohn_period: string; paid_on: string; amount: number; note: string | null }
export interface ReceiptEmp { id: string; first_name: string; last_name: string; personnel_no?: string | null }

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']
export const deMonth = (p: string) => `${MONTHS[Number(p.slice(5, 7)) - 1]} ${p.slice(0, 4)}`
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`
export const eurDe = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €'

// Betrag in Worten (z. B. 1.450,50 → "eintausendvierhundertfünfzig Euro und 50 Cent")
const ONES = ['', 'ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn']
const TENS = ['', '', 'zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig']
function below1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100
  const head = h ? ONES[h] + 'hundert' : ''
  if (r < 20) return head + ONES[r]
  const o = r % 10, t = Math.floor(r / 10)
  return head + (o ? ONES[o] + 'und' : '') + TENS[t]
}
export function inWords(amount: number): string {
  const euro = Math.floor(Math.round(amount * 100) / 100), cent = Math.round(amount * 100) % 100
  let w: string
  if (euro === 0) w = 'null'
  else {
    const th = Math.floor(euro / 1000), r = euro % 1000
    w = (th ? (th === 1 ? 'eintausend' : below1000(th) + 'tausend') : '') + (r ? below1000(r) : '')
    if (euro > 100 && euro % 100 === 1) w += 's' // "einhunderteins Euro", aber "ein Euro"
  }
  return `${w} Euro${cent ? ` und ${cent} Cent` : ''}`
}

function KV({ k, v }: { k: string; v: string }) {
  return <View style={s.kv} wrap={false}><Text style={s.k}>{k}</Text><Text style={s.v}>{v}</Text></View>
}

export function QuittungPdf({ company, emp, w, sig }: { company: Company; emp: ReceiptEmp; w: WageReceipt; sig?: string }) {
  const name = [emp.first_name, emp.last_name].filter(Boolean).join(' ')
  const addr = [company.street, [company.zip, company.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  return (
    <Document title={`Quittung ${w.receipt_no} ${name}`} author={company.name}>
      <Page size="A5" orientation="landscape" style={s.page}>
        <View style={s.head}>
          {company.logo_url ? <Image style={s.logo} src={company.logo_url} /> : <Text style={{ fontFamily: 'Helvetica-Bold' }}>{company.name}</Text>}
          <View style={{ alignItems: 'flex-end' }}><Text style={s.title}>Quittung – Barauszahlung Lohn</Text><Text style={s.no}>Nr. {w.receipt_no}</Text></View>
        </View>
        <KV k="Arbeitgeber" v={[company.name, addr].filter(Boolean).join(', ')} />
        <KV k="Mitarbeiter/in" v={`${name}${emp.personnel_no ? ` (Pers.-Nr. ${emp.personnel_no})` : ''}`} />
        <KV k="Lohn / Gehalt für" v={deMonth(w.lohn_period)} />
        <KV k="Auszahlungsdatum" v={dmy(w.paid_on)} />
        <KV k="Zahlungsart" v="Barauszahlung" />
        {w.note ? <KV k="Bemerkung" v={w.note} /> : null}
        <View style={s.amount} wrap={false}><Text style={{ ...s.k, color: '#1F1F1F', fontFamily: 'Helvetica-Bold' }}>Betrag (netto, ausgezahlt)</Text><Text style={{ ...s.v, fontFamily: 'Helvetica-Bold' }}>{eurDe(w.amount)}</Text></View>
        <KV k="in Worten" v={inWords(w.amount)} />
        <Text style={s.note}>Hiermit bestätige ich, den oben genannten Betrag als Lohn/Gehalt für {deMonth(w.lohn_period)} am {dmy(w.paid_on)} in bar vollständig erhalten zu haben.</Text>
        <View style={s.signRow} wrap={false}>
          <View style={s.signBox}><View style={s.signLine}><Text>{[company.city, dmy(w.paid_on)].filter(Boolean).join(', ')}</Text></View><Text style={s.signLbl}>Ort, Datum</Text></View>
          <View style={s.signBox}><View style={s.signLine}>{sig ? <Image style={s.signImg} src={sig} /> : null}</View><Text style={s.signLbl}>Unterschrift Mitarbeiter/in (Empfänger)</Text></View>
          <View style={s.signBox}><View style={s.signLine} /><Text style={s.signLbl}>Unterschrift Arbeitgeber</Text></View>
        </View>
        <Text style={s.foot} fixed>{[company.name, addr].filter(Boolean).join(' · ')}</Text>
      </Page>
    </Document>
  )
}

export async function renderQuittung(p: { company: Company; emp: ReceiptEmp; w: WageReceipt; useSig: boolean }): Promise<Blob> {
  const company = p.company.logo_url ? { ...p.company, logo_url: await trimLogoUrl(p.company.logo_url) } : p.company
  const sig = p.useSig ? (await loadSignatures([p.emp.id]).catch(() => ({} as Record<string, string>)))[p.emp.id] : undefined
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return pdf(createElement(QuittungPdf, { company, emp: p.emp, w: p.w, sig }) as any).toBlob()
}
