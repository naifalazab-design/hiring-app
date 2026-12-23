// RRs Database download colours (owner's rule, 2026-12-21; 24 hours always since 2026-12-23): the file colours what changed in the last 24 hours
// (from the moment each one happened). This returns, per hire the caller may see, the fields edited in that window
// (field names only, no values); the app colours new hires (green), terminations (red) and edits (yellow) on the
// ID Number cell, and each edited cell yellow. Each download is still recorded in rrs_pulls.
// Who may call: the owner (passcode) or an approved phone with the "export" permission, for what it may see
// (same rules as the device function: its region, every region for Kingdom-wide management, or only its own hires).
import { createClient } from "npm:@supabase/supabase-js@2.119.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const BASE = {
  supervisor: { export: false, all_region: false },
  manager: { export: true, all_region: true },
} as Record<string, Record<string, boolean>>;

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    let who = "owner", region: string | null = null, ownDevice: string | null = null;
    let owner = false;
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
      const { data: dev, error } = await db.from("devices").select("id,status,role,region,perms,expires_at,kingdom").eq("token_hash", await sha256(t)).maybeSingle();
      if (error) throw error;
      if (dev?.status !== "approved" || (dev.expires_at && Date.parse(dev.expires_at) < Date.now())) return json({ ok: false, error: "unauthorized" });
      if (!dev.region) return json({ ok: false, error: "no_region" });
      const { data: s } = await db.from("app_settings").select("config").eq("id", 1).maybeSingle();
      const role = dev.role === "manager" ? "manager" : "supervisor";
      const p = { ...BASE[role], ...(s?.config?.defaults?.[role] ?? {}), ...(dev.perms ?? {}) };
      if (!p.export) return json({ ok: false, error: "no_permission" });
      region = dev.kingdom && dev.role === "manager" ? null : dev.region;
      if (!p.all_region && region) ownDevice = dev.id;
      who = dev.id;
    }
    const now = new Date().toISOString();
    const { data: prev, error: e1 } = await db.from("rrs_pulls").select("at").eq("who", who).maybeSingle();
    if (e1) throw e1;
    // Owner 2026-12-23: colours always cover the last 24 hours from each change (no longer "since the previous download"),
    // so a second download the same day still shows them. rrs_pulls is kept only as a record of downloads.
    void prev;
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    let q = db.from("employees").select("id");
    if (region) q = q.eq("region", region);
    if (ownDevice) q = q.eq("device_id", ownDevice);
    const { data: mine, error: e2 } = await q;
    if (e2) throw e2;
    const ok = new Set((mine ?? []).map((e) => e.id));
    const { data: log, error: e3 } = await db.from("audit_log").select("row_id,changed,actor").eq("tbl", "employees").eq("op", "UPDATE").gt("at", since).limit(5000);
    if (e3) throw e3;
    const edits: Record<string, string[]> = {}, by: Record<string, string[]> = {};
    // Owner's rule (2026-12-22): the file's last column names the account(s) that made the edits (a termination is the red, not an edit).
    const editorName = (a: unknown) => { const s = String(a ?? "").replace(/\s*\[[0-9a-f]+\]$/i, "").trim(); return !s || s === "owner" ? "Admin" : s; };
    for (const l of log ?? []) if (ok.has(l.row_id) && l.changed?.length) {
      edits[l.row_id] = [...new Set([...(edits[l.row_id] ?? []), ...l.changed])];
      if (!l.changed.includes("stopped_at")) by[l.row_id] = [...new Set([...(by[l.row_id] ?? []), editorName(l.actor)])];
    }
    if (body.mark !== false) {
      const { error: e4 } = await db.from("rrs_pulls").upsert({ who, at: now });
      if (e4) throw e4;
    }
    return json({ ok: true, since, edits, by });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
