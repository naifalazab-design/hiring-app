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
  riyadh: "central", kharj: "central", buraidah: "central", hail: "central", dawadmi: "central",
  jeddah: "west", makkah: "west", madinah: "west", tabuk: "west", taif: "west", yanbu: "west", rabigh: "west", umluj: "west",
  hanakiya: "west", alula: "west", haram_makkah: "west", haram_madinah: "west",
  dammam: "east", jubail: "east", arar: "east", hafer: "east", hofuf: "east", khafji: "east", qurayyat: "east",
  rafha: "east", sakaka: "east", tabarjal: "east", turaif: "east",
  asir: "south", jizan: "south", baha: "south", najran: "south",
};
// What a user may see or do (yes/no), set by the owner per device. Unset items follow the user's level.
const PERM_KEYS = ["gps", "pdf", "dash", "edit", "stop", "export", "target"];
const PERM_DEFAULTS: Record<string, Record<string, boolean>> = {
  supervisor: { gps: false, pdf: true, dash: false, edit: false, stop: true, export: false, target: false },
  manager: { gps: false, pdf: true, dash: true, edit: true, stop: true, export: true, target: false },
};
const permsOf = (d: { role?: string | null; perms?: Record<string, boolean> | null } | null) =>
  ({ ...PERM_DEFAULTS[d?.role === "manager" ? "manager" : "supervisor"], ...(d?.perms ?? {}) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

// Allowed callers: the manager (APP_PASSCODE) or a phone the manager approved.
async function authorize(body: { passcode?: string; device_token?: string }) {
  if (body.passcode && body.passcode === Deno.env.get("APP_PASSCODE")) return { admin: true, device: null };
  if (typeof body.device_token !== "string" || !/^[0-9a-f]{64}$/.test(body.device_token)) return null;
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.device_token));
  const hash = [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, "0")).join("");
  const { data } = await db.from("devices").select("id,name,status,region,role,perms").eq("token_hash", hash).maybeSingle();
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

// Hiring target: the city's own, else the whole region's. Actual = hires at work today (not stopped).
async function targetFor(region: string, district: string | null) {
  const { data: rows, error } = await db.from("targets").select("key,region,district,target").eq("region", region);
  if (error) throw error;
  const t = (rows ?? []).find((x) => district && x.district === district) ?? (rows ?? []).find((x) => !x.district);
  if (!t) return null;
  const today = new Date().toISOString().slice(0, 10);
  let q = db.from("employees").select("id", { count: "exact", head: true }).eq("region", region).or(`stop_date.is.null,stop_date.gt.${today}`);
  if (t.district) q = q.eq("district", t.district);
  const { count, error: e2 } = await q;
  if (e2) throw e2;
  return { key: t.key, region, district: t.district, target: t.target, actual: count ?? 0 };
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
    // Rule: only the owner works across regions. A phone must be linked to a person (and so to a region).
    if (who.device && !who.device.region) return json({ ok: false, error: "no_region" });
    const can = who.device ? permsOf(who.device) : null;   // null = the owner (everything)

    // The city may change, but only to another city of the same region.
    const cityIn = (region: string | null, fallback: string | null) => region && DISTRICT_REGION[record.district] === region ? record.district : fallback;

    // Normal users may change only the stop date (and the city, inside the hire's region) of a hire they entered;
    // management-level phones may edit any hire (of their region, if linked); the owner may change anything.
    let editing: { device_id: string | null; supervisor: string | null } | null = null;
    if (who.device) {
      const { data: cur, error: e0 } = await db.from("employees").select("id,id_number,name_ar,name_en,start_date,stop_date,stopped_at,device_id,supervisor,region,district").eq("id", record.id).maybeSingle();
      if (e0) throw e0;
      if (cur && who.device.role === "manager" && can!.edit) {
        if (cur.region !== who.device.region) return json({ ok: false, error: "wrong_region" });
        editing = cur;   // full edit below; the hire keeps the phone and name that entered it
      } else if (cur) {
        if (!can!.stop) return json({ ok: false, error: "no_permission" });
        if (cur.device_id !== who.device.id && !(who.device.role === "manager" && cur.region === who.device.region)) return json({ ok: false, error: "unauthorized" });
        const district = cityIn(cur.region, cur.district);
        const stop = /^\d{4}-\d{2}-\d{2}$/.test(record.stop_date ?? "") ? record.stop_date : null;
        if (stop && cur.start_date && stop < cur.start_date) return json({ ok: false, error: "bad_dates" });
        const dup = await findOverlap({ ...cur, stop_date: stop } as Record<string, string | null>);
        if (dup) return json({ ok: false, error: "duplicate", existing: { name: dup.name_ar || dup.name_en, id_number: dup.id_number, start_date: dup.start_date, stop_date: dup.stop_date, supervisor: dup.supervisor } });
        const now = new Date().toISOString();
        const stopped_at = stop === cur.stop_date ? cur.stopped_at : stop ? now : null;
        const { error } = await db.from("employees").update({ stop_date: stop, stopped_at, district, updated_at: now }).eq("id", record.id);
        if (error) throw error;
        return json({ ok: true, stop_only: true });
      }
    }

    const row: Record<string, string | null> = { id: record.id, updated_at: new Date().toISOString() };
    for (const k of TEXT) row[k] = String(record[k] ?? "").trim() || null;
    for (const k of DATES) row[k] = /^\d{4}-\d{2}-\d{2}$/.test(record[k] ?? "") ? record[k] : null;
    (row as Record<string, unknown>).bank_holder_differs = record.bank_holder_differs === "yes";
    // Channel (MT / TT / WH): needed for a new hire; an older hire without one keeps what it has.
    const channel = ["MT", "TT", "WH"].includes(String(record.channel ?? "").toUpperCase()) ? String(record.channel).toUpperCase() : null;
    if (channel) row.channel = channel;
    // "Started with" is picked from the staff roster (the people who add employees).
    // The hire's region always follows that person; its city defaults to theirs.
    // "supervisor" stays the name of the approved phone that entered the hire.
    let staff: { id: string; name: string; region: string; district: string } | null = null;
    if (UUID.test(record.staff_id ?? "")) {
      const { data, error: e1 } = await db.from("staff").select("id,name,region,district").eq("id", record.staff_id).maybeSingle();
      if (e1) throw e1;
      staff = data;
    }
    // Hiring rule: nothing is saved unless the hire is complete. Every missing item is reported back.
    const { data: had, error: e2 } = await db.from("employees").select("id_image_path,bank_image_path,stop_date,stopped_at").eq("id", record.id).maybeSingle();
    if (e2) throw e2;
    const missing: string[] = [];
    if (!row.name_ar && !row.name_en) missing.push("name");
    if (!row.id_number) missing.push("id_number");
    if (!id_image && !had?.id_image_path) missing.push("id_image");
    if (!bank_image && !had?.bank_image_path) missing.push("bank_image");
    if (!row.iban) missing.push("iban");
    // Saudi mobile: kept as 05XXXXXXXX (also accepts +9665..., 9665..., 5...).
    const digits = String(record.phone ?? "").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
    const m = digits.match(/^(?:00966|966|0)?(5\d{8})$/);
    row.phone = m ? "0" + m[1] : null;
    if (!digits) missing.push("phone"); else if (!m) missing.push("bad_phone");
    if (!staff) missing.push("started_with");
    if (!row.start_date) missing.push("start_date");
    if (!had && !channel) missing.push("channel");
    // Location: required for a new hire only when the owner turned "GPS" on for this user; otherwise kept if sent.
    const g = record.geo ?? {};
    const geoOk = [g.lat, g.lng].every((v) => typeof v === "number" && Number.isFinite(v)) && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180;
    if (!had && can?.gps && !geoOk) missing.push("location_gps");
    if (missing.length) return json({ ok: false, error: "missing", missing });

    // Rule: one bank account belongs to one person. The same account may come back only for the same person (a re-hire).
    const ibanN = row.iban!.replace(/\s/g, "").toUpperCase(), acctN = String(row.account_number ?? "").replace(/\D/g, "");
    const sameBank: { id_number: string | null }[] = [];
    for (const [col, v] of [["iban_norm", ibanN], ["account_norm", acctN]]) {
      if (!v) continue;
      const { data, error: e3 } = await db.from("employees").select("id_number").neq("id", row.id!).eq(col, v);
      if (e3) throw e3;
      sameBank.push(...(data ?? []));
    }
    if (sameBank.some((m) => norm(m.id_number) !== norm(row.id_number))) return json({ ok: false, error: "bank_taken" });

    const s = staff!;
    if (!had && geoOk) Object.assign(row, {
      geo_lat: g.lat, geo_lng: g.lng, geo_accuracy: typeof g.accuracy === "number" && Number.isFinite(g.accuracy) ? Math.round(g.accuracy) : null,
      geo_at: new Date().toISOString(),
    });
    if (who.device) {
      // A phone hires only inside its own person's region.
      if (s.region !== who.device.region) return json({ ok: false, error: "wrong_region" });
      if (editing) { row.device_id = editing.device_id; row.supervisor = editing.supervisor; }
      else { row.device_id = who.device.id; row.supervisor = who.device.name; }
    } else row.supervisor = row.supervisor || "المدير";
    row.staff_id = s.id; row.started_with = s.name; row.region = s.region;
    row.district = cityIn(s.region, s.district);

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
    // When the hire was stopped (the daily report shows stops in red).
    (row as Record<string, unknown>).stopped_at = row.stop_date === (had?.stop_date ?? null) ? (had?.stopped_at ?? null) : row.stop_date ? row.updated_at : null;
    if (id_image) row.id_image_path = await upload(`${record.id}/id.jpg`, id_image);
    if (bank_image) row.bank_image_path = await upload(`${record.id}/bank.jpg`, bank_image);

    const { error } = await db.from("employees").upsert(row);
    if (error) throw error;
    // Target vs actual for the hire's city (or whole region), for the owner and management with the dashboard.
    const showTarget = !who.device || (who.device.role === "manager" && can!.dash);
    return json({ ok: true, target: showTarget ? await targetFor(row.region!, row.district) : null });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
