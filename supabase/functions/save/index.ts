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
// City (district) -> business region. A hire's region always follows its city.
const DISTRICT_REGION: Record<string, string> = {
  riyadh: "central", kharj: "central",
  jeddah: "west", makkah: "west", madinah: "west", tabuk: "west",
  dammam: "east", jubail: "east",
  asir: "south", jizan: "south", baha: "south", najran: "south",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// Allowed callers: the manager (APP_PASSCODE) or a phone the manager approved.
async function authorize(body: { passcode?: string; device_token?: string }) {
  if (body.passcode && body.passcode === Deno.env.get("APP_PASSCODE")) return { admin: true, device: null };
  if (typeof body.device_token !== "string" || !/^[0-9a-f]{64}$/.test(body.device_token)) return null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.device_token));
  const hash = [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
  const { data } = await db.from("devices").select("id,name,status,region,district").eq("token_hash", hash).maybeSingle();
  if (data?.status !== "approved") return null;
  await db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", data.id);
  return { admin: false, device: data };
}

// Same person = same ID number, or the same full name (Arabic or English, spelling variants evened out).
const norm = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFKC")
  .replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const FAR = "9999-12-31";
// Rule: one person can't be hired twice anywhere at the same time. A re-hire is allowed only
// for a period that doesn't overlap an earlier one (it must start after that one's stop date).
async function findOverlap(row: Record<string, string | null>) {
  const { data, error } = await db.from("employees").select("id,id_number,name_ar,name_en,start_date,stop_date,supervisor").neq("id", row.id!);
  if (error) throw error;
  const id = norm(row.id_number), ar = norm(row.name_ar), en = norm(row.name_en);
  const start = row.start_date || new Date().toISOString().slice(0, 10), stop = row.stop_date || FAR;
  return (data ?? []).find((m) => {
    const same = (id && norm(m.id_number) === id) || (ar && norm(m.name_ar) === ar) || (en && norm(m.name_en) === en);
    return same && start <= (m.stop_date || FAR) && (m.start_date || "0000-01-01") <= stop;
  });
}

async function upload(path: string, dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  const { error } = await db.storage.from("onboarding").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
  if (error) throw error;
  return path;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { record, id_image, bank_image } = body;
    const who = await authorize(body);
    if (!who) return json({ ok: false, error: "unauthorized" });
    if (!record || !UUID.test(record.id)) return json({ ok: false, error: "bad_request" });

    // A phone hires only inside its own region: the city may change, but only to another city of that region.
    let district: string | null = null;
    if (who.device) {
      if (!who.device.region) return json({ ok: false, error: "no_region" });
      district = DISTRICT_REGION[record.district] === who.device.region ? record.district : who.device.district;
      if (DISTRICT_REGION[district ?? ""] !== who.device.region) district = null;
    }

    // Supervisors may change only the stop date (and the city, inside their region) of a hire already saved;
    // the owner may change anything.
    if (who.device) {
      const { data: cur, error: e0 } = await db.from("employees").select("id,id_number,name_ar,name_en,start_date,device_id,region").eq("id", record.id).maybeSingle();
      if (e0) throw e0;
      if (cur) {
        if (cur.device_id !== who.device.id || (cur.region && cur.region !== who.device.region)) return json({ ok: false, error: "unauthorized" });
        const stop = /^\d{4}-\d{2}-\d{2}$/.test(record.stop_date ?? "") ? record.stop_date : null;
        if (stop && cur.start_date && stop < cur.start_date) return json({ ok: false, error: "bad_dates" });
        const dup = await findOverlap({ ...cur, stop_date: stop } as Record<string, string | null>);
        if (dup) return json({ ok: false, error: "duplicate", existing: { name: dup.name_ar || dup.name_en, id_number: dup.id_number, start_date: dup.start_date, stop_date: dup.stop_date, supervisor: dup.supervisor } });
        const { error } = await db.from("employees").update({ stop_date: stop, region: who.device.region, district, updated_at: new Date().toISOString() }).eq("id", record.id);
        if (error) throw error;
        return json({ ok: true, stop_only: true });
      }
    }

    const row: Record<string, string | null> = { id: record.id, updated_at: new Date().toISOString() };
    for (const k of TEXT) row[k] = String(record[k] ?? "").trim() || null;
    for (const k of DATES) row[k] = /^\d{4}-\d{2}-\d{2}$/.test(record[k] ?? "") ? record[k] : null;
    (row as Record<string, unknown>).bank_holder_differs = record.bank_holder_differs === "yes";
    // The supervisor is the approved phone's name, not whatever the page sends.
    // Likewise the region is the person's region (from the staff roster), never what the page sends.
    if (who.device) { row.supervisor = who.device.name; row.device_id = who.device.id; row.region = who.device.region; row.district = district; }
    else {
      row.supervisor = row.supervisor || "المدير";
      // The owner may put a hire in any city; otherwise an edit keeps the saved one.
      if (DISTRICT_REGION[record.district]) { row.district = record.district; row.region = DISTRICT_REGION[record.district]; }
    }

    if (row.stop_date && row.start_date && row.stop_date < row.start_date) return json({ ok: false, error: "bad_dates" });
    // Hiring rule: 18 or older on the start date (checked when both dates are known).
    if (row.birth_date && row.start_date) {
      const b = new Date(row.birth_date), s = new Date(row.start_date);
      const eighteenth = new Date(Date.UTC(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate()));
      if (s < eighteenth) return json({ ok: false, error: "under_age" });
    }
    const dup = await findOverlap(row);
    if (dup) {
      return json({ ok: false, error: "duplicate", existing: {
        name: dup.name_ar || dup.name_en, id_number: dup.id_number, start_date: dup.start_date, stop_date: dup.stop_date, supervisor: dup.supervisor,
      } });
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
