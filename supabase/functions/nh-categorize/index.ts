// Gán nhóm hàng (danh mục con) cho dòng hoá đơn bằng AI. Khoá API trong Secrets: ANTHROPIC_API_KEY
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return json({ error: "no_key" }, 503);
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const token = (req.headers.get("Authorization") || "").replace("Bearer ", "");
    const { data: u } = await admin.auth.getUser(token);
    if (!u?.user) return json({ error: "not_authenticated" }, 401);
    const { restaurant_id, items } = await req.json() as { restaurant_id: string; items: { name: string; supplier?: string | null; rate?: number | null }[] };
    const { data: prof } = await admin.from("nh_profiles").select("is_owner").eq("id", u.user.id).maybeSingle();
    if (!prof?.is_owner) {
      const { data: mem } = await admin.from("nh_members").select("role").eq("restaurant_id", restaurant_id).eq("user_id", u.user.id).maybeSingle();
      if (!mem) return json({ error: "forbidden" }, 403);
    }
    if (!Array.isArray(items) || !items.length || items.length > 300) return json({ error: "invalid_input" }, 400);

    const { data: cats } = await admin.from("nh_categories").select("id, name_de, parent_id, skr_account");
    const parents = new Map((cats || []).filter((c) => !c.parent_id).map((c) => [c.id, c.name_de]));
    const subs = (cats || []).filter((c) => c.parent_id);
    if (!subs.length) return json({ error: "no_categories" }, 500);
    const names = subs.map((c) => c.name_de as string);
    const list = subs.map((c) => `- ${c.name_de} (${parents.get(c.parent_id) || ""}${c.skr_account ? `, Konto ${c.skr_account}` : ""})`).join("\n");

    const schema = {
      type: "object", additionalProperties: false, required: ["result"],
      properties: { result: { type: "array", items: { type: "object", additionalProperties: false, required: ["i", "group"], properties: {
        i: { type: "integer" },
        group: { anyOf: [{ type: "string", enum: names }, { type: "null" }] },
      } } } },
    };
    const lines = items.map((x, i) => `${i}. ${String(x.name).slice(0, 200)}${x.supplier ? ` | Lieferant: ${String(x.supplier).slice(0, 80)}` : ""}${x.rate != null ? ` | ${x.rate}%` : ""}`).join("\n");
    const prompt = `Ordne jede Rechnungsposition eines vietnamesisch-asiatischen Restaurants in Deutschland genau einer Warengruppe zu (Einkauf, Buchhaltung SKR03).
Warengruppen:
${list}

Regeln:
- Nach der Bedeutung des Artikels entscheiden, nicht nach Wortteilen (z.B. "Schweinebauch" ist Fleisch, nicht Wein; "Kokosmilch"/"Kondensmilch" in Dosen sind keine frischen Molkereiprodukte, "Weißburgunder" ist Wein).
- Vietnamesische Namen (z.B. "Gao" Reis, "Bun/Pho/Mi" Nudeln, "Nuoc Mam" Fischsauce, "Ot" Chili, "Rau" Gemüse) beachten; oft steht die deutsche Übersetzung nach "/".
- Tiefkühlware nur, wenn der Artikel gefroren/TK ist und keine spezifischere Lebensmittelgruppe besser passt (gefrorenes Fleisch = Fleisch).
- Miete, Nebenkosten, Strom, Werbung, Software, Telefon, Abfall usw.: die passende Non-Food-Gruppe. Reinigungsdienstleistungen: "Reinigung". Andere Dienstleistungen/Gebühren: "Sonstige Kosten". Verbrauchsmaterial für den Betrieb: "Sonstiger Betriebsbedarf".
- Liefer-/Logistik-/Transportpauschale, Energiepauschale: "Sonstiger Betriebsbedarf", außer es gibt eine passendere Gruppe.
- Wenn wirklich unklar: null.

Positionen:
${lines}`;

    const client = new Anthropic({ apiKey: key });
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 8000,
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      messages: [{ role: "user", content: prompt }],
    } as never) as Anthropic.Message;
    if (msg.stop_reason === "refusal" || msg.stop_reason === "max_tokens") return json({ error: msg.stop_reason }, 502);
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const res = (JSON.parse(text).result || []) as { i: number; group: string | null }[];
    const byName = new Map(subs.map((c) => [c.name_de, c.id]));
    const out: (string | null)[] = items.map(() => null);
    for (const r of res) if (r.i >= 0 && r.i < items.length && r.group) out[r.i] = byName.get(r.group) || null;
    return json({ result: out });
  } catch (e) {
    return json({ error: "ai_failed", message: String((e as Error)?.message || e).slice(0, 500) }, 502);
  }
});
