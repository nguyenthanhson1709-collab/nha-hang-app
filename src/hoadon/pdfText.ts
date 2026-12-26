import type { Company, DeliveryType } from './types'

export type Lang = 'de' | 'en'
export const LANGS: [Lang, string][] = [['de', 'Deutsch'], ['en', 'English']]

const de = {
  invoice: 'Rechnung', draft: 'Rechnung (Entwurf)', draftShort: 'Entwurf', nr: 'Nr.',
  number: 'Rechnungsnummer', customerNo: 'Kundennummer', date: 'Rechnungsdatum', dueDate: 'Zahlbar bis', service: 'Leistung',
  pos: 'Pos.', desc: 'Bezeichnung', qty: 'Menge', unit: 'Einheit', price: 'Einzel €', total: 'Gesamt €',
  priceNet: 'Einzel netto €', totalNet: 'Gesamt netto €',
  netSum: 'Nettobetrag', vatLine: (r: string) => `Umsatzsteuer ${r} %`, vatOn: (net: string) => `auf ${net} €`, noVat: 'Umsatzsteuerfrei 0 %', grand: 'Gesamtbetrag',
  qrTitle: 'Bequem per QR-Code bezahlen', qrText: 'Scannen Sie den QR-Code mit Ihrer Banking-App.',
  payTitle: 'Zahlung per Überweisung', recipient: 'Empfänger', reference: 'Verwendungszweck', amount: 'Betrag', refPrefix: 'Rechnung',
  fContact: 'Kontaktdaten', fCompany: 'Unternehmensdaten', fBank: 'Bankverbindung',
  phone: 'Tel.', mail: 'E-Mail', vatId: 'USt-IdNr.', taxNo: 'Steuernummer', md: 'Geschäftsführer', court: 'Amtsgericht', holder: 'Kontoinhaber', page: 'Seite',
  quote: 'Angebot', quoteDraft: 'Angebot (Entwurf)', quoteNumber: 'Angebotsnummer', quoteDate: 'Angebotsdatum', validUntil: 'Gültig bis',
  quoteIntro: 'Vielen Dank für Ihre Anfrage. Gerne unterbreiten wir Ihnen folgendes Angebot.',
  quoteClosing: 'Dieses Angebot ist gültig bis {gueltig}. Wir freuen uns auf Ihren Auftrag.\nMit freundlichen Grüßen\n{firma}',
  quoteSubject: 'Angebot {nummer}',
  quoteBody: 'Sehr geehrte Damen und Herren,\n\nanbei erhalten Sie unser Angebot {nummer} über {betrag}.\n\nMit freundlichen Grüßen\n{firma}',
  dunTitle: (l: number): string => (l === 1 ? 'Zahlungserinnerung' : 'Mahnung'), dunDate: 'Datum', dunDueSince: 'Fällig seit', dunNewDue: 'Zahlbar bis',
  dunInvoice: (nr: string, d: string) => `Rechnung ${nr} vom ${d}`, dunDueOn: (d: string) => `fällig am ${d}`,
  dunHello: 'Sehr geehrte Damen und Herren,', dunInvAmount: 'Rechnungsbetrag', dunFee: 'Mahngebühr', dunOpen: 'Offener Betrag', dunRef: 'Mahnung',
  dunIntro: (l: number): string => l === 1
    ? 'sicherlich haben Sie in der Hektik des Alltags übersehen, unsere unten aufgeführte Rechnung zu begleichen. Bis heute konnten wir leider keinen Zahlungseingang feststellen.'
    : 'leider konnten wir trotz unserer Zahlungserinnerung bis heute keinen Zahlungseingang für die unten aufgeführte Rechnung feststellen.',
  dunClosing: (l: number, due: string, firma: string) => (l === 1
    ? `Wir bitten Sie, den offenen Betrag bis zum ${due} auf unser unten genanntes Konto zu überweisen. Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.`
    : `Wir fordern Sie auf, den offenen Betrag bis spätestens ${due} zu überweisen. Sollte die Zahlung bis dahin nicht eingehen, behalten wir uns weitere Schritte vor. Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.`)
    + `\n\nMit freundlichen Grüßen\n${firma}`,
  dunSubject: (l: number, nr: string) => `${l === 1 ? 'Zahlungserinnerung' : 'Mahnung'} zur Rechnung ${nr}`,
  dunBody: (l: number, nr: string, amount: string, due: string, firma: string) => `Sehr geehrte Damen und Herren,\n\n${l === 1 ? 'für unsere Rechnung' : 'trotz unserer Zahlungserinnerung ist für unsere Rechnung'} ${nr} ${l === 1 ? 'konnten wir bisher keinen Zahlungseingang feststellen' : 'bisher keine Zahlung eingegangen'}. Anbei erhalten Sie unsere ${l === 1 ? 'Zahlungserinnerung' : 'Mahnung'}. Bitte überweisen Sie den offenen Betrag von ${amount} bis zum ${due}.\n\nSollten Sie die Zahlung bereits veranlasst haben, betrachten Sie diese E-Mail bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n${firma}`,
  kasseBon: 'Kassenbon', paidTitle: 'Bereits bezahlt',
  paidText: (d: string, how: 'bar' | 'karte', bon: string, amount: string) => `Der Gesamtbetrag von ${amount} € wurde am ${d} ${how === 'bar' ? 'bar' : 'per Karte'} an der Kasse bezahlt${bon ? ` (Kassenbon Nr. ${bon})` : ''}. Bitte nicht erneut überweisen.`,
  kasseIntro: 'Vielen Dank für Ihren Besuch. Für Ihre Bewirtung berechnen wir Ihnen folgende Leistungen:',
  kasseClosing: 'Wir freuen uns, Sie bald wieder bei uns begrüßen zu dürfen.\nMit freundlichen Grüßen\n{firma}',
  kasseSubject: 'Rechnung {nummer}',
  kasseBody: 'Sehr geehrte Damen und Herren,\n\nvielen Dank für Ihren Besuch. Anbei erhalten Sie die Rechnung {nummer} über {betrag}. Der Betrag wurde bereits an der Kasse bezahlt.\n\nMit freundlichen Grüßen\n{firma}',
  delivery: { delivery_date: 'Lieferdatum', delivery_period: 'Lieferzeitraum', service_date: 'Leistungsdatum', service_period: 'Leistungszeitraum', none: '' } as Record<DeliveryType, string>,
}
const en: typeof de = {
  invoice: 'Invoice', draft: 'Invoice (draft)', draftShort: 'Draft', nr: 'No.',
  number: 'Invoice number', customerNo: 'Customer number', date: 'Invoice date', dueDate: 'Payable by', service: 'Service',
  pos: 'No.', desc: 'Description', qty: 'Qty', unit: 'Unit', price: 'Price €', total: 'Amount €',
  priceNet: 'Net price €', totalNet: 'Net amount €',
  netSum: 'Net amount', vatLine: (r: string) => `VAT ${r} %`, vatOn: (net: string) => `on ${net} €`, noVat: 'VAT exempt 0 %', grand: 'Total amount',
  qrTitle: 'Pay conveniently by QR code', qrText: 'Scan the QR code with your banking app.',
  payTitle: 'Payment by bank transfer', recipient: 'Recipient', reference: 'Reference', amount: 'Amount', refPrefix: 'Invoice',
  fContact: 'Contact', fCompany: 'Company details', fBank: 'Bank details',
  phone: 'Phone', mail: 'Email', vatId: 'VAT ID', taxNo: 'Tax number', md: 'Managing director', court: 'Register court', holder: 'Account holder', page: 'Page',
  quote: 'Quote', quoteDraft: 'Quote (draft)', quoteNumber: 'Quote number', quoteDate: 'Quote date', validUntil: 'Valid until',
  quoteIntro: 'Thank you for your enquiry. We are pleased to submit the following quote.',
  quoteClosing: 'This quote is valid until {gueltig}. We look forward to your order.\nKind regards,\n{firma}',
  quoteSubject: 'Quote {nummer}',
  quoteBody: 'Dear Sir or Madam,\n\nplease find attached our quote {nummer} for {betrag}.\n\nKind regards,\n{firma}',
  dunTitle: (l: number): string => l === 1 ? 'Payment reminder' : 'Second reminder', dunDate: 'Date', dunDueSince: 'Due since', dunNewDue: 'Payable by',
  dunInvoice: (nr: string, d: string) => `Invoice ${nr} dated ${d}`, dunDueOn: (d: string) => `due on ${d}`,
  dunHello: 'Dear Sir or Madam,', dunInvAmount: 'Invoice amount', dunFee: 'Reminder fee', dunOpen: 'Amount outstanding', dunRef: 'Reminder',
  dunIntro: (l: number): string => l === 1
    ? 'we may have overlooked it, but according to our records the invoice listed below has not yet been paid.'
    : 'despite our previous reminder, we have still not received payment for the invoice listed below.',
  dunClosing: (l: number, due: string, firma: string) => (l === 1
    ? `Please transfer the outstanding amount by ${due} to the account below. If you have already paid, please disregard this letter.`
    : `Please transfer the outstanding amount by ${due} at the latest. If payment is not received by then, we reserve the right to take further steps. If you have already paid, please disregard this letter.`)
    + `\n\nKind regards,\n${firma}`,
  dunSubject: (l: number, nr: string) => `${l === 1 ? 'Payment reminder' : 'Second reminder'} for invoice ${nr}`,
  dunBody: (l: number, nr: string, amount: string, due: string, firma: string) => `Dear Sir or Madam,\n\nwe have not yet received payment for our invoice ${nr}. Please find attached our ${l === 1 ? 'payment reminder' : 'second reminder'} and transfer the outstanding amount of ${amount} by ${due}.\n\nIf you have already paid, please disregard this email.\n\nKind regards,\n${firma}`,
  kasseBon: 'Receipt', paidTitle: 'Already paid',
  paidText: (d: string, how: 'bar' | 'karte', bon: string, amount: string) => `The total amount of €${amount} was paid on ${d} ${how === 'bar' ? 'in cash' : 'by card'} at the till${bon ? ` (receipt no. ${bon})` : ''}. Please do not transfer it again.`,
  kasseIntro: 'Thank you for your visit. We charge you for the following:',
  kasseClosing: 'We look forward to welcoming you again soon.\nKind regards,\n{firma}',
  kasseSubject: 'Invoice {nummer}',
  kasseBody: 'Dear Sir or Madam,\n\nthank you for your visit. Please find attached invoice {nummer} for {betrag}. The amount has already been paid at the till.\n\nKind regards,\n{firma}',
  delivery: { delivery_date: 'Delivery date', delivery_period: 'Delivery period', service_date: 'Service date', service_period: 'Service period', none: '' },
}
export const T = { de, en }

type TextKey = 'intro_text' | 'closing_text' | 'email_subject' | 'email_body'
const QUOTE_KEY = { intro_text: 'quoteIntro', closing_text: 'quoteClosing', email_subject: 'quoteSubject', email_body: 'quoteBody' } as const
const KASSE_KEY = { intro_text: 'kasseIntro', closing_text: 'kasseClosing', email_subject: 'kasseSubject', email_body: 'kasseBody' } as const

/** Default text for a document in its language (quotes use built-in texts; invoices use company settings, falling back to German). */
export function companyText(c: Company, lang: Lang | undefined, key: TextKey, docType?: string, kasse?: boolean): string {
  if (docType === 'quote') return T[lang === 'en' ? 'en' : 'de'][QUOTE_KEY[key]]
  // Hoá đơn cho bon đã trả ở Kasse: câu mặc định không nhắc hạn chuyển khoản
  if (kasse) return T[lang === 'en' ? 'en' : 'de'][KASSE_KEY[key]]
  if (lang === 'en') { const v = c[`${key}_en`]; if (v) return v }
  return c[key]
}
