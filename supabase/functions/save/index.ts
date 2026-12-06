// Saves (insert or update) one employee and their photos.
// Secret: APP_PASSCODE. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from "npm:@supabase/supabase-js@2.119.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

const TEXT = ["name_ar", "name_en", "id_number", "doc_type", "nationality", "occupation", "employer", "religion", "issue_place",
  "bank_holder", "bank_name", "account_number", "iban", "started_with", "location", "notes", "supervisor"];
const DATES = ["birth_date", "start_date", "stop_date"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function upload(path: string, dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  const { error } = await db.storage.from("onboarding").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
  if (error) throw error;
  return path;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { passcode, record, id_image, bank_image } = await req.json();
    if (!passcode || passcode !== Deno.env.get("APP_PASSCODE")) return json({ ok: false, error: "unauthorized" });
    if (!record || !UUID.test(record.id)) return json({ ok: false, error: "bad_request" });

    const row: Record<string, string | null> = { id: record.id, updated_at: new Date().toISOString() };
    for (const k of TEXT) row[k] = String(record[k] ?? "").trim() || null;
    for (const k of DATES) row[k] = /^\d{4}-\d{2}-\d{2}$/.test(record[k] ?? "") ? record[k] : null;
    (row as Record<string, unknown>).bank_holder_differs = record.bank_holder_differs === "yes";

    // Hiring rule: 18 or older on the start date (checked when both dates are known).
    if (row.birth_date && row.start_date) {
      const b = new Date(row.birth_date), s = new Date(row.start_date);
      const eighteenth = new Date(Date.UTC(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate()));
      if (s < eighteenth) return json({ ok: false, error: "under_age" });
    }
    if (id_image) row.id_image_path = await upload(`${record.id}/id.jpg`, id_image);
    if (bank_image) row.bank_image_path = await upload(`${record.id}/bank.jpg`, bank_image);

    const { error } = await db.from("employees").upsert(row);
    if (error) throw error;
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
