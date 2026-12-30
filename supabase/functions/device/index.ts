// Access and roles.
//  - Owner: holds APP_PASSCODE. Approves phones; may also link a phone to a person on the staff roster.
//  - The staff roster (the people who add employees) feeds the "supervisor" list on the form;
//    each hire's region and city follow the supervisor chosen there.
//  - A linked phone takes its name, region and city from its person.
//    The access level is set by the owner only (not by job title): "manager" (management) or "supervisor" (normal user).
//    What each user may see or do follows the owner's system settings (defaults per level, see app_settings) or the
//    owner's choice for that user. Only the owner sees more than one region; other phones see their own region at most
//    ("all_region"), otherwise only the hires they entered. A phone must be linked to a region to work.
// Activation codes (owner): a phone can open the app with a code instead of waiting for approval. The user must type
// their name and pick their region; the code then belongs to that phone only, and access ends when the code's period ends.
// A phone asks once with its own random token (with the user's name and mobile); only the token's hash is stored.
// Contracts and personal data are never sent to the hired employee.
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
const MAX_PENDING = 100; // stops a flood of fake requests
// City (district) -> business region, for the staff page.
const DISTRICT_REGION: Record<string, string> = {
  riyadh: "central", kharj: "central", buraidah: "central", hail: "central", dawadmi: "central",
  jeddah: "west", makkah: "west", madinah: "west", tabuk: "west", taif: "west", yanbu: "west", rabigh: "west", umluj: "west",
  hanakiya: "west", alula: "west", haram_makkah: "west", haram_madinah: "west",
  dammam: "east", jubail: "east", arar: "east", hafer: "east", hofuf: "east", khafji: "east", qurayyat: "east",
  rafha: "east", sakaka: "east", tabarjal: "east", turaif: "east",
  asir: "south", jizan: "south", baha: "south", najran: "south",
  unaizah: "central", majmaah: "central", quwayiyah: "central", afif: "central", aflaj: "central", nabhaniyah: "central",
  jeddah_south: "west", haram_makkah_east: "west",
  khamis: "south", muhail: "south", namas: "south", bisha: "south", darb: "south", baljurashi: "south", mikhwah: "south",
  qunfudah: "south", sharurah: "south", wadi_dawasir: "south",
};
const MANAGER_TITLES = ["area manager", "field manager"];
const REGION_CODES = ["central", "west", "east", "south"];
// A region's main city: the city given to a user's own entry on the "started with" list when they activate.
const REGION_MAIN: Record<string, string> = { central: "riyadh", west: "jeddah", east: "dammam", south: "asir" };
// Activation codes: 8 letters/digits without look-alikes (0/O, 1/I/L), shown as XXXX-XXXX.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newCode() {
  let s = "";
  while (s.length < 8) {
    const b = crypto.getRandomValues(new Uint8Array(16));
    for (const x of b) if (x < 248 && s.length < 8) s += CODE_CHARS[x % 31];
  }
  return s;
}
const ipOf = (req: Request) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
async function tooManyFails(ip: string) {
  const { count } = await db.from("auth_fail").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", new Date(Date.now() - 15 * 60e3).toISOString());
  return (count ?? 0) >= 8;
}
// What a user may see or do (yes/no). Each level's defaults are set by the owner in the system settings;
// the owner can also turn any item on or off for one user. "edit" and "target" are for management only.
// "approve": may see new access requests and approve or refuse them (set by the owner per user, management only).
const PERM_KEYS = ["gps", "pdf", "docs", "stop", "dash", "export", "all_region", "edit", "target", "approve"];
const BASE_DEFAULTS: Record<string, Record<string, boolean>> = {
  supervisor: { gps: false, pdf: true, docs: true, stop: true, dash: false, export: false, all_region: false, edit: false, target: false, approve: false },
  manager: { gps: false, pdf: true, docs: true, stop: true, dash: true, export: true, all_region: true, edit: true, target: false, approve: false },
};
const MGR_ONLY = ["edit", "target", "approve"];
// System settings (owner): GPS for everyone / per user / off, how far back and ahead dates may go, and the locks.
// replace_days: how many days from the start date a new hire may be "replaced" (ended and linked to the next hire) instead of stopped.
type Cfg = { gps: string; back_days: number; ahead_start: number; ahead_stop: number; lock_core: boolean; stop_once: boolean; bank_shared: boolean; replace_days: number; defaults: Record<string, Record<string, boolean>> };
const CFG_BASE = { gps: "per_user", back_days: 7, ahead_start: 60, ahead_stop: 30, lock_core: true, stop_once: true, bank_shared: false, replace_days: 5 };
async function loadCfg(): Promise<Cfg> {
  const { data } = await db.from("app_settings").select("config").eq("id", 1).maybeSingle();
  const c = (data?.config ?? {}) as Partial<Cfg>;
  return { ...CFG_BASE, ...c, defaults: {
    supervisor: { ...BASE_DEFAULTS.supervisor, ...(c.defaults?.supervisor ?? {}) },
    manager: { ...BASE_DEFAULTS.manager, ...(c.defaults?.manager ?? {}) },
  } } as Cfg;
}
function permsOf(d: { role?: string | null; perms?: Record<string, boolean> | null } | null, cfg: Cfg) {
  const role = d?.role === "manager" ? "manager" : "supervisor";
  const p: Record<string, boolean> = { ...cfg.defaults[role], ...(d?.perms ?? {}) };
  if (role !== "manager") for (const k of MGR_ONLY) p[k] = false;
  if (cfg.gps === "off") p.gps = false; else if (cfg.gps === "all") p.gps = true;
  return p;
}
// Saudi mobile kept as 05XXXXXXXX ("" = none, null = invalid).
function saPhone(v: unknown): string | null {
  const d = String(v ?? "").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
  if (!d) return "";
  const m = d.match(/^(?:00966|966|0)?(5\d{8})$/);
  return m ? "0" + m[1] : null;
}

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const validToken = (t: unknown): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t);
// Saudi date (UTC+3), shifted by n days.
const saDay = (n = 0) => new Date(Date.now() + 3 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

// Owner passcode, with a limit on wrong tries per address (8 per 15 minutes).
async function ownerCheck(req: Request, passcode: unknown): Promise<boolean | "locked"> {
  if (typeof passcode !== "string" || !passcode) return false;
  const ip = ipOf(req);
  if (await tooManyFails(ip)) return "locked";
  if ((await sha256(passcode)) === (await sha256(Deno.env.get("APP_PASSCODE") ?? "\u0000"))) return true;
  await db.from("auth_fail").insert({ ip });
  return false;
}
// Who looked at personal documents is kept in the change log.
const logView = (row_id: string, actor: string, what: string) =>
  db.from("audit_log").insert({ tbl: "employees", row_id, op: "VIEW", actor, changed: [what] });
// The person using a phone gives their name and mobile when asking for access (owner's rule: no employee number or e-mail).
// An employee number or e-mail sent by an older copy of the app is still kept if it looks right.
function profileOf(b: Record<string, unknown>) {
  const employee_no = String(b.employee_no ?? "").trim().slice(0, 30);
  const email = String(b.email ?? "").trim().toLowerCase().slice(0, 120);
  const phone = saPhone(b.phone);
  const missing: string[] = [];
  if (!phone) missing.push("phone");
  return { missing, row: { phone,
    employee_no: /^[A-Za-z0-9\-\/]{1,30}$/.test(employee_no) ? employee_no : null,
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null } };
}
const hasProfile = (d: { phone?: string | null } | null) => !!d?.phone;

async function deviceByToken(token: unknown) {
  if (!validToken(token)) return null;
  const { data, error } = await db.from("devices").select("id,name,status,role,region,district,staff_id,employee_no,email,phone,perms,expires_at,kingdom").eq("token_hash", await sha256(token)).maybeSingle();
  if (error) throw error;
  // A phone opened by an activation code stops working when the code's period ends.
  if (data?.status === "approved" && data.expires_at && Date.parse(data.expires_at) < Date.now()) data.status = "expired";
  return data;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { action } = body;
    const cfg = await loadCfg();

    // ----- any phone: ask for access / check status -----
    if (action === "status" || action === "register") {
      if (!validToken(body.device_token)) return json({ ok: false, error: "bad_request" });
      const dev = await deviceByToken(body.device_token);
      if (dev || action === "status") {
        return json({ ok: true, status: dev?.status ?? "none", name: dev?.name ?? "", phone: dev?.status === "approved" ? dev?.phone ?? "" : "", role: dev?.role ?? "", region: dev?.region ?? "", district: dev?.district ?? "", staff_id: dev?.staff_id ?? "", profile: hasProfile(dev), perms: permsOf(dev, cfg), expires_at: dev?.expires_at ?? "", kingdom: !!dev?.kingdom,
          cfg: { back_days: cfg.back_days, ahead_start: cfg.ahead_start, ahead_stop: cfg.ahead_stop, stop_once: cfg.stop_once, lock_core: cfg.lock_core, replace_days: cfg.replace_days } });
      }
      const name = String(body.name ?? "").trim().slice(0, 60);
      const p = profileOf(body);
      if (name.length < 2) p.missing.unshift("name");
      if (p.missing.length) return json({ ok: false, error: "missing", missing: p.missing });
      const { count } = await db.from("devices").select("id", { count: "exact", head: true }).eq("status", "pending");
      if ((count ?? 0) >= MAX_PENDING) return json({ ok: false, error: "busy" });
      // The region the user picked; the owner sees it on the request and may change it when approving.
      const region = REGION_CODES.includes(String(body.region ?? "")) ? String(body.region) : null;
      const { error } = await db.from("devices").insert({ token_hash: await sha256(body.device_token), name, region, info: String(body.info ?? "").slice(0, 160), ...p.row });
      if (error) throw error;
      return json({ ok: true, status: "pending", name, role: "", profile: true });
    }
    // ----- a phone that asked before these details were required fills them in -----
    if (action === "profile") {
      const dev = await deviceByToken(body.device_token);
      if (!dev || dev.status === "rejected") return json({ ok: false, error: "unauthorized" });
      // Filled in once: an approved user can't swap their employee no., e-mail or mobile afterwards.
      if ((dev.status === "approved" || dev.status === "expired") && hasProfile(dev)) return json({ ok: false, error: "no_permission" });
      const p = profileOf(body);
      if (p.missing.length) return json({ ok: false, error: "missing", missing: p.missing });
      const { error } = await db.from("devices").update(p.row).eq("id", dev.id);
      if (error) throw error;
      return json({ ok: true });
    }

    // ----- a phone opens the app with an activation code from the owner (no approval step) -----
    // The user must type their name and pick their region (and give employee no., company e-mail and mobile).
    // The code then belongs to this phone only: it can't be used again, and the same employee no. can't be
    // active on a second phone. Name, region and details can't be changed by the user afterwards.
    if (action === "activate") {
      if (!validToken(body.device_token)) return json({ ok: false, error: "bad_request" });
      const ip = ipOf(req);
      if (await tooManyFails(ip)) return json({ ok: false, error: "too_many_tries" });
      const dev = await deviceByToken(body.device_token);
      if (dev?.status === "approved") return json({ ok: false, error: "already_active" });
      if (dev?.status === "rejected") return json({ ok: false, error: "unauthorized" });
      const name = String(body.name ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
      const region = String(body.region ?? "");
      const p = profileOf(body);
      if (name.length < 2 || name.split(" ").length < 2) p.missing.unshift("name");
      if (!REGION_CODES.includes(region)) p.missing.push("region");
      if (p.missing.length) return json({ ok: false, error: "missing", missing: p.missing });
      const code = String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const fail = async (error: string) => { await db.from("auth_fail").insert({ ip }); return json({ ok: false, error }); };
      if (code.length !== 8) return fail("bad_code");
      const { data: inv, error: e0 } = await db.from("invite_codes").select("id,region,role,expires_at,used_at,revoked_at,label,kingdom").eq("code", code).maybeSingle();
      if (e0) throw e0;
      if (!inv) return fail("bad_code");
      if (inv.revoked_at) return fail("code_revoked");
      if (inv.used_at) return fail("code_used");
      if (Date.parse(inv.expires_at) < Date.now()) return fail("code_expired");
      if (inv.region && inv.region !== region) return fail("region_mismatch");
      // One active phone per person (mobile number).
      const nowIso = new Date().toISOString();
      let dq = db.from("devices").select("id").eq("phone", p.row.phone).eq("status", "approved")
        .or(`expires_at.is.null,expires_at.gt."${nowIso}"`).limit(1);
      if (dev) dq = dq.neq("id", dev.id);
      const { data: dup, error: e1 } = await dq;
      if (e1) throw e1;
      if (dup?.length) return json({ ok: false, error: "phone_used" });
      // Take the code (only one phone can win it).
      const { data: claimed, error: e2 } = await db.from("invite_codes").update({ used_at: nowIso, updated_by: `activation: ${name}` })
        .eq("id", inv.id).is("used_at", null).is("revoked_at", null).select("id").maybeSingle();
      if (e2) throw e2;
      if (!claimed) return fail("code_used");
      // Each user is also put on the "started with" list of their region, so hires can name them.
      // (A Kingdom-wide manager, who follows up and does not hire, is not put on the list.)
      // Someone already on the list with the same mobile and region (e.g. from the Manpower file) is linked, not added twice.
      const { data: known, error: eK } = inv.kingdom ? { data: null, error: null } : await db.from("staff").select("id").eq("phone", p.row.phone).eq("region", region).is("removed_at", null).limit(1).maybeSingle();
      if (eK) throw eK;
      const { data: st, error: eS } = inv.kingdom || known ? { data: known, error: null } : await db.from("staff").insert({ name, job_title: inv.role === "manager" ? "Area Manager" : "Supervisor",
        region, district: REGION_MAIN[region], role: inv.role === "manager" ? "manager" : "supervisor", phone: p.row.phone, line_manager: inv.label ?? null }).select("id").single();
      if (eS) throw eS;
      const row = { name, ...p.row, status: "approved", role: inv.role, region, district: null, staff_id: st?.id ?? null, perms: null, kingdom: !!inv.kingdom,
        expires_at: inv.expires_at, invite_id: inv.id, decided_at: nowIso, info: String(body.info ?? "").slice(0, 160) };
      let devId = dev?.id;
      if (dev) {
        const { error } = await db.from("devices").update(row).eq("id", dev.id);
        if (error) throw error;
      } else {
        const { data: created, error } = await db.from("devices").insert({ token_hash: await sha256(body.device_token), ...row }).select("id").single();
        if (error) throw error;
        devId = created.id;
      }
      const { error: e3 } = await db.from("invite_codes").update({ used_by: devId, updated_by: `activation: ${name}` }).eq("id", inv.id);
      if (e3) throw e3;
      return json({ ok: true, status: "approved" });
    }

    const oc = await ownerCheck(req, body.passcode);
    if (oc === "locked") return json({ ok: false, error: "too_many_tries" });
    const owner = oc === true;

    // ----- owner or any approved phone: the staff roster, for the "supervisor" list on the form -----
    if (action === "roster") {
      let mine: string | null = null, phones = owner;
      if (!owner) {
        const dev = await deviceByToken(body.device_token);
        if (dev?.status !== "approved") return json({ ok: false, error: "unauthorized" });
        if (!dev.region) return json({ ok: true, staff: [] });   // not linked to a person yet: no region, no names
        mine = dev.kingdom && dev.role === "manager" ? null : dev.region;   // Kingdom-wide management (project manager): every region
        phones = dev.role === "manager";   // management picks "started with" from the list, with each person's mobile
      }
      let q = db.from("staff").select("id,name,job_title,region,district,role,phone").is("removed_at", null).order("region").order("name");
      if (mine) q = q.eq("region", mine);
      const { data, error } = await q;
      if (error) throw error;
      return json({ ok: true, staff: (data ?? []).map((s) => phones ? s : { ...s, phone: null }) });
    }

    // ----- any approved phone: the hires it entered, with only what a normal user may see -----
    if (action === "mine") {
      const dev = await deviceByToken(body.device_token);
      if (dev?.status !== "approved") return json({ ok: false, error: "unauthorized" });
      const { data, error } = await db.from("employees").select("id,emp_code,route_no,name_ar,name_en,id_number,phone,nationality,start_date,stop_date,started_with,supervisor,district,region,channel,created_at,staff_id,stop_type,stop_reason,uniform_received,uniform_returned,replaces_id,replaced_by,branch_codes,job_title,baladiya_card,baladiya_status,bank_name,bank_holder,iban")
        .eq("device_id", dev.id).order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, employees: data });
    }

    // ----- owner or any approved phone: the branch list (stores) of its region, for the hire form -----
    // "taken" = how many hires at work already cover that branch (no names).
    if (action === "branches") {
      let reg: string | null = null;
      if (!owner) {
        const dev = await deviceByToken(body.device_token);
        if (dev?.status !== "approved") return json({ ok: false, error: "unauthorized" });
        if (!dev.region) return json({ ok: true, branches: [] });
        reg = dev.kingdom && dev.role === "manager" ? null : dev.region;
      }
      let q = db.from("branches").select("code,line_no,store_name,name_en,name_ar,region,city,district,segment,classification").order("line_no");
      if (reg) q = q.eq("region", reg);
      const { data, error } = await q;
      if (error) throw error;
      let hq = db.from("employees").select("branch_codes,stop_date").neq("branch_codes", "{}");
      if (reg) hq = hq.eq("region", reg);
      const { data: held, error: e2 } = await hq;
      if (e2) throw e2;
      const today = saDay(), taken: Record<string, number> = {};
      for (const h of held ?? []) if (!h.stop_date || h.stop_date > today) for (const c of h.branch_codes ?? []) taken[c] = (taken[c] ?? 0) + 1;
      return json({ ok: true, branches: (data ?? []).map((b) => ({ ...b, taken: taken[b.code] ?? 0 })) });
    }

    // ----- the employee card's QR code: the uploaded Iqama and bank photos (10-minute links) -----
    // Only for the owner, the phone that entered the hire, or management of the hire's region. Never for the employee.
    if (action === "docs") {
      if (!UUID.test(body.id ?? "")) return json({ ok: false, error: "bad_request" });
      const cols = "id,name_ar,name_en,id_number,region,device_id,id_image_path,bank_image_path,holder_id_image_path,holder_name,holder_id_number";
      let { data: e, error } = await db.from("employees").select(cols).eq("id", body.id).maybeSingle();
      if (error) throw error;
      // Owner 2026-12-28 ("معاينة"): a reserve's photos can be previewed the same way (cancelled reserves have none).
      if (!e) {
        const r = await db.from("reserves").select(cols).eq("id", body.id).is("cancelled_at", null).maybeSingle();
        if (r.error) throw r.error;
        e = r.data;
      }
      if (!e) return json({ ok: false, error: "not_found" });
      let viewer = "owner";
      if (!owner) {
        const dev = await deviceByToken(body.device_token);
        if (dev?.status !== "approved") return json({ ok: false, error: "unauthorized" });
        const p = permsOf(dev, cfg);
        const enteredIt = e.device_id === dev.id;
        const sameRegion = p.all_region && !!dev.region && dev.region === e.region;
        if (!p.docs || (!enteredIt && !sameRegion)) return json({ ok: false, error: "no_permission" });
        viewer = `${dev.name} [${String(dev.id).slice(0, 8)}]`;
      }
      await logView(e.id, viewer, "docs");
      const paths = [e.id_image_path, e.bank_image_path, e.holder_id_image_path].filter(Boolean) as string[];
      const urls: Record<string, string> = {};
      if (paths.length) {
        const { data: signed, error: e2 } = await db.storage.from("onboarding").createSignedUrls(paths, 600);
        if (e2) throw e2;
        for (const s of signed ?? []) if (s.path && s.signedUrl) urls[s.path] = s.signedUrl;
      }
      return json({ ok: true, name_ar: e.name_ar, name_en: e.name_en, id_number: e.id_number,
        id_url: urls[e.id_image_path ?? ""] ?? "", bank_url: urls[e.bank_image_path ?? ""] ?? "",
        holder_url: urls[e.holder_id_image_path ?? ""] ?? "", holder_name: e.holder_name ?? "", holder_id_number: e.holder_id_number ?? "" });
    }

    // ----- who is calling -----
    // Rule: only the owner sees more than one region. Any other approved phone sees its own region at most:
    // the whole region with "all_region", otherwise only the hires it entered. A phone with no region sees nothing.
    let region: string | null = null;
    let ownDevice: string | null = null;   // set = only the hires this phone entered
    let can: Record<string, boolean> = Object.fromEntries(PERM_KEYS.map((k) => [k, true]));   // the owner can do everything
    let actor = "owner";
    let myDevice: string | null = null;   // the calling phone (null = the owner)
    let myRole = "owner";
    if (!owner && !["config_get", "config_save", "invite_create", "invite_list", "invite_revoke", "staff", "staff_save", "staff_delete", "audit", "photos", "list", "set_role", "set_perms", "decide"].includes(action)) {
      const dev = await deviceByToken(body.device_token);
      if (dev?.status !== "approved") return json({ ok: false, error: "unauthorized" });
      if (!dev.region) return json({ ok: false, error: "no_region" });
      can = permsOf(dev, cfg);
      // Kingdom-wide management (set by the owner on the activation code): every region, like the owner, for viewing and downloads.
      region = dev.kingdom && dev.role === "manager" ? null : dev.region;
      if (!can.all_region && region) ownDevice = dev.id;
      actor = `${dev.name} [${String(dev.id).slice(0, 8)}]`;
      myDevice = dev.id;
      myRole = dev.role ?? "supervisor";
    }

    // ----- owner (all) or manager (own region): hires -----
    if (action === "employees") {
      if (!can.dash && !can.export && !can.edit && !can.stop) return json({ ok: false, error: "no_permission" });
      let q = db.from("employees")
        .select("id,emp_code,route_no,name_ar,name_en,id_number,doc_type,nationality,occupation,birth_date,phone,employer,religion,issue_place,bank_holder,bank_name,account_number,iban,start_date,started_with,stop_date,location,notes,supervisor,staff_id,region,district,channel,bank_holder_differs,geo_lat,geo_lng,geo_accuracy,created_at,updated_at,stopped_at,updated_by,flags,stop_type,stop_reason,uniform_received,uniform_returned,replaces_id,replaced_by,branch_codes,job_title,baladiya_card,baladiya_status,device_id,holder_name,holder_id_number")
        .order("created_at", { ascending: false });
      if (region) q = q.eq("region", region);
      if (ownDevice) q = q.eq("device_id", ownDevice);
      const { data, error } = await q;
      if (error) throw error;
      // The supervisor who entered each hire, with their mobile (SPV Name / SPV Mobile in the RRs Database).
      const ids = [...new Set((data ?? []).map((e) => e.device_id).filter(Boolean))] as string[];
      const spv: Record<string, { name: string; phone: string | null }> = {};
      if (ids.length) {
        const { data: ds, error: e3 } = await db.from("devices").select("id,name,phone").in("id", ids);
        if (e3) throw e3;
        for (const d of ds ?? []) spv[d.id] = { name: d.name, phone: d.phone };
      }
      // "own": this user entered the hire, so only this user may stop it (the owner may stop any).
      return json({ ok: true, employees: (data ?? []).map((e) => ({ ...e, own: owner || e.device_id === myDevice })), spv, region, scope: ownDevice ? "own" : region ? "region" : "all" });
    }
    if (action === "plan_file") {
      // The work plan file the owner attached (the latest, plus earlier ones): 10-minute download links.
      if (!owner && !can.dash && !can.export) return json({ ok: false, error: "no_permission" });
      const { data, error } = await db.storage.from("onboarding").list("plans", { limit: 50, sortBy: { column: "name", order: "desc" } });
      if (error) throw error;
      const files = [];
      for (const f of (data ?? []).filter((x) => x.name && x.name !== ".emptyFolderPlaceholder").slice(0, 10)) {
        const m = f.name.match(/^(\d+)__([A-Za-z0-9_-]*)\.(\w+)$/);
        let name = f.name;
        try { if (m) name = new TextDecoder().decode(Uint8Array.from(atob(m[2].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))); } catch { /* keep the stored name */ }
        const { data: s, error: e2 } = await db.storage.from("onboarding").createSignedUrl(`plans/${f.name}`, 600, { download: name });
        if (e2) throw e2;
        files.push({ name, at: m ? new Date(Number(m[1])).toISOString() : f.created_at, size: f.metadata?.size ?? null, url: s?.signedUrl ?? "" });
      }
      return json({ ok: true, files });
    }
    if (action === "branch_export") {
      // The full branch list (as in the Almarai file) for the Branch List / RRs Database exports.
      if (!can.export) return json({ ok: false, error: "no_permission" });
      let q = db.from("branches").select("code,line_no,store_name,name_en,name_ar,lat,lng,region,city,district,password,classification,segment,coverage_days").order("line_no");
      if (region) q = q.eq("region", region);
      const { data, error } = await q;
      if (error) throw error;
      return json({ ok: true, branches: data });
    }
    if (action === "targets") {
      // Hiring targets (per city, or per whole region). Management sees its own region's only.
      if (!can.dash) return json({ ok: false, error: "no_permission" });
      let q = db.from("targets").select("key,region,district,target").order("region").order("key");
      if (region) q = q.eq("region", region);
      const { data, error } = await q;
      if (error) throw error;
      return json({ ok: true, targets: data });
    }
    if (action === "plan") {
      // The seasonal headcount plan: launch waves with dates and counts. Management sees its own region's only.
      if (!can.dash) return json({ ok: false, error: "no_permission" });
      let q = db.from("hc_plan").select("region,area,channel,batch,district,city,start_date,end_date,required,new_hire,moved_in,moved_out").order("start_date");
      if (region) q = q.eq("region", region);
      const { data, error } = await q;
      if (error) throw error;
      return json({ ok: true, plan: data });
    }
    if (action === "target_save") {
      // The owner, or management the owner allowed ("target"), for its own region only.
      if (!can.target) return json({ ok: false, error: "no_permission" });
      const n = Number(body.target);
      if (typeof body.key !== "string" || !Number.isInteger(n) || n < 0 || n > 100000) return json({ ok: false, error: "bad_request" });
      let q = db.from("targets").update({ target: n, updated_at: new Date().toISOString(), updated_by: actor }).eq("key", body.key);
      if (region) q = q.eq("region", region);
      const { data, error } = await q.select("key").maybeSingle();
      if (error) throw error;
      if (!data) return json({ ok: false, error: "bad_request" });
      return json({ ok: true });
    }
    if (action === "targets_save") {
      // Many targets at once (from an uploaded sheet). Keys: a city code, or "region:<code>" for a whole region.
      if (!can.target) return json({ ok: false, error: "no_permission" });
      const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
      const REGS = ["central", "west", "east", "south"];
      const rows: Record<string, unknown>[] = [];
      for (const it of items) {
        const n = Number(it?.target), key = String(it?.key ?? "");
        if (!Number.isInteger(n) || n < 0 || n > 100000) continue;
        const reg = key.startsWith("region:") ? key.slice(7) : DISTRICT_REGION[key];
        if (!reg || !REGS.includes(reg) || (region && reg !== region)) continue;
        rows.push({ key, region: reg, district: key.startsWith("region:") ? null : key, target: n, updated_at: new Date().toISOString(), updated_by: actor });
      }
      if (!rows.length) return json({ ok: false, error: "bad_request" });
      const { error } = await db.from("targets").upsert(rows, { onConflict: "key" });
      if (error) throw error;
      return json({ ok: true, saved: rows.length });
    }
    if (action === "stop") {
      if (!UUID.test(body.id) || !DATE.test(body.stop_date ?? "")) return json({ ok: false, error: "bad_request" });
      const { data: cur, error } = await db.from("employees").select("start_date,stop_date,region,device_id").eq("id", body.id).maybeSingle();
      if (error) throw error;
      if (!cur) return json({ ok: false, error: "bad_request" });
      // Owner's rule: only the user who entered the hire may stop it (not management, not another region).
      if (!owner && cur.device_id !== myDevice) return json({ ok: false, error: "not_your_hire" });
      if (cur.start_date && body.stop_date < cur.start_date) return json({ ok: false, error: "bad_dates" });
      // Replace: a new hire (within the owner's grace period from the start date) is ended as "replaced", not stopped;
      // the next hire entered for it is linked as the replacement. The owner is not limited by the grace period.
      if (body.kind === "replace") {
        if (cur.stop_date) return json({ ok: false, error: "stop_locked" });
        if (!owner && (cfg.replace_days <= 0 || !cur.start_date || cur.start_date < saDay(-cfg.replace_days))) return json({ ok: false, error: "replace_late", days: cfg.replace_days });
        if (body.stop_date > saDay() && body.stop_date > (cur.start_date ?? "")) return json({ ok: false, error: "too_far", days: 0 });
        const now = new Date().toISOString();
        const { error: e2 } = await db.from("employees").update({ stop_date: body.stop_date, stopped_at: now, stop_type: "replaced",
          stop_reason: String(body.reason ?? "").trim().slice(0, 80) || null, updated_at: now, updated_by: actor }).eq("id", body.id);
        if (e2) throw e2;
        return json({ ok: true });
      }
      // The owner's settings: a stop may be set once, and only so far back or ahead (the owner is not limited).
      if (!owner) {
        if (cur.stop_date && cfg.stop_once) return json({ ok: false, error: "stop_locked" });
        if (body.stop_date < saDay(-cfg.back_days)) return json({ ok: false, error: "backdated", days: cfg.back_days });
        if (body.stop_date > saDay(cfg.ahead_stop)) return json({ ok: false, error: "too_far", days: cfg.ahead_stop });
      }
      // Owner 2026-12-28: a stop answers "did the employee hand the uniform back" (yes / no, required).
      const u = body.uniform_returned, returned = u === true || u === "yes" ? true : u === false || u === "no" ? false : null;
      if (returned === null) return json({ ok: false, error: "missing", missing: ["uniform_returned"] });
      const now = new Date().toISOString();
      const { error: e2 } = await db.from("employees").update({ stop_date: body.stop_date, stopped_at: now, stop_type: "stop", uniform_returned: returned, updated_at: now, updated_by: actor }).eq("id", body.id);
      if (e2) throw e2;
      return json({ ok: true });
    }

    if (action === "change_spv") {
      // Owner's rule (2026-12-21): while a hire is still at work, the owner or management may change its supervisor
      // ("started with") to another person on the list of the hire's own region. Every change is kept in the change log.
      // Owner 2026-12-30: a normal user may change the supervisor of a hire it entered itself (its own phone).
      if (!UUID.test(body.id ?? "") || !UUID.test(body.staff_id ?? "")) return json({ ok: false, error: "bad_request" });
      const { data: e, error } = await db.from("employees").select("id,region,stop_date,staff_id,device_id").eq("id", body.id).maybeSingle();
      if (error) throw error;
      if (!e) return json({ ok: false, error: "not_found" });
      if (!owner && myRole !== "manager" && (!myDevice || e.device_id !== myDevice)) return json({ ok: false, error: "no_permission" });
      if ((region && e.region !== region) || (ownDevice && e.device_id !== ownDevice)) return json({ ok: false, error: "no_permission" });
      if (e.stop_date && e.stop_date <= saDay()) return json({ ok: false, error: "stop_locked" });
      const { data: s, error: e1 } = await db.from("staff").select("id,name,region,removed_at").eq("id", body.staff_id).maybeSingle();
      if (e1) throw e1;
      if (!s || s.removed_at || s.region !== e.region) return json({ ok: false, error: "wrong_region" });
      if (s.id === e.staff_id) return json({ ok: true, started_with: s.name });
      const { error: e2 } = await db.from("employees").update({ staff_id: s.id, started_with: s.name, updated_at: new Date().toISOString(), updated_by: actor }).eq("id", e.id);
      if (e2) throw e2;
      return json({ ok: true, started_with: s.name });
    }

    // ----- owner only: roster, phones -----
    // Owner's rule (2026-12-21): a user the owner allowed ("approve") sees the access requests waiting and approves or refuses them.
    // Only waiting requests: users already approved or refused (their level, region and permissions) stay the owner's.
    if (!owner && (action === "list" || action === "decide")) {
      const me = await deviceByToken(body.device_token);
      if (me?.status !== "approved" || !me.region || !permsOf(me, cfg).approve) return json({ ok: false, error: "unauthorized" });
      if (action === "list") {
        const { data, error } = await db.from("devices").select("id,name,info,status,role,region,district,employee_no,phone,created_at,last_seen,expires_at,invite_id,kingdom")
          .eq("status", "pending").order("created_at", { ascending: false }).limit(300);
        if (error) throw error;
        return json({ ok: true, devices: data ?? [], approver: true });
      }
      if (!UUID.test(body.id ?? "") || !["approved", "rejected"].includes(body.status) || body.id === me.id) return json({ ok: false, error: "bad_request" });
      const { data: d0, error: eD } = await db.from("devices").select("status,phone,region").eq("id", body.id).maybeSingle();
      if (eD) throw eD;
      if (!d0 || d0.status !== "pending") return json({ ok: false, error: "no_permission" });
      const by = `${me.name} [${String(me.id).slice(0, 8)}]`, nowIso = new Date().toISOString();
      let patch: Record<string, unknown> = { status: "rejected", decided_at: nowIso };
      if (body.status === "approved") {
        if (!hasProfile(d0)) return json({ ok: false, error: "profile_missing" });
        const region = REGION_CODES.includes(body.region) ? body.region : d0.region;
        if (!region) return json({ ok: false, error: "need_region" });
        patch = { status: "approved", decided_at: nowIso, staff_id: null, region, district: null, expires_at: null, perms: null,
          role: body.role === "manager" ? "manager" : "supervisor" };
      }
      const { error } = await db.from("devices").update(patch).eq("id", body.id).eq("status", "pending");
      if (error) throw error;
      await db.from("audit_log").insert({ tbl: "devices", row_id: body.id, op: body.status === "approved" ? "APPROVE" : "REJECT", actor: by,
        changed: [String(patch.status), String(patch.role ?? ""), String(patch.region ?? "")].filter(Boolean) });
      return json({ ok: true });
    }
    if (action === "plan_file_upload") {
      // The owner or Kingdom-wide management (owner's rule, 2026-12-21): attach the work plan (Excel, CSV or PDF, up to 10 MB).
      // Nothing is replaced: each upload is kept.
      if (!owner && !(myDevice && region === null)) return json({ ok: false, error: "no_permission" });
      const name = String(body.name ?? "").trim().slice(0, 120);
      const ext = (name.match(/\.(xlsx|xlsm|xls|csv|pdf)$/i)?.[1] ?? "").toLowerCase();
      const m = String(body.file ?? "").match(/^data:([\w.+\/-]*);base64,([A-Za-z0-9+/=]+)$/);
      if (!ext || !m) return json({ ok: false, error: "bad_file" });
      const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
      if (!bytes.length || bytes.length > 10 * 1024 * 1024) return json({ ok: false, error: "bad_file" });
      const b64name = btoa(String.fromCharCode(...new TextEncoder().encode(name))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      const TYPES: Record<string, string> = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
        xls: "application/vnd.ms-excel", csv: "text/csv", pdf: "application/pdf" };
      const { error } = await db.storage.from("onboarding").upload(`plans/${Date.now()}__${b64name}.${ext}`, bytes, { contentType: TYPES[ext], upsert: false });
      if (error) throw error;
      await db.from("audit_log").insert({ tbl: "plan_file", row_id: null, op: "UPLOAD", actor, changed: [name] });
      return json({ ok: true });
    }
    if (!owner) return json({ ok: false, error: "unauthorized" });
    if (action === "staff") {
      const { data, error } = await db.from("staff").select("id,name,job_title,line_manager,region,district,role,phone").is("removed_at", null).order("region").order("name");
      if (error) throw error;
      return json({ ok: true, staff: data });
    }
    if (action === "staff_save") {
      // Add or edit one person on the roster. Region follows the city; role follows the job title.
      const s = body.staff ?? {};
      const name = String(s.name ?? "").trim().slice(0, 80), job_title = String(s.job_title ?? "").trim().slice(0, 60);
      const district = String(s.district ?? ""), region = DISTRICT_REGION[district];
      const phone = saPhone(s.phone);
      const missing: string[] = [];
      if (name.length < 2) missing.push("name");
      if (!job_title) missing.push("job_title");
      if (!region) missing.push("district");
      if (phone === null) missing.push("bad_phone");
      if (missing.length) return json({ ok: false, error: "missing", missing });
      const row = {
        name, job_title, district, region, phone: phone || null,
        line_manager: String(s.line_manager ?? "").trim().slice(0, 80) || null,
        role: MANAGER_TITLES.includes(job_title.toLowerCase()) ? "manager" : "supervisor",
      };
      if (s.id) {
        if (!UUID.test(s.id)) return json({ ok: false, error: "bad_request" });
        const { data, error } = await db.from("staff").update(row).eq("id", s.id).select("id").maybeSingle();
        if (error) throw error;
        if (!data) return json({ ok: false, error: "bad_request" });
        // Phones linked to this person follow the new name, region and city (the access level stays the owner's choice).
        const { error: e2 } = await db.from("devices").update({ name, region, district }).eq("staff_id", s.id);
        if (e2) throw e2;
        return json({ ok: true, id: s.id });
      }
      const { data, error } = await db.from("staff").insert(row).select("id").single();
      if (error) throw error;
      return json({ ok: true, id: data.id });
    }
    if (action === "staff_delete") {
      if (!UUID.test(body.id)) return json({ ok: false, error: "bad_request" });
      // Nothing is deleted: the person is marked as removed (kept for the record and the change log);
      // hires keep the person; linked phones lose their region (so they stop working until re-linked).
      const { error: e1 } = await db.from("devices").update({ region: null, district: null, staff_id: null }).eq("staff_id", body.id);
      if (e1) throw e1;
      const { error } = await db.from("staff").update({ removed_at: new Date().toISOString() }).eq("id", body.id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "invite_create") {
      // Owner only: a batch of activation codes. Region empty = the user picks it when activating.
      const n = Number(body.count), months = Number(body.months);
      const region = body.region ? String(body.region) : null;
      if (!Number.isInteger(n) || n < 1 || n > 200 || !Number.isInteger(months) || months < 1 || months > 12
        || !["supervisor", "manager"].includes(body.role) || (region && !REGION_CODES.includes(region))) return json({ ok: false, error: "bad_request" });
      const end = new Date(Date.now() + 3 * 3600e3);   // Saudi date
      end.setUTCMonth(end.getUTCMonth() + months);
      const expires_at = `${end.toISOString().slice(0, 10)}T23:59:59+03:00`;
      const batch = `${saDay()}-${newCode().slice(0, 4)}`;
      const label = String(body.label ?? "").trim().slice(0, 60) || null;
      const codes = new Set<string>();
      while (codes.size < n) codes.add(newCode());
      const rows = [...codes].map((code) => ({ code, batch, region, role: body.role, label, expires_at, updated_by: "owner" }));
      const { data, error } = await db.from("invite_codes").insert(rows).select("id,code,batch,region,role,label,expires_at,created_at,used_at,revoked_at,used_by");
      if (error) throw error;
      return json({ ok: true, batch, codes: data });
    }
    if (action === "invite_list") {
      const { data, error } = await db.from("invite_codes").select("id,code,batch,region,role,label,expires_at,created_at,used_at,revoked_at,used_by").order("created_at", { ascending: false }).limit(2000);
      if (error) throw error;
      const ids = (data ?? []).map((r) => r.used_by).filter(Boolean) as string[];
      const users: Record<string, unknown> = {};
      if (ids.length) {
        const { data: devs, error: e2 } = await db.from("devices").select("id,name,employee_no,phone,email,region,status").in("id", ids);
        if (e2) throw e2;
        for (const d of devs ?? []) users[d.id] = d;
      }
      return json({ ok: true, codes: (data ?? []).map((r) => ({ ...r, user: r.used_by ? users[r.used_by] ?? null : null })) });
    }
    if (action === "invite_revoke") {
      // Cancels a code nobody has used yet (a used one: cancel that phone from the Devices tab).
      if (!UUID.test(body.id ?? "")) return json({ ok: false, error: "bad_request" });
      const { data, error } = await db.from("invite_codes").update({ revoked_at: new Date().toISOString(), updated_by: "owner" })
        .eq("id", body.id).is("used_at", null).is("revoked_at", null).select("id").maybeSingle();
      if (error) throw error;
      if (!data) return json({ ok: false, error: "code_used" });
      return json({ ok: true });
    }
    if (action === "config_get") {
      return json({ ok: true, config: cfg, keys: PERM_KEYS, mgr_only: MGR_ONLY });
    }
    if (action === "config_save") {
      // Owner only: the system settings. Every change is kept in the change log.
      const c = body.config ?? {};
      const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
      if (!["off", "per_user", "all"].includes(c.gps) || !int(c.back_days, 0, 60) || !int(c.ahead_start, 0, 365) || !int(c.ahead_stop, 0, 365)
        || typeof c.lock_core !== "boolean" || typeof c.stop_once !== "boolean" || (c.bank_shared != null && typeof c.bank_shared !== "boolean")
        || (c.replace_days != null && !int(c.replace_days, 0, 30))) return json({ ok: false, error: "bad_request" });
      const defaults: Record<string, Record<string, boolean>> = {};
      for (const role of ["supervisor", "manager"]) {
        defaults[role] = {};
        for (const k of PERM_KEYS) defaults[role][k] = typeof c.defaults?.[role]?.[k] === "boolean" ? c.defaults[role][k] : cfg.defaults[role][k];
      }
      for (const k of MGR_ONLY) defaults.supervisor[k] = false;
      const config = { gps: c.gps, back_days: c.back_days, ahead_start: c.ahead_start, ahead_stop: c.ahead_stop, lock_core: c.lock_core, stop_once: c.stop_once, bank_shared: c.bank_shared ?? cfg.bank_shared, replace_days: c.replace_days ?? cfg.replace_days, defaults };
      const { error } = await db.from("app_settings").update({ config, updated_at: new Date().toISOString(), updated_by: "owner" }).eq("id", 1);
      if (error) throw error;
      return json({ ok: true, config });
    }
    if (action === "audit") {
      // Owner only: the change log (who changed what, old and new values, who viewed documents) and warnings on hires.
      const { data: log, error } = await db.from("audit_log").select("id,at,tbl,row_id,op,actor,changed,old,new").neq("op", "BASELINE").order("at", { ascending: false }).limit(3000);
      if (error) throw error;
      const { data: emps, error: e2 } = await db.from("employees").select("id,emp_code,route_no,name_ar,name_en,id_number,region,district,supervisor,start_date,stop_date,created_at,stopped_at,flags,geo_lat,geo_lng,geo_accuracy,device_id");
      if (e2) throw e2;
      // The mobile of the user (phone) that entered each hire, for the hires log.
      const devIds = [...new Set((emps ?? []).map((e) => e.device_id).filter(Boolean))] as string[];
      const devPhone: Record<string, string | null> = {};
      if (devIds.length) {
        const { data: ds, error: e4 } = await db.from("devices").select("id,phone").in("id", devIds);
        if (e4) throw e4;
        for (const x of ds ?? []) devPhone[x.id] = x.phone;
      }
      for (const e of (emps ?? []) as Record<string, unknown>[]) e.user_phone = e.device_id ? devPhone[e.device_id as string] ?? null : null;
      const { count: fails } = await db.from("auth_fail").select("id", { count: "exact", head: true }).gte("at", new Date(Date.now() - 7 * 864e5).toISOString());
      return json({ ok: true, log, employees: emps, passcode_fails_7d: fails ?? 0 });
    }
    if (action === "photos") {
      // Owner only: short-lived links to the ID and bank card photos, for the PDF files.
      const ids = Array.isArray(body.ids) ? body.ids.filter((x: unknown) => typeof x === "string" && UUID.test(x)).slice(0, 500) : [];
      if (!ids.length) return json({ ok: false, error: "bad_request" });
      const { data, error } = await db.from("employees").select("id,id_image_path,bank_image_path,holder_id_image_path").in("id", ids);
      if (error) throw error;
      for (const r of data ?? []) await logView(r.id, "owner", "photos_pdf");
      const paths = (data ?? []).flatMap((r) => [r.id_image_path, r.bank_image_path, r.holder_id_image_path]).filter(Boolean) as string[];
      const urls: Record<string, string> = {};
      if (paths.length) {
        const { data: signed, error: e2 } = await db.storage.from("onboarding").createSignedUrls(paths, 3600);
        if (e2) throw e2;
        for (const s of signed ?? []) if (s.path && s.signedUrl) urls[s.path] = s.signedUrl;
      }
      const photos = Object.fromEntries((data ?? []).map((r) => [r.id, { id: urls[r.id_image_path ?? ""] ?? "", bank: urls[r.bank_image_path ?? ""] ?? "", holder: urls[r.holder_id_image_path ?? ""] ?? "" }]));
      return json({ ok: true, photos });
    }
    if (action === "list") {
      const { data, error } = await db.from("devices").select("id,name,info,status,role,region,district,staff_id,employee_no,email,phone,perms,created_at,decided_at,last_seen,expires_at,invite_id,kingdom").order("created_at", { ascending: false });
      if (error) throw error;
      return json({ ok: true, devices: (data ?? []).map((d) => ({ ...d, perms: permsOf(d, cfg), perms_set: d.perms ?? {} })) });
    }
    if (action === "set_role") {
      // The access level is the owner's choice only: "supervisor" = normal user, "manager" = management.
      if (!UUID.test(body.id) || !["supervisor", "manager"].includes(body.role)) return json({ ok: false, error: "bad_request" });
      // A new level starts from that level's defaults.
      const { error } = await db.from("devices").update({ role: body.role, perms: null }).eq("id", body.id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "set_perms") {
      // The owner turns each item on or off for one user; items left out follow the user's level.
      if (!UUID.test(body.id) || typeof body.perms !== "object" || !body.perms) return json({ ok: false, error: "bad_request" });
      const perms = Object.fromEntries(PERM_KEYS.filter((k) => typeof body.perms[k] === "boolean").map((k) => [k, body.perms[k]]));
      const { error } = await db.from("devices").update({ perms }).eq("id", body.id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "decide") {
      // Approve = link the phone to a person on the roster (also used to re-link). Or reject / revoke.
      if (!UUID.test(body.id) || !["approved", "rejected"].includes(body.status)) return json({ ok: false, error: "bad_request" });
      if (body.status === "rejected") {
        const { error } = await db.from("devices").update({ status: "rejected", decided_at: new Date().toISOString() }).eq("id", body.id);
        if (error) throw error;
        return json({ ok: true });
      }
      // Approval needs the user's details (employee no., company e-mail, mobile) and a region:
      // the owner picks the region and the level directly (linking to a person on the roster is optional).
      const { data: d0, error: eD } = await db.from("devices").select("employee_no,email,phone,region,status,expires_at").eq("id", body.id).maybeSingle();
      if (eD) throw eD;
      if (!d0) return json({ ok: false, error: "bad_request" });
      if (!hasProfile(d0)) return json({ ok: false, error: "profile_missing" });
      const REGIONS = REGION_CODES;
      // Approving by hand a phone that was not working (new, blocked, or its code period ended) gives it no end date.
      const reopen = d0.status !== "approved" || (!!d0.expires_at && Date.parse(d0.expires_at) < Date.now());
      if (!UUID.test(body.staff_id ?? "")) {
        const region = REGIONS.includes(body.region) ? body.region : d0.region;
        if (!region) return json({ ok: false, error: "need_region" });
        const patch: Record<string, unknown> = { status: "approved", decided_at: new Date().toISOString(), staff_id: null, region };
        if (region !== d0.region) patch.district = null;
        if (reopen) patch.expires_at = null;
        if (["supervisor", "manager"].includes(body.role)) patch.role = body.role;
        const { error } = await db.from("devices").update(patch).eq("id", body.id);
        if (error) throw error;
        return json({ ok: true });
      }
      const { data: s, error: e0 } = await db.from("staff").select("id,name,role,region,district,removed_at").eq("id", body.staff_id).maybeSingle();
      if (e0) throw e0;
      if (!s || s.removed_at) return json({ ok: false, error: "bad_request" });
      // Linking sets the name, region and city; the access level comes only from the owner's choice.
      const patch: Record<string, unknown> = {
        status: "approved", decided_at: new Date().toISOString(),
        staff_id: s.id, name: s.name, region: s.region, district: s.district,
      };
      if (reopen) patch.expires_at = null;
      if (["supervisor", "manager"].includes(body.role)) patch.role = body.role;
      const { error } = await db.from("devices").update(patch).eq("id", body.id);
      if (error) throw error;
      // Old hires from this phone that have no supervisor from the list yet take this person.
      const { error: e3 } = await db.from("employees").update({ staff_id: s.id, supervisor: s.name, region: s.region, district: s.district, updated_by: "owner" })
        .eq("device_id", body.id).is("staff_id", null);
      if (e3) throw e3;
      return json({ ok: true });
    }
    return json({ ok: false, error: "bad_request" });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
