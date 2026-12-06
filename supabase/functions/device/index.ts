// Device access requests. A phone asks once with its own random token; the manager
// (who alone holds APP_PASSCODE) approves or rejects it. Only the token's hash is stored.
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
const MAX_PENDING = 100; // stops a flood of fake requests

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const validToken = (t: unknown): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { action } = body;

    // ----- phone side -----
    if (action === "status" || action === "register") {
      if (!validToken(body.device_token)) return json({ ok: false, error: "bad_request" });
      const hash = await sha256(body.device_token);
      const { data: dev, error } = await db.from("devices").select("id,name,status").eq("token_hash", hash).maybeSingle();
      if (error) throw error;
      if (dev || action === "status") return json({ ok: true, status: dev?.status ?? "none", name: dev?.name ?? "" });

      const name = String(body.name ?? "").trim().slice(0, 60);
      if (name.length < 2) return json({ ok: false, error: "bad_request" });
      const { count } = await db.from("devices").select("id", { count: "exact", head: true }).eq("status", "pending");
      if ((count ?? 0) >= MAX_PENDING) return json({ ok: false, error: "busy" });
      const { error: e2 } = await db.from("devices").insert({ token_hash: hash, name, info: String(body.info ?? "").slice(0, 160) });
      if (e2) throw e2;
      return json({ ok: true, status: "pending", name });
    }

    // ----- manager side -----
    if (!body.passcode || body.passcode !== Deno.env.get("APP_PASSCODE")) return json({ ok: false, error: "unauthorized" });
    if (action === "list") {
      const { data, error } = await db.from("devices").select("id,name,info,status,created_at,decided_at,last_seen").order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, devices: data });
    }
    if (action === "employees") {
      // Everyone hired, from all supervisors (no photos), for the dashboard and exports.
      const { data, error } = await db.from("employees")
        .select("id,name_ar,name_en,id_number,doc_type,nationality,occupation,birth_date,employer,religion,issue_place,bank_holder,bank_name,account_number,iban,start_date,started_with,stop_date,location,notes,supervisor,bank_holder_differs,created_at")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, employees: data });
    }
    if (action === "stop") {
      // Manager stops any hire on a given date (on or after its start date).
      if (!UUID.test(body.id) || !/^\d{4}-\d{2}-\d{2}$/.test(body.stop_date ?? "")) return json({ ok: false, error: "bad_request" });
      const { data: cur, error } = await db.from("employees").select("start_date").eq("id", body.id).maybeSingle();
      if (error) throw error;
      if (!cur) return json({ ok: false, error: "bad_request" });
      if (cur.start_date && body.stop_date < cur.start_date) return json({ ok: false, error: "bad_dates" });
      const { error: e2 } = await db.from("employees").update({ stop_date: body.stop_date, updated_at: new Date().toISOString() }).eq("id", body.id);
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
    if (action === "decide") {
      if (!UUID.test(body.id) || !["approved", "rejected"].includes(body.status)) return json({ ok: false, error: "bad_request" });
      const { error } = await db.from("devices").update({ status: body.status, decided_at: new Date().toISOString() }).eq("id", body.id);
      if (error) throw error;
      return json({ ok: true });
    }
    return json({ ok: false, error: "bad_request" });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
