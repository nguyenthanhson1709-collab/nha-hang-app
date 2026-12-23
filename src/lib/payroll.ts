// Chuyển lương: đối chiếu tiền đã chuyển và tạo file SEPA (pain.001.001.09) để chủ tải lên online banking rồi duyệt TAN.
// Hàm thuần, không phụ thuộc trình duyệt. Kiểm tra: npx tsx tests/payroll.mts

export const cleanIban = (s: string | null | undefined) => (s || '').replace(/\s+/g, '').toUpperCase()
const cents = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100)

/** Bộ ký tự SEPA: đổi umlaut, bỏ dấu tiếng Việt, ký tự lạ thành khoảng trắng */
export function sepaText(s: string | null | undefined, max: number): string {
  const map: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', đ: 'd', Đ: 'D', '&': '+' }
  return (s || '').normalize('NFC').replace(/[äöüÄÖÜßđĐ&]/g, (c) => map[c])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ').replace(/\/{2,}/g, '/').replace(/\s+/g, ' ').trim().slice(0, max).trim()
}

/** Tháng lương ghi trong nội dung chuyển khoản: "Gehalt 1126", "Lohn 10.2026", "Gehalt 12/2026" -> "2026-11"… */
export function wagePeriod(purpose: string | null | undefined): string | null {
  const m = (purpose || '').match(/\b(?:gehalt|lohn)\D{0,20}?(0[1-9]|1[0-2])\s?[./-]?\s?(?:20)?(\d{2})(?!\d)/i)
  return m ? `20${m[2]}-${m[1]}` : null
}

export interface BankTx { counterparty_iban: string | null; booking_date: string | null; amount: number; purpose: string | null }

/** Tiền lương của tháng đã chuyển tới IBAN này. Khoản được người nhận chuyển trả lại (cùng số tiền, sau đó) không tính.
 *  Nội dung không ghi tháng: chỉ tính khi số tiền đúng bằng lương và ngày chuyển nằm quanh cuối tháng lương. */
export function paidByBank(txs: BankTx[], iban: string | null | undefined, period: string, payout: number | null): { sum: number; last: string | null } {
  const own = txs.filter((t) => t.counterparty_iban && cleanIban(t.counterparty_iban) === cleanIban(iban) && t.booking_date)
  const back = own.filter((t) => Number(t.amount) > 0)
  const [y, m] = period.split('-').map(Number)
  const from = `${period}-15`, to = new Date(Date.UTC(y, m, 14)).toISOString().slice(0, 10)
  let sum = 0, last: string | null = null
  for (const t of own.filter((x) => Number(x.amount) < 0).sort((a, b) => a.booking_date!.localeCompare(b.booking_date!))) {
    const p = wagePeriod(t.purpose), amt = -cents(t.amount), day = t.booking_date!
    const mine = p ? p === period : payout != null && amt === cents(payout) && day >= from && day <= to
    if (!mine) continue
    const i = back.findIndex((b) => cents(b.amount) === amt && b.booking_date! >= day)
    if (i >= 0) { back.splice(i, 1); continue }
    sum += amt; last = day
  }
  return { sum: sum / 100, last }
}

/** IBAN che một phần trên bảng lương DATEV ("DE24 1005 0000 1064 5XXX XX") có khớp IBAN trong hồ sơ không */
export function maskMatches(masked: string | null | undefined, iban: string | null | undefined): boolean {
  const a = cleanIban(masked), b = cleanIban(iban)
  if (!a || !b) return true
  return a.length === b.length && [...a].every((c, i) => (i >= 2 && c === 'X') || c === b[i])
}

export interface PayItem { name: string; iban: string; amount: number; ref: string }
export interface PayFile { msgId: string; created: string; execDate: string; debtorName: string; debtorIban: string; period: string; items: PayItem[] }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const totalOf = (items: { amount: number }[]) => items.reduce((a, x) => a + cents(x.amount), 0) / 100

/** File SEPA chuyển khoản hàng loạt. Mỗi người một dòng riêng trên sao kê (BtchBookg = false) để app đối chiếu lại được. */
export function buildPain001(f: PayFile): string {
  if (!f.items.length) throw new Error('empty')
  if (f.items.some((x) => !(cents(x.amount) > 0) || !cleanIban(x.iban) || !sepaText(x.name, 70))) throw new Error('invalid_item')
  if (!cleanIban(f.debtorIban) || !sepaText(f.debtorName, 70)) throw new Error('invalid_debtor')
  const n = f.items.length, sum = totalOf(f.items).toFixed(2), id = sepaText(f.msgId, 35)
  const text = sepaText(`Gehalt ${f.period.slice(5)}/${f.period.slice(0, 4)}`, 140)
  const tx = f.items.map((x) => `      <CdtTrfTxInf>
        <PmtId><EndToEndId>${esc(sepaText(x.ref, 35) || 'NOTPROVIDED')}</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">${(cents(x.amount) / 100).toFixed(2)}</InstdAmt></Amt>
        <Cdtr><Nm>${esc(sepaText(x.name, 70))}</Nm></Cdtr>
        <CdtrAcct><Id><IBAN>${cleanIban(x.iban)}</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>${esc(text)}</Ustrd></RmtInf>
      </CdtTrfTxInf>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>${esc(id)}</MsgId>
      <CreDtTm>${f.created}</CreDtTm>
      <NbOfTxs>${n}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(f.debtorName, 70))}</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>${esc(id)}</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>false</BtchBookg>
      <NbOfTxs>${n}</NbOfTxs>
      <CtrlSum>${sum}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><CtgyPurp><Cd>SALA</Cd></CtgyPurp></PmtTpInf>
      <ReqdExctnDt><Dt>${f.execDate}</Dt></ReqdExctnDt>
      <Dbtr><Nm>${esc(sepaText(f.debtorName, 70))}</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>${cleanIban(f.debtorIban)}</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>
      <ChrgBr>SLEV</ChrgBr>
${tx}
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>
`
}

/** Đọc lại file do app tạo: ngày chuyển và từng khoản (để không tạo trùng lần hai) */
export function readPain001(xml: string): { execDate: string; items: { iban: string; amount: number }[] } {
  const items = [...xml.matchAll(/<CdtTrfTxInf>([\s\S]*?)<\/CdtTrfTxInf>/g)].map((m) => ({
    iban: (m[1].match(/<IBAN>([^<]+)</) || [])[1] || '', amount: Number((m[1].match(/<InstdAmt[^>]*>([\d.]+)</) || [])[1] || 0),
  }))
  return { execDate: (xml.match(/<ReqdExctnDt><Dt>([^<]+)</) || [])[1] || '', items }
}
