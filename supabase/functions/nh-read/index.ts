// Đọc hoá đơn / Z-Bon bằng AI (Claude). Khoá API nằm trong Secrets: ANTHROPIC_API_KEY
import { createClient } from "npm:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MODEL = "claude-sonnet-5-5";
const num = { type: "number" };
const nStr = { anyOf: [{ type: "string" }, { type: "null" }] };
const nNum = { anyOf: [{ type: "number" }, { type: "null" }] };
const obj = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

const INVOICE = obj({
  doc_type: { type: "string", enum: ["invoice", "bank_statement", "other"], description: "invoice = Rechnung/Kassenbon/Gutschrift; bank_statement = Kontoauszug, Umsatzliste oder Saldenübersicht einer Bank (z.B. Berliner Volksbank 'Umsätze', IBAN/BIC, Endsaldo, viele Buchungen verschiedener Empfänger); other = sonstiges ohne Rechnungscharakter (Lieferschein ohne Preise, Mahnung, Brief, Vertrag)" },
  doc_date: { ...nStr, description: "Rechnungs-/Belegdatum YYYY-MM-DD" },
  date_uncertain: { type: "boolean", description: "true, wenn das Datum handschriftlich, unleserlich oder mehrdeutig ist" },
  is_credit: { type: "boolean", description: "true bei Gutschrift / Rückvergütung / Erstattung / Rechnungskorrektur zugunsten des Restaurants (Lieferant zahlt Geld zurück)" },
  ref_invoice_no: { ...nStr, description: "Nur bei Gutschrift: Nummer der ursprünglichen Rechnung, auf die sich die Gutschrift bezieht (z.B. 'Zu Rechnung: 7839607', 'Bezug Rechnung Nr.'), sonst null" },
  supplier: { ...nStr, description: "Name des Verkäufers/Marktes, kurz (z.B. Lidl, METRO, REWE)" },
  invoice_no: nStr,
  seller_tax_id: { ...nStr, description: "USt-IdNr (DE...) oder Steuernummer des Verkäufers" },
  gross: { ...num, description: "Endbetrag brutto, den der Kunde zahlen musste (NICHT 'Gegeben'/'Bar' bezahlter Betrag, NICHT Rückgeld)" },
  taxes: { type: "array", items: obj({ rate: { type: "number", enum: [0, 7, 19] }, net: num, tax: num, gross: num }) },
  payment: { anyOf: [{ type: "string", enum: ["cash", "card", "transfer"] }, { type: "null" }] },
  lines: { type: "array", items: obj({ name: { type: "string" }, qty: { ...nNum, description: "Menge wie gedruckt (z.B. 2,5 bei 2,5 kg)" }, unit: { ...nStr, description: "Mengeneinheit wie gedruckt, kurz: kg, g, Stk, Kiste, Bund, Karton, Fl, l, Pck, Schale, Sack ..." }, unit_price: { ...nNum, description: "Preis je Einheit wie gedruckt (z.B. €/kg, €/Kiste, €/Bund)" }, total: num, rate: { anyOf: [{ type: "number", enum: [0, 7, 19] }, { type: "null" }] } }) },
});

const ZBON = obj({
  z_date: { ...nStr, description: "Geschäftstag des Z-Berichts YYYY-MM-DD" },
  z_no: nStr,
  net7: num, tax7: num, gross7: num, net19: num, tax19: num, gross19: num,
  gross0: { ...num, description: "Umsatz mit 0% (z.B. Trinkgeld als 'Umsatz 0%', Gutscheine)" },
  total: { ...num, description: "Gesamtumsatz brutto: genau der gedruckte Betrag der Zeile Total/Gesamt/Summe, nie selbst berechnen" },
  cash_pos: { ...num, description: "Bar-Zahlungen laut Kasse" },
  card_pos: { ...num, description: "Karten-Zahlungen laut Kasse (alle Kartenarten zusammen, ohne Überweisung)" },
  transfer_pos: { ...num, description: "Zahlungen per Überweisung / auf Rechnung laut Kasse, 0 wenn nicht vorhanden" },
  tip: { ...num, description: "Trinkgeld gesamt, 0 wenn nicht vorhanden" },
  storno: num, storno_count: { type: "integer" },
  report_type: { type: "string", enum: ["day", "period"], description: "day = Tagesabschluss eines Geschäftstags; period = Bericht über mehrere Tage (Monatsbericht, Z-Monat, Periodenbericht, Zeitraum von-bis)" },
  period_from: { ...nStr, description: "Nur bei period: erster Tag des Zeitraums YYYY-MM-DD, sonst null" },
  period_to: { ...nStr, description: "Nur bei period: letzter Tag des Zeitraums YYYY-MM-DD, sonst null" },
});

const SEGMENT = obj({
  invoices: { type: "array", items: obj({
    start_page: { type: "integer", description: "erste Seite (1-basiert)" },
    end_page: { type: "integer", description: "letzte Seite (inklusive)" },
    supplier: nStr,
    invoice_no: nStr,
    skip: { type: "boolean", description: "true, wenn dieser Abschnitt KEIN Beleg ist: Kontoauszug / Umsatzliste einer Bank (IBAN, Endsaldo, Buchungsliste), Brief, Vertrag. Rechnungen, Kassenbons, Gutschriften und Z-Berichte: false" },
  }) },
});

// Kassenbon/Rechnung der eigenen Restaurantkasse -> Positionen für eine neue Rechnung
const KASSE = obj({
  doc_date: { ...nStr, description: "Datum des Bons YYYY-MM-DD" },
  receipt_no: { ...nStr, description: "Rechnungs-/Bonnummer der Kasse" },
  table: { ...nStr, description: "Tischnummer, falls gedruckt" },
  gross: { ...nNum, description: "Endbetrag brutto (Total/Summe), OHNE Trinkgeld; null wenn keiner gedruckt/geschrieben ist" },
  tip: { ...num, description: "Trinkgeld, 0 wenn nicht vorhanden" },
  payment: { anyOf: [{ type: "string", enum: ["cash", "card"] }, { type: "null" }], description: "cash bei Bar/Gegeben/Rückgeld, card bei EC/Girocard/Kreditkarte/Visa/Mastercard/Karte, sonst null" },
  taxes: { type: "array", items: obj({ rate: { type: "number", enum: [0, 7, 19] }, net: num, tax: num, gross: num }) },
  lines: { type: "array", items: obj({
    qty: { ...num, description: "Menge vor dem x, z.B. 4 bei '4x'" },
    number: { ...nStr, description: "Artikelnummer der Kasse in Klammern, z.B. '467' bei '(467) Bier Klein'; null wenn keine" },
    name: { type: "string", description: "Artikelname ohne Menge und ohne die Nummer in Klammern" },
    unit_price: { ...nNum, description: "Preis pro Stück brutto ('Preis pro Stück'), sonst Zeilenbetrag / Menge; null wenn auf dem Beleg kein Preis steht" },
    total: { ...nNum, description: "Zeilenbetrag brutto; null wenn kein Betrag auf dem Beleg steht" },
    rate: { anyOf: [{ type: "number", enum: [0, 7, 19] }, { type: "null" }], description: "Steuersatz über den Buchstaben am Zeilenende (A/B) und die MwSt-Legende; null wenn nicht angegeben" },
  }) },
});

const PROMPT_KASSE = `Du liest einen Bon/eine Rechnung aus der Kasse eines deutschen Restaurants (Scan oder Foto, evtl. sehr lang).
Daraus wird eine ordentliche Rechnung geschrieben, deshalb müssen ALLE Positionen vollständig und exakt übernommen werden.
- Jede Artikelzeile "Nx (Nummer) Name  Betrag EUR A" ist eine Position, auch wenn derselbe Artikel mehrmals untereinander steht (nicht zusammenfassen, nichts auslassen).
- "(Preis pro Stück = 4,20 EUR)" gehört zur Zeile darüber und ist deren unit_price.
- rate: Buchstaben über die MwSt-Legende zuordnen (z.B. "MwSt. A 7%", "MwSt. B 19%").
- gross = Total/Summe des Bons. Trinkgeld, TSE-Daten, QR-Code und den Bewirtungsbeleg ignorieren (Trinkgeld nur in tip).
- Prüfe: Summe aller Zeilenbeträge = gross. Wenn nicht, suche die falsch gelesene Zeile (meist eine verblasste Ziffer: 4/9, 6/8, 3/8, 1/7, 5/6) und lies sie noch einmal.
- Datum im deutschen Format TT.MM.JJJJ.
- Auch handgeschriebene Zettel/Listen sind möglich, z.B. nur "Nr" und Menge ("442 x 2", "4 x 1"): jede Zeile ist eine Position mit number und qty. Steht dort kein Preis, dann unit_price, total, rate und gross = null und name = "" (der Preis wird später aus der Artikelliste genommen). Handschriftliche Ziffern sorgfältig lesen (1/7, 4/9, 2/7).`;

const fmtPrice = (n: number) => Number(n).toFixed(2).replace(".", ",");
const MENU_HINT = (menu: string) => `
Speisekarte dieses Restaurants (Nummer | Name | Preis brutto | MwSt), NUR als Lesehilfe für verblasste oder unklare Ziffern:
${menu}
- Nummer, Name und Preis einer Bonzeile müssen zusammenpassen. Beispiel: steht "(46?) Strawberry ..." auf dem Bon, ist es die Nummer der Karte, deren Name passt, nicht eine ähnliche Nummer mit anderem Namen.
- Ein Artikel kann mehrere Preise haben (z.B. Mittag/Abend); der Preis muss trotzdem einer der Kartenpreise sein, wenn die Ziffern unklar sind.
- Was auf dem Bon klar lesbar ist, gilt immer, auch wenn es von der Karte abweicht (Preisänderung, Sonderpreis). Artikel, die nicht auf der Karte stehen, genau wie gedruckt übernehmen.
- Für number die Nummer wie auf dem Bon; für name den Namen wie auf dem Bon.
- Preise NIE aus der Karte übernehmen, wenn auf dem Beleg kein Preis steht (dann null). Die Karte dient nur dazu, unklare Ziffern richtig zu lesen.`;

const PROMPT_SEG = (n: number) => `Dieses PDF hat ${n} Seiten und enthält einen oder mehrere Belege hintereinander (Eingangsrechnungen, Kassenbons oder Z-Berichte/Tagesabschlüsse einer Kasse; bei Z-Berichten zählt jeder Geschäftstag als ein Beleg).
Bestimme, welche Seiten zu welcher Rechnung gehören. WICHTIG: Eine Rechnung kann mehrere Seiten haben ("Seite 2 von 3", "Übertrag", gleiche Rechnungsnummer, Endsumme erst auf der letzten Seite, Folgeseite ohne Kopf). Folgeseiten gehören zur selben Rechnung, nicht jede Seite ist eine eigene Rechnung.
Leere Seiten, Deckblätter oder AGB-Seiten gehören zur vorherigen Rechnung (oder werden weggelassen, wenn davor keine ist).
Ist alles nur EIN Beleg (z.B. eine mehrseitige Rechnung oder ein langer Kassenbon in mehreren Fotos), gib genau einen Eintrag 1 bis ${n} zurück.
Kontoauszüge bzw. Umsatzlisten einer Bank (z.B. "Umsätze", "Endsaldo", IBAN/BIC des Kontoinhabers, Liste vieler Buchungen) sind KEINE Belege: als eigenen Abschnitt mit skip = true zurückgeben (mehrseitige Kontoauszüge als ein Abschnitt).
Gib die Rechnungen in Reihenfolge zurück, ohne Überschneidungen, Seitenzahlen 1 bis ${n}.`;

const PROMPT_INV = `Du liest einen deutschen Kassenbon bzw. eine Eingangsrechnung eines Restaurants (Fotos/Scans, evtl. mehrere Seiten derselben Rechnung).
Extrahiere die Daten exakt wie gedruckt. Regeln:
- gross = zu zahlender Endbetrag (Summe / zu zahlen / Gesamt). "Bar", "Gegeben", "Rückgeld" sind Zahlungsangaben, nicht der Betrag.
- taxes: aus dem MwSt-Block (z.B. "A 7% Netto Steuer Brutto"). Je Steuersatz eine Zeile. Prüfe: net + tax = gross, Summe aller gross = Endbetrag. Fehlt der Block, berechne aus den Positionen.
- lines: jede Artikelzeile mit Zeilenbetrag; qty, unit und unit_price genau wie in der Zeile (z.B. "2,350 kg x 3,99 €/kg" -> qty 2.35, unit kg, unit_price 3.99; "3 Bund à 0,99" -> qty 3, unit Bund; "1 Kiste"); Pfand ist eine eigene Zeile. Rabatte als negative Zeile. rate über den Buchstaben (A/B) und die Legende.
- payment: cash bei Bar/Gegeben, card bei EC/Girocard/Kreditkarte/Visa/Mastercard, transfer bei Überweisung/Zahlungsziel/Lastschrift, sonst null.
- Datum: deutsches Format TT.MM.JJ oder TT.MM.JJJJ (Tag zuerst, dann Monat, dann Jahr). Bei "06.10.26" ist 26 das JAHR (2026), Tag 06, Monat 10 – die letzte Zahl nie als Tag lesen. Handschriftliche Daten Ziffer für Ziffer lesen. date_uncertain = true bei handschriftlichem, schwer lesbarem oder mehrdeutigem Datum (dann wird der Beleg manuell geprüft).
- Gutschrift (is_credit = true, z.B. "Gutschrift", "Kaufmännische Gutschrift", "Ihre Forderung", "Erstattung"): alle Beträge positiv angeben (ohne Minus), auch taxes und lines. Den MwSt-Block trotzdem vollständig lesen (Steuersatz, Netto, Steuer, Brutto).
- Nachgestelltes Minus wie "28,20-" oder "1,97-" bedeutet einen negativen Betrag (typisch bei Gutschriften).
- Unleserliches: bestmöglich schätzen; Felder, die nicht vorhanden sind: null.`;

const PROMPT_Z = (map: Record<string, string>) => `Du liest einen Z-Bericht (Tagesabschluss) einer deutschen Restaurantkasse.
Extrahiere die Tageswerte nach Steuersatz (7%, 19%, 0%), Gesamtumsatz, Zahlungsarten, Trinkgeld und Stornos.
Zuordnung der Zahlungsarten-Bezeichnungen dieser Kasse: ${JSON.stringify(map)} (cash = bar, card = Karte, transfer = Überweisung). Unbekannte Kartenarten zählen als card; Überweisung / Rechnung / auf Rechnung zählt als transfer_pos (nicht card_pos).
Trinkgeld: der auf dem Bericht ausgewiesene Trinkgeld-Betrag (wird per Karte bezahlt).
Prüfe: net + tax = gross je Satz; gross7 + gross19 + gross0 ≈ total. total immer exakt wie gedruckt übernehmen (Zeile "Total"/"Gesamt"), auch wenn die Prüfung nicht aufgeht; Gutscheinverkauf und eingelöste Gutscheine (0 %) gehören in gross0. Nicht vorhandene Werte = 0.
Wenn der Bericht mehrere Tage umfasst (z.B. Monatsbericht, Z-Bericht Monat, Periode/Zeitraum von-bis), setze report_type = "period", period_from/period_to auf den Zeitraum und z_date auf den letzten Tag; die Werte sind dann die Summen des Zeitraums.`;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ error: "no_key" }, 503);
    const url = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "not_authenticated" }, 401);
    const { kind, restaurant_id, files, pages } = await req.json() as { kind: string; restaurant_id: string; files: { type: string; data: string }[]; pages?: number };
    // Chỉ thành viên của quán (hoặc chủ) mới được dùng
    const { data: prof } = await admin.from("nh_profiles").select("is_owner").eq("id", u.user.id).maybeSingle();
    if (!prof?.is_owner) {
      const { data: mem } = await admin.from("nh_members").select("role").eq("restaurant_id", restaurant_id).eq("user_id", u.user.id).maybeSingle();
      if (!mem) return json({ error: "forbidden" }, 403);
    }
    if (!files?.length || files.length > 8) return json({ error: "invalid_input" }, 400);
    let map: Record<string, string> = {};
    if (kind === "zbon") {
      const { data: r } = await admin.from("nh_restaurants").select("pos_payment_map").eq("id", restaurant_id).maybeSingle();
      map = r?.pos_payment_map || {};
    }

    let menu = "";
    if (kind === "kasse") {
      const { data: arts } = await admin.from("nh_inv_articles").select("number, name, price_gross, tax_rate, is_lunch").eq("restaurant_id", restaurant_id).eq("archived", false).order("number").limit(1500);
      const seen = new Set<string>();
      menu = (arts || []).filter((a) => a.name).map((a) => `${a.number ?? "-"} | ${a.name}${a.is_lunch ? " (Mittag)" : ""} | ${fmtPrice(a.price_gross)} | ${Number(a.tax_rate)}%`)
        .filter((l) => (seen.has(l) ? false : (seen.add(l), true))).join("\n");
    }

    const content: Anthropic.ContentBlockParam[] = files.map((f) =>
      f.type === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: f.data } }
        : { type: "image", source: { type: "base64", media_type: (["image/png", "image/webp", "image/gif"].includes(f.type) ? f.type : "image/jpeg") as "image/jpeg", data: f.data } });
    content.push({ type: "text", text: kind === "zbon" ? PROMPT_Z(map) : kind === "segment" ? PROMPT_SEG(pages || 0) : kind === "kasse" ? PROMPT_KASSE + (menu ? MENU_HINT(menu) : "") : PROMPT_INV });

    const client = new Anthropic({ apiKey: key });
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: kind === "kasse" ? 16000 : 8000,
      thinking: { type: "between_tools" },
      output_config: { effort: kind === "kasse" ? "high" : "medium", format: { type: "json_schema", schema: kind === "zbon" ? ZBON : kind === "segment" ? SEGMENT : kind === "kasse" ? KASSE : INVOICE } },
      messages: [{ role: "user", content }],
    } as never) as Anthropic.Message;
    if (msg.stop_reason === "refusal" || msg.stop_reason === "max_tokens") return json({ error: msg.stop_reason }, 502);
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return json({ result: JSON.parse(text), usage: msg.usage, model: MODEL });
  } catch (e) {
    const status = (e as { status?: number })?.status;
    return json({ error: "ai_failed", status, message: String((e as Error)?.message || e).slice(0, 500) }, 502);
  }
});
