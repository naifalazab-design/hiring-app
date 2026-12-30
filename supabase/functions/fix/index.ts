// Corrections by management (owner's rule, 2026-12-22): a management account may correct a wrong entry made by a
// normal user, on hires it may see (its own region, or every region for Kingdom-wide management):
//   - the employee's mobile, the start date (DOJ) and the stop date (DOT).
// A stop date set here for the first time is a termination (red in the files); changing an existing one is an edit
// (yellow). A hire that is already stopped cannot be changed at all. Every change is kept in audit_log with who made it
// (updated_by), and the daily report and the RRs download name that account in their "Edited By" column.
// Who may call: the owner (passcode) or an approved management phone.
import { createClient } from "npm:@supabase/supabase-js@2.119.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEASON = ["2026-12-01", "2027-03-31"];   // the hiring season (as on the hire form)
const FAR = "9999-12-31";
const digits = (s: unknown) => String(s ?? "").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
const norm = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFKC")
  .replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    let actor = "owner", region: string | null = null, owner = false, mine: string | null = null;
    if (typeof body.passcode === "string" && body.passcode) {
      // Owner passcode, with the same limit on wrong tries per address (8 per 15 minutes).
      const ip = ipOf(req);
      const { count } = await db.from("auth_fail").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", new Date(Date.now() - 15 * 60e3).toISOString());
      if ((count ?? 0) >= 8) return json({ ok: false, error: "too_many_tries" });
      owner = (await sha256(body.passcode)) === (await sha256(Deno.env.get("APP_PASSCODE") ?? "\u0000"));
      if (!owner) { await db.from("auth_fail").insert({ ip }); return json({ ok: false, error: "unauthorized" }); }
    }
    if (!owner) {
      const t = body.device_token;
      if (typeof t !== "string" || !/^[0-9a-f]{64}$/.test(t)) return json({ ok: false, error: "unauthorized" });
      const { data: dev, error } = await db.from("devices").select("id,name,status,role,region,expires_at,kingdom").eq("token_hash", await sha256(t)).maybeSingle();
      if (error) throw error;
      if (dev?.status !== "approved" || (dev.expires_at && Date.parse(dev.expires_at) < Date.now())) return json({ ok: false, error: "unauthorized" });
      if (!dev.region) return json({ ok: false, error: "no_region" });
      // Owner 2026-12-30: a normal user may correct only the start date, and only on a hire its own phone entered.
      if (dev.role !== "manager") {
        if (["phone", "stop_date", "stop_reason", "uniform_returned"].some((k) => k in body) || !("start_date" in body)) return json({ ok: false, error: "no_permission" });
        mine = dev.id;
      }
      region = dev.kingdom ? null : dev.region;
      actor = `${dev.name} [${String(dev.id).slice(0, 8)}]`;
      await db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", dev.id);
    }

    if (!UUID.test(body.id ?? "")) return json({ ok: false, error: "bad_request" });
    const { data: cur, error: e0 } = await db.from("employees").select("id,region,id_number,name_ar,name_en,phone,start_date,stop_date,stopped_at,stop_type,device_id").eq("id", body.id).maybeSingle();
    if (e0) throw e0;
    if (!cur) return json({ ok: false, error: "not_found" });
    if (region && cur.region !== region) return json({ ok: false, error: "no_permission" });
    if (mine && cur.device_id !== mine) return json({ ok: false, error: "no_permission" });
    // Owner's rule (2026-12-22): a stopped hire (terminated or replaced) is locked for everyone; bring the person back
    // with a new hire using the same ID (from the day after the stop date). The database enforces this too.
    if (cur.stop_date) return json({ ok: false, error: "stopped_locked" });

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {};
    // Mobile: a Saudi mobile, kept as 05XXXXXXXX.
    if ("phone" in body) {
      const m = digits(body.phone).match(/^(?:00966|966|0)?(5\d{8})$/);
      if (!m) return json({ ok: false, error: "missing", missing: ["bad_phone"] });
      if ("0" + m[1] !== cur.phone) patch.phone = "0" + m[1];
    }
    const start = "start_date" in body ? body.start_date : cur.start_date;
    const stop = "stop_date" in body ? (body.stop_date || null) : cur.stop_date;
    for (const d of [start, stop]) if (d && (!DATE.test(d) || d < SEASON[0] || d > SEASON[1])) return json({ ok: false, error: "bad_dates" });
    if (!start) return json({ ok: false, error: "missing", missing: ["start_date"] });
    if (stop && stop < start) return json({ ok: false, error: "bad_dates" });
    if (start !== cur.start_date) patch.start_date = start;
    if (stop !== (cur.stop_date ?? null)) {
      if (!stop) return json({ ok: false, error: "stop_locked" });   // undoing a stop is for the owner only
      patch.stop_date = stop;
      if (!cur.stop_date) {   // a new termination: a reason is required (owner's rule 2026-12-22)
        const reason = String(body.stop_reason ?? "").trim().slice(0, 160);
        if (reason.length < 3) return json({ ok: false, error: "missing", missing: ["stop_reason"] });
        // Owner 2026-12-28: did the employee hand the uniform back (yes / no, required)
        const u = body.uniform_returned, returned = u === true || u === "yes" ? true : u === false || u === "no" ? false : null;
        if (returned === null) return json({ ok: false, error: "missing", missing: ["uniform_returned"] });
        Object.assign(patch, { stopped_at: now, stop_type: "stop", stop_reason: reason, uniform_returned: returned });
      }
    }
    if (!Object.keys(patch).length) return json({ ok: true, unchanged: true });

    // The same person (ID, name or mobile) may not be at work twice over the same days.
    if ("start_date" in patch || "stop_date" in patch || "phone" in patch) {
      const { data: others, error: e1 } = await db.from("employees").select("id,id_number,name_ar,name_en,phone,region,start_date,stop_date,supervisor").neq("id", cur.id);
      if (e1) throw e1;
      const id = norm(cur.id_number), ar = norm(cur.name_ar), en = norm(cur.name_en), ph = digits(patch.phone ?? cur.phone).slice(-9);
      const dup = (others ?? []).find((m) => {
        const same = (id && norm(m.id_number) === id) || (ar && norm(m.name_ar) === ar) || (en && norm(m.name_en) === en)
          || (ph.length === 9 && digits(m.phone).slice(-9) === ph);
        return same && start <= (m.stop_date || FAR) && (m.start_date || "0000-01-01") <= (stop || FAR);
      });
      if (dup) return json({ ok: false, error: "duplicate", existing: { name: dup.name_ar || dup.name_en, id_number: dup.id_number, region: dup.region,
        start_date: dup.start_date, stop_date: dup.stop_date, supervisor: dup.supervisor } });
    }

    const { error } = await db.from("employees").update({ ...patch, updated_at: now, updated_by: actor }).eq("id", cur.id);
    if (error) throw error;
    return json({ ok: true, changed: Object.keys(patch).filter((k) => !["stopped_at", "stop_type", "stop_reason", "uniform_returned"].includes(k)) });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
