// Access and roles.
//  - Owner: holds APP_PASSCODE. Approves phones, sets each one's role, renames supervisors.
//  - Manager phone (approved, role "manager"): sees, exports and stops all hires.
//  - Supervisor phone (approved, role "supervisor"): only its own hires (kept on the phone; never listed here).
// A phone asks once with its own random token; only the token's hash is stored.
// Secret: APP_PASSCODE. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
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
const ROLES = ["supervisor", "manager"];
const REGIONS = ["riyadh", "makkah", "madinah", "qassim", "eastern", "asir", "tabuk", "hail", "northern", "jazan", "najran", "baha", "jouf"];
const MAX_PENDING = 100; // stops a flood of fake requests

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const validToken = (t: unknown): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t);

async function deviceByToken(token: unknown) {
  if (!validToken(token)) return null;
  const { data, error } = await db.from("devices").select("id,name,status,role,region").eq("token_hash", await sha256(token)).maybeSingle();
  if (error) throw error;
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { action } = body;

    // ----- any phone: ask for access / check status -----
    if (action === "status" || action === "register") {
      if (!validToken(body.device_token)) return json({ ok: false, error: "bad_request" });
      const dev = await deviceByToken(body.device_token);
      if (dev || action === "status") return json({ ok: true, status: dev?.status ?? "none", name: dev?.name ?? "", role: dev?.role ?? "", region: dev?.region ?? "" });

      const name = String(body.name ?? "").trim().slice(0, 60);
      if (name.length < 2) return json({ ok: false, error: "bad_request" });
      const { count } = await db.from("devices").select("id", { count: "exact", head: true }).eq("status", "pending");
      if ((count ?? 0) >= MAX_PENDING) return json({ ok: false, error: "busy" });
      const { error } = await db.from("devices").insert({ token_hash: await sha256(body.device_token), name, info: String(body.info ?? "").slice(0, 160) });
      if (error) throw error;
      return json({ ok: true, status: "pending", name, role: "" });
    }

    // ----- who is calling -----
    const owner = !!body.passcode && body.passcode === Deno.env.get("APP_PASSCODE");
    let manager = false;
    if (!owner) {
      const dev = await deviceByToken(body.device_token);
      manager = dev?.status === "approved" && dev.role === "manager";
    }
    if (!owner && !manager) return json({ ok: false, error: "unauthorized" });

    // ----- owner or manager: all hires -----
    if (action === "employees") {
      const { data, error } = await db.from("employees")
        .select("id,name_ar,name_en,id_number,doc_type,nationality,occupation,birth_date,employer,religion,issue_place,bank_holder,bank_name,account_number,iban,start_date,started_with,stop_date,location,notes,supervisor,region,bank_holder_differs,created_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, employees: data });
    }
    if (action === "stop") {
      if (!UUID.test(body.id) || !DATE.test(body.stop_date ?? "")) return json({ ok: false, error: "bad_request" });
      const { data: cur, error } = await db.from("employees").select("start_date").eq("id", body.id).maybeSingle();
      if (error) throw error;
      if (!cur) return json({ ok: false, error: "bad_request" });
      if (cur.start_date && body.stop_date < cur.start_date) return json({ ok: false, error: "bad_dates" });
      const { error: e2 } = await db.from("employees").update({ stop_date: body.stop_date, updated_at: new Date().toISOString() }).eq("id", body.id);
      if (e2) throw e2;
      return json({ ok: true });
    }

    // ----- owner only: phones and roles -----
    if (!owner) return json({ ok: false, error: "unauthorized" });
    if (action === "list") {
      const { data, error } = await db.from("devices").select("id,name,info,status,role,region,created_at,decided_at,last_seen").order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, devices: data });
    }
    if (action === "decide") {
      // Approve with a role, or reject / revoke.
      if (!UUID.test(body.id) || !["approved", "rejected"].includes(body.status)) return json({ ok: false, error: "bad_request" });
      const patch: Record<string, string> = { status: body.status, decided_at: new Date().toISOString() };
      if (body.status === "approved") {
        patch.role = ROLES.includes(body.role) ? body.role : "supervisor";
        if (REGIONS.includes(body.region)) patch.region = body.region;
      }
      const { error } = await db.from("devices").update(patch).eq("id", body.id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "region") {
      // Move a phone to another region. Hires already saved keep the region they were entered in;
      // its hires that had no region yet take the new one.
      if (!UUID.test(body.id) || !REGIONS.includes(body.region)) return json({ ok: false, error: "bad_request" });
      const { error } = await db.from("devices").update({ region: body.region }).eq("id", body.id);
      if (error) throw error;
      const { error: e2 } = await db.from("employees").update({ region: body.region }).eq("device_id", body.id).is("region", null);
      if (e2) throw e2;
      return json({ ok: true });
    }
    if (action === "rename") {
      // Rename a supervisor; their saved hires follow the new name.
      const name = String(body.name ?? "").trim().slice(0, 60);
      if (!UUID.test(body.id) || name.length < 2) return json({ ok: false, error: "bad_request" });
      const { error } = await db.from("devices").update({ name }).eq("id", body.id);
      if (error) throw error;
      const { error: e2 } = await db.from("employees").update({ supervisor: name }).eq("device_id", body.id);
      if (e2) throw e2;
      return json({ ok: true });
    }
    return json({ ok: false, error: "bad_request" });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
