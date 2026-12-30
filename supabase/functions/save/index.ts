// Saves one employee and their photos.
// Integrity rules (enforced here and by the database):
//  - Nothing is deleted. Every change is kept in audit_log with the old values and who made it.
//  - The owner's system settings (app_settings) decide the rest:
//    lock_core: after a hire is saved, only the owner may change its core facts (names, ID, dates, bank, photos);
//      users allowed to edit may then correct only the mobile, channel, city (same region), location and notes.
//    stop_once: a stop is set once; only the owner may change or undo it.
//    back_days / ahead_start / ahead_stop: how far back (Saudi time) and ahead non-owners may date a start or a stop.
//  - Photos are never overwritten; each upload gets its own file.
//  - What was typed is compared with what the photo reader found; differences are flagged for the owner.
//  - Each new hire gets a route number (27RAM0001 … 27RAM5000) from the database; it never changes.
// Secret: APP_PASSCODE. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import { createClient } from "npm:@supabase/supabase-js@2.119.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

const TEXT = ["name_ar", "name_en", "id_number", "doc_type", "nationality", "occupation", "employer", "religion", "issue_place",
  "bank_holder", "bank_name", "account_number", "iban", "started_with", "location", "notes", "supervisor", "holder_name", "holder_id_number", "stop_reason"];
const DATES = ["birth_date", "start_date", "stop_date", "id_expiry"];
// Core facts: once saved, only the owner may change them.
const LOCKED = ["name_ar", "name_en", "id_number", "doc_type", "nationality", "occupation", "employer", "religion", "issue_place",
  "bank_holder", "bank_name", "account_number", "iban", "birth_date", "start_date", "staff_id", "holder_name", "holder_id_number", "id_expiry"];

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
// Job title, Baladiya card (for the RRs Database). Only the fields that were sent are changed.
const JOBS = ["Retail Rep", "Team Leader"];
// A region's main city (a new roster entry for a user starts there).
const REGION_MAIN: Record<string, string> = { central: "riyadh", west: "jeddah", east: "dammam", south: "asir" };
// Owner 2026-12-28: the uniform, asked yes / no (required) when someone goes on duty and when a hire is stopped.
// true / false; anything else (not answered) is null and refused where the answer is required.
const yn = (v: unknown): boolean | null => v === true || v === "yes" || v === "true" ? true : v === false || v === "no" || v === "false" ? false : null;
function extraFields(r: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  if ("job_title" in r) out.job_title = JOBS.includes(String(r.job_title)) ? r.job_title : null;
  if ("baladiya_card" in r) out.baladiya_card = ["Yes", "No"].includes(String(r.baladiya_card)) ? r.baladiya_card : null;
  if ("baladiya_status" in r) out.baladiya_status = (out.baladiya_card ?? r.baladiya_card) === "Yes" && ["Valid", "Expired"].includes(String(r.baladiya_status)) ? r.baladiya_status : null;
  return out;
}
// The branches (stores) a hire covers, by branch code: a list or "a, b, c". null = not sent (left as it is).
function branchList(v: unknown): string[] | null {
  if (v == null) return null;
  const arr = Array.isArray(v) ? v : String(v).split(/[,\s]+/);
  return [...new Set(arr.map((x) => String(x).trim()).filter((x) => /^[0-9A-Za-z-]{1,20}$/.test(x)))].slice(0, 60);
}
// Every branch must exist and be in the hire's region.
async function branchesOk(codes: string[], region: string) {
  if (!codes.length) return true;
  const { data, error } = await db.from("branches").select("code,region").in("code", codes);
  if (error) throw error;
  return (data ?? []).length === codes.length && (data ?? []).every((b) => b.region === region);
}
// What a user may see or do (yes/no). Each level's defaults are set by the owner in the system settings;
// the owner can also turn any item on or off for one user. "edit" and "target" are for management only.
const PERM_KEYS = ["gps", "pdf", "docs", "stop", "dash", "export", "all_region", "edit", "target", "approve"];
const BASE_DEFAULTS: Record<string, Record<string, boolean>> = {
  supervisor: { gps: false, pdf: true, docs: true, stop: true, dash: false, export: false, all_region: false, edit: false, target: false, approve: false },
  manager: { gps: false, pdf: true, docs: true, stop: true, dash: true, export: true, all_region: true, edit: true, target: false, approve: false },
};
const MGR_ONLY = ["edit", "target", "approve"];
// System settings (owner): GPS for everyone / per user / off, how far back and ahead dates may go, and the locks.
// bank_shared: a bank account already used by another hire may be saved again by phones too (always for the owner), with a warning.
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
// Saudi date (UTC+3), shifted by n days.
const saDay = (n = 0) => new Date(Date.now() + 3 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

// Owner passcode, with a limit on wrong tries per address (8 per 15 minutes).
async function ownerCheck(req: Request, passcode: unknown): Promise<boolean | "locked"> {
  if (typeof passcode !== "string" || !passcode) return false;
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
  const { count } = await db.from("auth_fail").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", new Date(Date.now() - 15 * 60e3).toISOString());
  if ((count ?? 0) >= 8) return "locked";
  if ((await sha256(passcode)) === (await sha256(Deno.env.get("APP_PASSCODE") ?? "\u0000"))) return true;
  await db.from("auth_fail").insert({ ip });
  return false;
}

// Allowed callers: the owner (APP_PASSCODE) or a phone the owner approved.
async function authorize(req: Request, body: { passcode?: string; device_token?: string }) {
  const o = await ownerCheck(req, body.passcode);
  if (o === "locked") return "locked" as const;
  if (o) return { admin: true, device: null, actor: "owner" };
  if (typeof body.device_token !== "string" || !/^[0-9a-f]{64}$/.test(body.device_token)) return null;
  const { data } = await db.from("devices").select("id,name,status,region,role,perms,expires_at,staff_id,phone,kingdom").eq("token_hash", await sha256(body.device_token)).maybeSingle();
  if (data?.status !== "approved") return null;
  if (data.expires_at && Date.parse(data.expires_at) < Date.now()) return null;   // activation-code period ended
  await db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", data.id);
  return { admin: false, device: data, actor: `${data.name} [${String(data.id).slice(0, 8)}]` };
}

// Same person = same ID number, or the same full name (Arabic or English, spelling variants evened out).
const norm = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFKC")
  .replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const digits = (s: unknown) => String(s ?? "").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
const ibanOf = (s: unknown) => String(s ?? "").replace(/\s/g, "").toUpperCase();
// Owner's rule (2026-12-24): nobody sponsored by these employers (the employer on the Iqama) may be hired or put in the reserve.
// More can be added in app_settings.config.blocked_employers (a list of names); spelling and spaces are evened out.
const BLOCKED_EMPLOYERS = ["شركة النمو والتفوق لحلول التسويق المحدودة", "النمو والتفوق", "اسماعيل علي ابو داود"];
const tight = (s: unknown) => norm(s).replace(/^(شركه|مؤسسه)\s+/, "").replace(/\s+/g, "");
async function blockedEmployer(employer: unknown): Promise<string | null> {
  const e = tight(employer);
  if (!e) return null;
  const { data } = await db.from("app_settings").select("config").eq("id", 1).maybeSingle();
  const extra = ((data?.config as Record<string, unknown> | undefined)?.blocked_employers ?? []) as unknown[];
  for (const b of [...BLOCKED_EMPLOYERS, ...(Array.isArray(extra) ? extra : [])]) {
    const k = tight(b);
    if (k && (e.includes(k) || k.includes(e) && e.length >= 8)) return String(employer);
    const want = norm(b).split(" ").filter((w) => w.length > 1 && !["شركه", "مؤسسه", "المحدوده", "لحلول"].includes(w));
    const have = new Set(norm(employer).split(" "));
    if (want.length >= 2 && want.every((w) => have.has(w))) return String(employer);
  }
  return null;
}
const FAR = "9999-12-31";
// A Saudi IBAN is SA + 22 digits and its two check digits must be right (ISO 13616, mod 97 = 1): a misread digit fails.
function ibanValid(s: unknown) {
  const v = ibanOf(s);
  if (!/^SA\d{22}$/.test(v)) return false;
  const n = (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const ch of n) r = (r * 10 + Number(ch)) % 97;
  return r === 1;
}
// Owner 2026-12-28: the project hires residents only, so the employee's number is an Iqama: 10 digits starting with 2. Anything else is refused.
function idValid(s: unknown) {
  return /^2\d{9}$/.test(digits(s));
}
// The account holder (an account in another person's name) may be a Saudi: 1 or 2.
const holderIdValid = (s: unknown) => /^[12]\d{9}$/.test(digits(s));
// Owner 2026-12-28: 1... = Saudi ID (Saudis only), 2... = Iqama (non-Saudis). A number that does not fit the nationality is a misread.
function idNatClash(id: unknown, nat: unknown) {
  const n = digits(id), s = String(nat ?? "").trim();
  if (n.length !== 10 || !s) return false;
  const saudi = /سعود|saudi/i.test(s);
  return (n[0] === "1" && !saudi) || (n[0] === "2" && saudi);
}
// Owner 2026-12-28: "NA", one word or a blank is not a name (strict). The ID number must be read clearly (strict).
const badName = (s: unknown) => { const v = String(s ?? "").trim(); return !v || /^(n\/?a|none|null|unknown|-+|\.+)$/i.test(v) || v.replace(/[^\p{L}]/gu, "").length < 4 || v.split(/\s+/).length < 2; };
// Owner 2026-12-28 (later): «معالجة» is a real status (Iqama being processed): accepted and hireable. Only a blank nationality is wrong.
const fakeNat = (s: unknown) => !String(s ?? "").trim();
// Relaxed matching with the photo (owner 2026-12-23): the photo reader may misread a character or a name spelling.
const diffs = (a: string, b: string) => a.length !== b.length ? 99 : [...a].filter((c, i) => c !== b[i]).length;
const shareWord = (a: unknown, b: unknown) => {
  const w = (s: unknown) => norm(s).split(" ").filter((x) => x.length > 2);
  const B = new Set(w(b));
  return w(a).some((x) => B.has(x));
};
// Owner's rule (2026-12-22, revised 12-23): no hire above the budget by date. Managers too; only the owner is free.
// Budget = headcount allowed ON the start date: the sum of "required" of every plan wave that is
// running that day (start_date <= S <= end_date). It goes up when a wave opens and down when one
// ends, so a city can't be filled to its peak on day one. Counted against people working that day.
async function targetFull(region: string, district: string | null, start?: string | null) {
  let S = start || saDay();
  const { data, error } = await db.from("hc_plan").select("district,start_date,end_date,required").eq("region", region);
  if (error) throw error;
  let rows = (data ?? []).filter((p) => p.start_date);
  const own = rows.filter((p) => district && p.district === district);
  const city = own.length ? district : null;
  if (own.length) rows = own;
  if (!rows.length) {
    const t = await targetFor(region, district);
    return t && t.target > 0 && t.actual >= t.target ? t : null;
  }
  const first = rows.map((p) => p.start_date as string).sort()[0];
  // Owner 2026-12-23 ("افتحو"): a start before the first wave is allowed and counted on the first wave's day.
  if (S < first) S = first;
  // Owner 2026-12-29: someone stopped ON day S no longer counts on S (stop_date > S), like targetFor and the database lock.
  const limit = rows.filter((p) => (p.start_date as string) <= S && (!p.end_date || (p.end_date as string) >= S))
    .reduce((s, p) => s + (p.required ?? 0), 0);
  let q = db.from("employees").select("id", { count: "exact", head: true }).eq("region", region)
    .lte("start_date", S).or(`stop_date.is.null,stop_date.gt.${S}`);
  if (city) q = q.eq("district", city);
  const { count: n, error: e } = await q;
  if (e) throw e;
  const onDate = n ?? 0;
  return onDate >= limit ? { key: city ?? region, region, district: city, target: limit, actual: onDate, from: first } : null;
}
const budgetError = (f: { target: number; actual: number; from?: string; early?: boolean }) =>
  json({ ok: false, error: f.early ? "budget_date" : "target_full", target: f.target, actual: f.actual, from: f.from ?? null });
// Rule: one person can't be hired twice anywhere at the same time. A re-hire is allowed only
// for a period that doesn't overlap an earlier one (it must start after that one's stop date).
async function findOverlap(row: Record<string, string | null>) {
  const { data, error } = await db.from("employees").select("id,id_number,name_ar,name_en,phone,region,start_date,stop_date,supervisor").neq("id", row.id!);
  if (error) throw error;
  const id = norm(row.id_number), ar = norm(row.name_ar), en = norm(row.name_en), ph = digits(row.phone).slice(-9);
  const start = row.start_date || saDay(), stop = row.stop_date || FAR;
  return (data ?? []).find((m) => {
    const same = (id && norm(m.id_number) === id) || (ar && norm(m.name_ar) === ar) || (en && norm(m.name_en) === en)
      || (ph.length === 9 && digits(m.phone).slice(-9) === ph);
    return same && start <= (m.stop_date || FAR) && (m.start_date || "0000-01-01") <= stop;
  });
}
const dupError = (dup: Record<string, string | null>) => json({ ok: false, error: "duplicate", existing: {
  name: dup.name_ar || dup.name_en, id_number: dup.id_number, region: dup.region, start_date: dup.start_date, stop_date: dup.stop_date, supervisor: dup.supervisor } });
// Database-level refusals (owner 2026-12-25, migration 0031): the database itself refuses a second hire of the same ID over
// overlapping days, an IBAN used by another person, and a second open reserve of the same person, even when two phones send at
// the same moment. Here they become the same answers the checks above give, never "server error".
async function dbRefusal(error: { code?: string; message?: string } | null, row: Record<string, unknown>) {
  if (!error) return null;
  const msg = String(error.message ?? "");
  if (error.code === "23P01" && msg.includes("employees_no_overlap_person")) {
    const dup = await findOverlap(row as Record<string, string | null>).catch(() => null);
    return dup ? dupError(dup) : json({ ok: false, error: "duplicate" });
  }
  if ((error.code === "23P01" && msg.includes("employees_iban_one_person")) || msg.startsWith("bank_taken")) return json({ ok: false, error: "bank_taken" });
  if (msg.startsWith("reserve_dup")) return json({ ok: false, error: "reserve_dup" });
  return null;
}

// Hiring target: the city's own, else the whole region's. Actual = hires at work today (not stopped).
async function targetFor(region: string, district: string | null) {
  const { data: rows, error } = await db.from("targets").select("key,region,district,target").eq("region", region);
  if (error) throw error;
  const t = (rows ?? []).find((x) => district && x.district === district) ?? (rows ?? []).find((x) => !x.district);
  if (!t) return null;
  const today = saDay();
  let q = db.from("employees").select("id", { count: "exact", head: true }).eq("region", region).or(`stop_date.is.null,stop_date.gt.${today}`);
  if (t.district) q = q.eq("district", t.district);
  const { count, error: e2 } = await q;
  if (e2) throw e2;
  return { key: t.key, region, district: t.district, target: t.target, actual: count ?? 0 };
}

// Each upload is a new file: an earlier photo is never replaced.
async function upload(id: string, kind: string, dataUrl: string) {
  const bytes = Uint8Array.from(atob(dataUrl.split(",")[1]), (c) => c.charCodeAt(0));
  const path = `${id}/${kind}-${Date.now()}.jpg`;
  const { error } = await db.storage.from("onboarding").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}

// Compare what was saved with what the photo reader found on that same photo.
async function scanCheck(kind: "id" | "bank", dataUrl: string, row: Record<string, unknown>) {
  const { data } = await db.from("scans").select("data").eq("image_sha", await sha256(dataUrl)).eq("kind", kind).order("at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return { status: "none", edited: [] as string[] };   // typed by hand, or the reader failed
  const s = data.data as Record<string, string>;
  const cmp: Record<string, (v: unknown) => string> = kind === "id"
    ? { id_number: digits, name_ar: norm, name_en: norm, birth_date: (v) => String(v ?? "") }
    : { iban: ibanOf, account_number: digits, bank_holder: norm };
  const edited = Object.entries(cmp).filter(([f, fn]) => fn(s[f]) && fn(s[f]) !== fn(row[f])).map(([f]) => f);
  return { status: edited.length ? "edited" : "match", edited };
}
// Owner's rule (2026-12-24): one shared word is NOT enough (a son "Ziyad Saeed" passed on his father's "Saeed Ahmed ... Saeed").
// Same person only when the holder's FIRST name is the person's first name and the holder's other names are in the person's names.
// Returns null when there is nothing to compare. Same logic as the app (index.html holderDiffers).
function namesDiffer(nameEn: unknown, nameAr: unknown, holder: unknown): boolean | null {
  const nk = (s: unknown) => String(s ?? "").toLowerCase().replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(abd|abdu|abdel|abdul) (al |el )?/g, "abdul").replace(/(^| )عبد ال/g, "$1عبدال").replace(/ (الدين|الله|الرحمن)(?= |$)/g, "$1").trim();
  const toks = (s: unknown) => nk(s).split(" ").filter((w) => w && w !== "-");
  const bare = (w: string) => w.replace(/^(al|el)(?=\w{3})/, "").replace(/^ال(?=\S{3})/, "");
  const skel = (w: string) => /^[a-z]+$/.test(w) ? bare(w).replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1") : "";
  const eq = (a: string, b: string) => a === b || bare(a) === bare(b) || (skel(a).length >= 3 && skel(a) === skel(b));
  const en = toks(nameEn), ar = toks(nameAr), h = toks(holder);
  if (!h.length || (!en.length && !ar.length)) return null;
  const all = [...en, ...ar];
  const firstOk = [en, ar].some((n) => n.length > 0 && (eq(h[0], n[0]) || (!!n[1] && eq(h[0], n[0] + n[1])) || (!!h[1] && eq(h[0] + h[1], n[0]))));
  if (!firstOk) return true;
  const rest = h.slice(1).filter((w) => w.length > 1);
  return rest.length > 0 && !rest.some((w) => all.slice(1).some((n) => eq(w, n)) || all.some((n) => n.length > 4 && n.includes(w) && w.length > 3) || all.slice(1).some((n) => n.length >= 3 && w.length > n.length && w.includes(n)));   // glued names ("دينمحمد")
}
// Owner's rule (2026-12-24): a name read from a photo may be corrected by hand (a misread letter, a missing name),
// but never replaced: the typed FIRST name must be the photo's first name (one misread letter allowed).
// "Abdullah ..." on the photo can't be saved as "Naif ...". true = OK (or nothing to compare).
function firstNameKept(photoEn: unknown, photoAr: unknown, typed: unknown): boolean {
  const nk = (s: unknown) => String(s ?? "").toLowerCase().replace(/[ً-ْـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(abd|abdu|abdel|abdul) (al |el )?/g, "abdul").replace(/(^| )عبد ال/g, "$1عبدال").trim();
  const first = (s: unknown) => nk(s).split(" ").filter((w) => w && w !== "-");
  const t = first(typed), cands = [first(photoEn), first(photoAr)].filter((x) => x.length);
  if (!t.length || !cands.length) return true;
  const lev = (a: string, b: string) => { const d = Array.from({ length: b.length + 1 }, (_, i) => i); for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const tmp = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = tmp; } } return d[b.length]; };
  const skel = (w: string) => /^[a-z]+$/.test(w) ? w.replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1") : w;
  const close = (a: string, b: string) => a === b || skel(a) === skel(b) || (Math.min(a.length, b.length) >= 5 && lev(a, b) <= 1);
  const sameScript = (a: string, b: string) => /[a-z]/.test(a) === /[a-z]/.test(b);
  const usable = cands.filter((c) => sameScript(c[0], t[0]));
  if (!usable.length) return true;   // typed in the other script: the one-shared-word check still applies
  return usable.some((c) => close(t[0], c[0]) || (!!c[1] && close(t[0], c[0] + c[1])) || (!!t[1] && close(t[0] + t[1], c[0])));
}
// Owner's exceptions (Naif, 2026-12-28): an employee whose account counts as his own, but only with that exact IBAN.
// Stored as SHA-256 of "<ID number>|<IBAN>" so no ID or IBAN is written in the code. Same list in index.html.
const OWN_ACCOUNT_EXCEPTIONS_SHA = ["9074d165265dcf25b5025087d98809580b5068dfd8a0a1a90ea50d3d08f36888"];
async function ownAccountException(row: Record<string, unknown>) {
  const i = digits(row.id_number), b = ibanOf(row.iban);
  return !!i && !!b && OWN_ACCOUNT_EXCEPTIONS_SHA.includes(await sha256(`${i}|${b}`));
}
function holderDiffers(row: Record<string, unknown>, ownException = false) {
  if (ownException) return false;
  return namesDiffer(row.name_en, row.name_ar, row.bank_holder) === true;
}

// ---------- Reserves (owner's request 2026-12-22) ----------
// A reserve is entered like a hire (same form, same checks) but with no start date and no route number. It is kept in
// "reserves" until it is hired: then a start date is chosen and the row moves to employees (gets a route number).
type Who = { admin: boolean; device: Record<string, any> | null; actor: string };
const SEASON = ["2026-12-01", "2027-03-31"];
// Owner's rules (2026-12-22): a reserve is valid for 30 days (then it must be entered again, with fresh photos);
// once a city's project has started (its first wave in the launch plan), it may hold at most 5 open reserves.
const RESERVE_DAYS = 30, RESERVE_MAX = 5;
const reserveCutoff = () => new Date(Date.now() - RESERVE_DAYS * 864e5).toISOString();
async function projectStart(region: string, district: string | null) {
  const { data, error } = await db.from("hc_plan").select("district,start_date").eq("region", region);
  if (error) throw error;
  const rows = (data ?? []).filter((p) => p.start_date);
  const own = rows.filter((p) => district && p.district === district);
  const pick = (own.length ? own : rows).map((p) => p.start_date as string).sort()[0];
  return pick ?? SEASON[0];
}
// Owner's rule (2026-12-22): the limit is per user (phone), not per city.
async function reserveCapHit(region: string, district: string | null, deviceId: string) {
  if (saDay() < (await projectStart(region, district))) return null;
  const { count, error } = await db.from("reserves").select("id", { count: "exact", head: true }).is("hired_at", null).is("cancelled_at", null).gte("created_at", reserveCutoff()).eq("device_id", deviceId);
  if (error) throw error;
  return (count ?? 0) >= RESERVE_MAX ? count : null;
}
// Owner's rule (2026-12-24): one pay per person. Hires and reserves are treated the same:
//  - an IBAN belongs to one person: it can't be used for anyone else, hired or in the reserve (bank_taken);
//  - the owner of the account (the person whose ID is given as account holder) can't be another hire or reserve,
//    nor the account holder of another one: otherwise two salaries go to the same person (holder_taken).
async function bankClash(me: { id_number: unknown; iban: unknown; holder_id_number?: unknown }, skip: { employee?: string; reserve?: string } = {}) {
  const myId = digits(me.id_number), ib = ibanOf(me.iban), hid = digits(me.holder_id_number);
  const [emp, res] = await Promise.all([
    db.from("employees").select("id,id_number,iban,holder_id_number,stop_date"),
    db.from("reserves").select("id,id_number,iban,holder_id_number,created_at").is("hired_at", null).gte("created_at", reserveCutoff()),
  ]);
  if (emp.error) throw emp.error;
  if (res.error) throw res.error;
  const today = saDay();
  const others = [
    ...(emp.data ?? []).filter((x) => x.id !== skip.employee).map((x) => ({ ...x, where: "employee", active: !x.stop_date || x.stop_date >= today })),
    ...(res.data ?? []).filter((x) => x.id !== skip.reserve).map((x) => ({ ...x, where: "reserve", active: true })),
  ].filter((x) => digits(x.id_number) && digits(x.id_number) !== myId);
  for (const x of others) if (ib && ibanOf(x.iban) === ib) return { error: "bank_taken", where: x.where };
  for (const x of others.filter((o) => o.active)) {
    const xId = digits(x.id_number), xH = digits(x.holder_id_number);
    if (hid && hid !== myId && (xId === hid || xH === hid)) return { error: "holder_taken", where: x.where };
    if (myId && xH === myId) return { error: "holder_taken", where: x.where };
  }
  return null;
}
// Stop a hire: a date and a reason are required (owner's rule 2026-12-22). Only the user who entered it (or the owner).
async function stopHire(who: Who, body: Record<string, any>) {
  if (!UUID.test(body.id ?? "") || !DATE.test(body.stop_date ?? "")) return json({ ok: false, error: "bad_request" });
  const reason = String(body.reason ?? "").trim().slice(0, 160);
  if (reason.length < 3) return json({ ok: false, error: "missing", missing: ["stop_reason"] });
  const returned = yn(body.uniform_returned);
  const { data: cur, error } = await db.from("employees").select("start_date,stop_date,device_id").eq("id", body.id).maybeSingle();
  if (error) throw error;
  if (!cur) return json({ ok: false, error: "not_found" });
  if (who.device && cur.device_id !== who.device.id) return json({ ok: false, error: "not_your_hire" });
  if (cur.start_date && body.stop_date < cur.start_date) return json({ ok: false, error: "bad_dates" });
  if (cur.stop_date && cur.stop_date === body.stop_date) return json({ ok: true, repeat: true });   // the same stop sent twice (2026-12-25)
  if (returned === null) return json({ ok: false, error: "missing", missing: ["uniform_returned"] });   // owner 2026-12-28
  if (who.device) {
    const cfg = await loadCfg();
    if (cur.stop_date && cfg.stop_once) return json({ ok: false, error: "stop_locked" });
    if (body.stop_date < saDay(-cfg.back_days)) return json({ ok: false, error: "backdated", days: cfg.back_days });
    if (body.stop_date > saDay(cfg.ahead_stop)) return json({ ok: false, error: "too_far", days: cfg.ahead_stop });
  }
  const now = new Date().toISOString();
  const { error: e2 } = await db.from("employees").update({ stop_date: body.stop_date, stopped_at: now, stop_type: "stop", stop_reason: reason,
    uniform_returned: returned, updated_at: now, updated_by: who.actor }).eq("id", body.id);
  if (e2) throw e2;
  return json({ ok: true });
}
// Who sees which reserves: the owner and Kingdom-wide management all; management its region; a normal user its own.
function reserveScope(q: any, who: Who) {
  const d = who.device;
  if (!d) return q;
  if (d.role === "manager") return d.kingdom ? q : q.eq("region", d.region);
  return q.eq("device_id", d.id);
}
async function listReserves(who: Who) {
  // Expired reserves (older than 30 days) are shown for 7 more days, marked, so the user knows to enter them again.
  const q = db.from("reserves").select("id,name_ar,name_en,id_number,nationality,phone,bank_name,region,district,started_with,supervisor,created_at,job_title,flags")
    .is("hired_at", null).is("cancelled_at", null).gte("created_at", new Date(Date.now() - (RESERVE_DAYS + 7) * 864e5).toISOString()).order("created_at", { ascending: false });
  const { data, error } = await reserveScope(q, who);
  if (error) throw error;
  const list = (data ?? []).map(({ flags, ...r }: Record<string, any>) => ({ ...r, dup_review: !!flags?.dup_review }));   // owner 2026-12-25: both copies kept, flagged
  return json({ ok: true, reserves: list, valid_days: RESERVE_DAYS, max: RESERVE_MAX });
}
// Owner's rule (2026-12-24): the RRs Database download has a second sheet with the open reserves. Management with "export" only.
async function exportReserves(who: Who) {
  if (who.device && !(who.device.role === "manager" && permsOf(who.device, await loadCfg()).export)) return json({ ok: false, error: "no_permission" });
  const q = db.from("reserves").select("id,name_ar,name_en,id_number,nationality,phone,region,district,started_with,supervisor,staff_id,device_id,job_title,baladiya_card,baladiya_status,bank_holder,bank_name,iban,holder_id_number,holder_name,bank_holder_differs,created_at")
    .is("hired_at", null).is("cancelled_at", null).gte("created_at", reserveCutoff()).order("created_at", { ascending: false });
  const { data, error } = await reserveScope(q, who);
  if (error) throw error;
  const ids = [...new Set((data ?? []).map((r) => r.device_id).filter(Boolean))] as string[];
  const spv: Record<string, { name: string; phone: string | null }> = {};
  if (ids.length) {
    const { data: ds, error: e2 } = await db.from("devices").select("id,name,phone").in("id", ids);
    if (e2) throw e2;
    for (const d of ds ?? []) spv[d.id] = { name: d.name, phone: d.phone };
  }
  return json({ ok: true, reserves: data ?? [], spv });
}
async function hireReserve(who: Who, body: Record<string, any>) {
  if (!UUID.test(body.id ?? "") || !DATE.test(body.start_date ?? "")) return json({ ok: false, error: "bad_request" });
  const start = body.start_date as string;
  const { data: r, error: e0 } = await reserveScope(db.from("reserves").select("*").eq("id", body.id), who).maybeSingle();
  if (e0) throw e0;
  if (!r || r.cancelled_at) return json({ ok: false, error: "not_found" });
  if (r.hired_at) {
    // The same person sending the same hire twice (double tap, lost reply) gets the first result (2026-12-25).
    if (r.hired_by === who.actor && r.hired_employee_id) {
      const { data: e } = await db.from("employees").select("route_no,emp_code").eq("id", r.hired_employee_id).maybeSingle();
      if (e) return json({ ok: true, repeat: true, route_no: e.route_no, emp_code: e.emp_code, name: r.name_ar || r.name_en });
    }
    return json({ ok: false, error: "reserve_hired" });
  }
  if (r.created_at < reserveCutoff()) return json({ ok: false, error: "reserve_expired" });
  {   // blocked sponsor (owner 2026-12-24): checked again from the reserve's ID photo reading
    let emp = r.employer as string | null;
    if (!emp && r.id_number) {
      const { data: sc } = await db.from("scans").select("data").eq("kind", "id").eq("data->>id_number", digits(r.id_number)).order("at", { ascending: false }).limit(1).maybeSingle();
      emp = (sc?.data as Record<string, any> | undefined)?.employer ?? null;
    }
    const bad = await blockedEmployer(emp);
    if (bad) return json({ ok: false, error: "employer_blocked", employer: bad });
  }
  // Everything is checked again before the hire (owner's rule 2026-12-22): nothing incomplete or wrong reaches the records.
  {
    const miss: string[] = [];
    if (!r.name_ar) miss.push("name_ar"); else if (badName(r.name_ar)) miss.push("bad_name_ar");
    if (!r.name_en) miss.push("name_en"); else if (badName(r.name_en)) miss.push("bad_name_en");
    if (r.nationality && fakeNat(r.nationality)) miss.push("bad_nationality");   // owner 2026-12-28
    if (!idValid(r.id_number)) miss.push("bad_id_number");
    else if (idNatClash(r.id_number, r.nationality)) miss.push("id_nationality");   // owner 2026-12-28
    if (!r.nationality) miss.push("nationality");
    if (!/^05\d{8}$/.test(String(r.phone ?? ""))) miss.push("bad_phone");
    if (!r.district) miss.push("district");
    if (!r.job_title) miss.push("job_title");
    if (!r.baladiya_card) miss.push("baladiya_card");
    else if (r.baladiya_card === "Yes" && !r.baladiya_status) miss.push("baladiya_status");
    if (!r.bank_name) miss.push("bank_name");
    if (!r.bank_holder) miss.push("bank_holder");
    if (!ibanValid(r.iban)) miss.push("bad_iban");
    if (!r.id_image_path) miss.push("id_image");
    if (!r.bank_image_path) miss.push("bank_image");
    if ((r.bank_holder_differs || holderDiffers(r, await ownAccountException(r))) && (!r.holder_id_number || !r.holder_id_image_path)) miss.push("holder_id_image");   // decided again (strict rule 2026-12-24)
    if (!r.staff_id) miss.push("started_with");
    if (yn(body.uniform_received) === null) miss.push("uniform_received");   // owner 2026-12-28
    if (miss.length) return json({ ok: false, error: "missing", missing: miss });
    if (r.staff_id) {
      const { data: st } = await db.from("staff").select("removed_at,region").eq("id", r.staff_id).maybeSingle();
      if (!st || st.removed_at || st.region !== r.region) return json({ ok: false, error: "missing", missing: ["started_with"] });
    }
  }
  if (start < SEASON[0] || start > SEASON[1]) return json({ ok: false, error: "bad_dates" });
  if (r.birth_date) {   // birth date and ID expiry are no longer required (owner 2026-12-23)
    const b = new Date(r.birth_date);
    if (new Date(start) < new Date(Date.UTC(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate()))) return json({ ok: false, error: "under_age" });
  }
  if (who.device) {
    const full = await targetFull(r.region, r.district, start);
    if (full) return budgetError(full);
  }
  if (who.device) {
    const cfg = await loadCfg();
    if (start < saDay(-cfg.back_days)) return json({ ok: false, error: "backdated", days: cfg.back_days });
    if (start > saDay(cfg.ahead_start)) return json({ ok: false, error: "too_far", days: cfg.ahead_start });
  }
  // The same person may not be at work twice; one IBAN belongs to one person.
  const dup = await findOverlap({ ...r, start_date: start, stop_date: null });
  if (dup) return dupError(dup);
  const clashR = await bankClash(r, { reserve: r.id });
  if (clashR) return json({ ok: false, ...clashR });
  const now = new Date().toISOString();
  const row: Record<string, unknown> = { ...r };
  for (const k of ["hired_at", "hired_employee_id", "hired_by", "route_no", "emp_code", "iban_norm", "account_norm"]) delete row[k];
  Object.assign(row, { start_date: start, stop_date: null, stopped_at: null, stop_type: null, uniform_received: yn(body.uniform_received), created_at: now, updated_at: now, updated_by: who.actor,
    flags: { ...(r.flags ?? {}), from_reserve: true, reserve_entered_at: r.created_at, entered_late_days: 0 } });
  const { data: saved, error } = await db.from("employees").insert(row).select("id,route_no,emp_code,region,district").single();
  if (error?.code === "23505") return json({ ok: false, error: "reserve_hired" });   // a same-moment second request (the hire id is the reserve id)
  const refusedR = await dbRefusal(error, row);
  if (refusedR) return refusedR;
  if (error?.code === "2200H") return json({ ok: false, error: "route_full" });
  if (String(error?.message ?? "").startsWith("budget_full")) return json({ ok: false, error: "target_full" });   // the database lock caught a same-moment hire
  if (error) throw error;
  const { error: e2 } = await db.from("reserves").update({ hired_at: now, hired_employee_id: saved.id, hired_by: who.actor, updated_at: now }).eq("id", r.id).is("hired_at", null);
  if (e2) throw e2;
  return json({ ok: true, route_no: saved.route_no, emp_code: saved.emp_code, name: r.name_ar || r.name_en });
}

// Owner 2026-12-28: any user may cancel a reserve they can see (their own; management their region), with a reason.
// The person's data is withdrawn: the photos are deleted and every personal field is emptied. Only the name, the place,
// who entered it and when, and the reason stay, so the cancellation can still be seen. Rows are never deleted.
const RESERVE_WIPE = ["id_number", "doc_type", "nationality", "occupation", "birth_date", "id_expiry", "employer", "religion", "issue_place", "issue_date",
  "bank_holder", "bank_name", "account_number", "iban", "phone", "location", "notes", "id_image_path", "bank_image_path", "holder_id_image_path",
  "holder_name", "holder_id_number", "geo_lat", "geo_lng", "geo_accuracy", "geo_at", "baladiya_card", "baladiya_status"];
async function cancelReserve(who: Who, body: Record<string, any>) {
  const reason = String(body.reason ?? "").trim().slice(0, 200);
  if (!UUID.test(body.id ?? "") || reason.length < 2) return json({ ok: false, error: "bad_request" });
  const { data: r, error: e0 } = await reserveScope(db.from("reserves").select("id,id_number,hired_at,cancelled_at,id_image_path,bank_image_path,holder_id_image_path").eq("id", body.id), who).maybeSingle();
  if (e0) throw e0;
  if (!r) return json({ ok: false, error: "not_found" });
  if (r.cancelled_at) return json({ ok: true, repeat: true });
  if (r.hired_at) return json({ ok: false, error: "reserve_hired" });
  let files = [r.id_image_path, r.bank_image_path, r.holder_id_image_path].filter(Boolean) as string[];
  // A photo still used by another row (a hire or another reserve) is kept; only this person's own files go.
  for (const col of ["id_image_path", "bank_image_path", "holder_id_image_path"]) {
    if (!files.length) break;
    const [e1, r1] = await Promise.all([
      db.from("employees").select(col).in(col, files),
      db.from("reserves").select(col).in(col, files).neq("id", r.id),
    ]);
    const used = new Set([...(e1.data ?? []), ...(r1.data ?? [])].map((x: Record<string, any>) => x[col]));
    if (e1.error || r1.error) files = []; else files = files.filter((p) => !used.has(p));
  }
  if (files.length) {
    const { error: eS } = await db.storage.from("onboarding").remove(files);
    if (eS) console.warn("reserve photos not removed", eS.message);
  }
  const now = new Date().toISOString();
  const wipe: Record<string, unknown> = Object.fromEntries(RESERVE_WIPE.map((k) => [k, null]));
  const { error } = await db.from("reserves").update({ ...wipe, bank_holder_differs: false, flags: {}, cancelled_at: now, cancel_reason: reason, cancelled_by: who.actor, updated_at: now, updated_by: who.actor })
    .eq("id", r.id).is("hired_at", null).is("cancelled_at", null);
  if (error) throw error;
  // A copy of the same person flagged "duplicate - review" is no longer a duplicate once the other one is cancelled.
  if (r.id_number) {
    const { data: twins } = await db.from("reserves").select("id,flags").eq("id_number", r.id_number).is("cancelled_at", null).neq("id", r.id);
    for (const tw of twins ?? []) if (tw.flags?.dup_review) {
      const { dup_review: _d, ...rest } = tw.flags;
      await db.from("reserves").update({ flags: rest }).eq("id", tw.id);
    }
  }
  return json({ ok: true });
}

// Owner 2026-12-28: only the owner may correct a reserve's names, nationality and ID number, after checking its photos.
// No other user (management included). The change is kept in the change log with the old and new values.
async function editReserve(who: Who, body: Record<string, any>) {
  if (!who.admin) return json({ ok: false, error: "no_permission" });
  if (!UUID.test(body.id ?? "")) return json({ ok: false, error: "bad_request" });
  const f = body.fields ?? {};
  const next = { name_ar: String(f.name_ar ?? "").trim().replace(/\s+/g, " ").slice(0, 120), name_en: String(f.name_en ?? "").trim().replace(/\s+/g, " ").toUpperCase().slice(0, 120),
    nationality: String(f.nationality ?? "").trim().slice(0, 60), id_number: digits(f.id_number) };
  const miss: string[] = [];
  if (badName(next.name_ar)) miss.push("bad_name_ar");
  if (badName(next.name_en)) miss.push("bad_name_en");
  if (fakeNat(next.nationality)) miss.push("bad_nationality");
  if (!idValid(next.id_number)) miss.push("bad_id_number");
  else if (idNatClash(next.id_number, next.nationality)) miss.push("id_nationality");
  if (miss.length) return json({ ok: false, error: "missing", missing: miss });
  const { data: r, error: e0 } = await db.from("reserves").select("id,name_ar,name_en,nationality,id_number,hired_at,cancelled_at").eq("id", body.id).maybeSingle();
  if (e0) throw e0;
  if (!r || r.cancelled_at) return json({ ok: false, error: "not_found" });
  if (r.hired_at) return json({ ok: false, error: "reserve_hired" });
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => String(r[k] ?? "") !== next[k]);
  if (!changed.length) return json({ ok: true, repeat: true });
  if (changed.includes("id_number")) {
    const { data: twin } = await db.from("reserves").select("id").eq("id_number", next.id_number).is("hired_at", null).is("cancelled_at", null).neq("id", r.id).gte("created_at", reserveCutoff()).limit(1);
    if (twin?.length) return json({ ok: false, error: "reserve_dup" });
  }
  const patch: Record<string, unknown> = Object.fromEntries(changed.map((k) => [k, next[k]]));
  const now = new Date().toISOString();
  const { error } = await db.from("reserves").update({ ...patch, updated_at: now, updated_by: who.actor }).eq("id", r.id).is("hired_at", null).is("cancelled_at", null);
  const refused = await dbRefusal(error, { ...r, ...patch });
  if (refused) return refused;
  if (error) throw error;
  await db.from("audit_log").insert({ tbl: "reserves", row_id: r.id, op: "UPDATE", actor: who.actor, changed,
    old: Object.fromEntries(changed.map((k) => [k, r[k]])), new: patch });
  return json({ ok: true });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    // holder_image: the Iqama / ID of the bank account's owner, required when the account is in another person's name.
    const { record, id_image, bank_image, holder_image } = body;
    const who = await authorize(req, body);
    if (who === "locked") return json({ ok: false, error: "too_many_tries" });
    if (!who) return json({ ok: false, error: "unauthorized" });
    if (body.action === "reserves") return await listReserves(who);
    if (body.action === "hire_reserve") return await hireReserve(who, body);
    if (body.action === "cancel_reserve") return await cancelReserve(who, body);
    if (body.action === "edit_reserve") return await editReserve(who, body);
    if (body.action === "reserves_export") return await exportReserves(who);
    if (body.action === "stop") return await stopHire(who, body);
    if (!record || !UUID.test(record.id)) return json({ ok: false, error: "bad_request" });
    for (const img of [id_image, bank_image, holder_image]) if (img != null && (typeof img !== "string" || !img.startsWith("data:image/jpeg;base64,"))) return json({ ok: false, error: "bad_request" });
    // Rule: only the owner works across regions. A phone must be linked to a person (and so to a region).
    if (who.device && !who.device.region) return json({ ok: false, error: "no_region" });
    const cfg = await loadCfg();
    const can = who.device ? permsOf(who.device, cfg) : null;   // null = the owner (everything)
    const now = new Date().toISOString();

    // The city may change, but only to another city of the same region.
    const cityIn = (region: string | null, fallback: string | null) => region && DISTRICT_REGION[record.district] === region ? record.district : fallback;

    const { data: cur, error: e0 } = await db.from("employees").select("*").eq("id", record.id).maybeSingle();
    if (e0) throw e0;
    // A reserve (owner's request 2026-12-22): a new entry saved to the reserve list, with no start date.
    const reserve = !cur && record.reserve === true;
    if (reserve) {
      const { data: had, error: eR } = await db.from("reserves").select("id").eq("id", record.id).maybeSingle();
      if (eR) throw eR;
      if (had) return json({ ok: true, reserve: true });   // the same reserve sent again (a resend after a lost reply)
      record.start_date = null; record.stop_date = null; record.replaces_id = null;
    }

    // Owner's rule (2026-12-18): after a hire is saved, only the user (phone) that entered it may touch it,
    // and only to stop it with a stop date. No one else, in any region, may stop or change it.
    if (cur && who.device && cur.device_id !== who.device.id) return json({ ok: false, error: "not_your_hire" });
    // Stop rules for phones (the owner is not limited).
    const stopCheck = (stop: string | null) => {
      if (!who.device || stop === (cur?.stop_date ?? null)) return null;
      if (cur?.stop_date && cfg.stop_once) return json({ ok: false, error: "stop_locked" });
      if (!stop) return null;
      if (cur?.start_date && stop < cur.start_date) return json({ ok: false, error: "bad_dates" });
      if (stop < saDay(-cfg.back_days)) return json({ ok: false, error: "backdated", days: cfg.back_days });
      if (stop > saDay(cfg.ahead_stop)) return json({ ok: false, error: "too_far", days: cfg.ahead_stop });
      return null;
    };

    // ---------- an existing hire, changed by a phone: stop it, and (with "edit") small corrections ----------
    // When the owner turned the lock off, a phone with "edit" changes everything through the full path below.
    if (cur && who.device) {
      const fix = false;   // owner's rule: no manual changes after saving, only the stop date
      const patch: Record<string, unknown> = { updated_at: now, updated_by: who.actor };

      // Stop: set once. Changing or undoing it is for the owner only.
      const stop = DATE.test(record.stop_date ?? "") ? record.stop_date : null;
      if (stop !== (cur.stop_date ?? null)) {
        const bad = stopCheck(stop);
        if (bad) return bad;
        Object.assign(patch, { stop_date: stop, stopped_at: stop ? now : null, stop_type: stop ? "stop" : null });
        if (stop) {
          const reason = String(record.stop_reason ?? "").trim().slice(0, 160);
          if (reason.length < 3) return json({ ok: false, error: "missing", missing: ["stop_reason"] });
          patch.stop_reason = reason;
          const returned = yn(record.uniform_returned);   // owner 2026-12-28
          if (returned === null) return json({ ok: false, error: "missing", missing: ["uniform_returned"] });
          patch.uniform_returned = returned;
        }
      }
      if (!("stop_date" in patch)) {
        // The same hire sent again unchanged (e.g. a resend after a lost reply) is fine; any change is refused.
        const changed = ["name_ar", "name_en", "id_number", "phone", "iban", "bank_name", "bank_holder", "start_date", "job_title", "nationality"]
          .some((k) => k in record && String(record[k] ?? "").trim() !== String(cur[k] ?? "").trim() && !(k === "phone" && digits(record[k]).slice(-9) === digits(cur[k]).slice(-9)));
        if (changed || id_image || bank_image || holder_image) return json({ ok: false, error: "no_edit" });
        return json({ ok: true, stop_only: true, route_no: cur.route_no ?? null });
      }
      if (fix) {
        // Core facts are locked: tell management exactly which ones it tried to change.
        if (id_image || bank_image) return json({ ok: false, error: "locked", fields: [id_image ? "id_image" : "", bank_image ? "bank_image" : ""].filter(Boolean) });
        const tried = LOCKED.filter((k) => k in record && String(record[k] ?? "").trim() !== String(cur[k] ?? "").trim());
        if (tried.length) return json({ ok: false, error: "locked", fields: tried });
        if ("phone" in record) {
          const m = digits(record.phone).match(/^(?:00966|966|0)?(5\d{8})$/);
          if (!m) return json({ ok: false, error: "missing", missing: ["bad_phone"] });
          patch.phone = "0" + m[1];
        }
        const ch = String(record.channel ?? "").toUpperCase();
        if (["MT", "TT", "WH"].includes(ch)) patch.channel = ch;
        for (const k of ["location", "notes"]) if (k in record) patch[k] = String(record[k] ?? "").trim() || null;
        Object.assign(patch, extraFields(record));
        const br = branchList(record.branch_codes);
        if (br !== null) {
          if (!(await branchesOk(br, cur.region))) return json({ ok: false, error: "bad_branch" });
          patch.branch_codes = br;
        }
      }
      const { error } = await db.from("employees").update(patch).eq("id", record.id);
      if (error) throw error;
      return json({ ok: true, stop_only: !fix, route_no: cur.route_no ?? null });
    }

    // ---------- a new hire (any approved phone), or any change by the owner ----------
    const row: Record<string, unknown> = { id: record.id, updated_at: now, updated_by: who.actor };
    for (const k of TEXT) row[k] = String(record[k] ?? "").trim() || null;
    for (const k of DATES) row[k] = DATE.test(record[k] ?? "") ? record[k] : null;
    // Channel (MT / TT / WH): needed for a new hire; an older hire without one keeps what it has.
    const channel = ["MT", "TT", "WH"].includes(String(record.channel ?? "").toUpperCase()) ? String(record.channel).toUpperCase() : null;
    if (channel) row.channel = channel;
    let staff: { id: string; name: string; region: string; district: string } | null = null;
    // Owner's rule (2026-12-22): every user picks "started with" from the people of their own region (checked below);
    // who entered the hire is always taken from the phone. An older copy of the app that sends no person falls back
    // to the user themselves (the rule of 2026-12-21).
    if (!cur && who.device && who.device.role !== "manager" && !UUID.test(record.staff_id ?? "")) {
      const d = who.device;
      if (d.staff_id) {
        const { data: own, error: eO } = await db.from("staff").select("id,name,region,district,removed_at").eq("id", d.staff_id).maybeSingle();
        if (eO) throw eO;
        if (own && !own.removed_at && own.region === d.region) staff = own;
      }
      if (!staff && d.phone) {
        // Already on the list (e.g. the Almarai supervisors from the Manpower file): the same mobile in the same region.
        const { data: byPhone, error: eP } = await db.from("staff").select("id,name,region,district").eq("phone", d.phone).eq("region", d.region).is("removed_at", null).limit(1).maybeSingle();
        if (eP) throw eP;
        if (byPhone) {
          staff = byPhone;
          const { error: eL } = await db.from("devices").update({ staff_id: byPhone.id }).eq("id", d.id);
          if (eL) throw eL;
        }
      }
      if (!staff) {
        const { data: made, error: eM } = await db.from("staff").insert({ name: d.name, job_title: "Supervisor", region: d.region,
          district: REGION_MAIN[d.region as string] ?? null, role: "supervisor", phone: d.phone ?? null }).select("id,name,region,district").single();
        if (eM) throw eM;
        staff = made;
        const { error: eL } = await db.from("devices").update({ staff_id: made.id }).eq("id", d.id);
        if (eL) throw eL;
      }
    } else if (UUID.test(record.staff_id ?? "")) {
      const { data, error: e1 } = await db.from("staff").select("id,name,region,district,removed_at").eq("id", record.staff_id).maybeSingle();
      if (e1) throw e1;
      if (data && (!data.removed_at || cur?.staff_id === data.id)) staff = data;
    }
    // Hiring rule: nothing is saved unless the hire is complete. Every missing item is reported back.
    const missing: string[] = [];
    if (!row.name_ar && !row.name_en) missing.push("name");
    if (!row.id_number) missing.push("id_number");
    if (!id_image && !cur?.id_image_path) missing.push("id_image");
    if (!bank_image && !cur?.bank_image_path) missing.push("bank_image");
    if (!row.iban) missing.push("iban");
    const ph = digits(record.phone), m = ph.match(/^(?:00966|966|0)?(5\d{8})$/);
    row.phone = m ? "0" + m[1] : null;
    if (!ph) missing.push("phone"); else if (!m) missing.push("bad_phone");
    if (!staff) missing.push("started_with");
    if (!row.start_date && !reserve) missing.push("start_date");
    // The uniform (owner 2026-12-28): a new hire (or a replacement) answers "received?"; a new stop answers "returned?";
    // a replacement also answers "returned?" for the hire it replaces. A reserve is asked when it is hired.
    if (!cur && !reserve) {
      row.uniform_received = yn(record.uniform_received);
      if (row.uniform_received === null) missing.push("uniform_received");
    }
    if (row.stop_date && !cur?.stop_date) {
      row.uniform_returned = yn(record.uniform_returned);
      if (row.uniform_returned === null) missing.push("uniform_returned");
    }
    const oldReturned = yn(record.replace_uniform_returned);
    if (!cur && UUID.test(record.replaces_id ?? "") && oldReturned === null) missing.push("replace_uniform_returned");
    // A new hire: every field of the RRs Database sheet must be answered (the channel is no longer asked).
    if (!cur) {
      if (row.name_ar && !row.name_en) missing.push("name_en");
      if (row.name_en && !row.name_ar) missing.push("name_ar");
      if (!row.nationality) missing.push("nationality");
      else if (fakeNat(row.nationality)) missing.push("bad_nationality");   // owner 2026-12-28
      if (row.name_en && badName(row.name_en)) missing.push("bad_name_en");
      if (row.name_ar && badName(row.name_ar)) missing.push("bad_name_ar");
      if (!record.district) missing.push("district");
      const x = extraFields(record);
      if (!x.job_title) missing.push("job_title");
      if (!x.baladiya_card) missing.push("baladiya_card");
      else if (x.baladiya_card === "Yes" && !x.baladiya_status) missing.push("baladiya_status");
      if (!row.bank_name) missing.push("bank_name");
      if (!row.bank_holder) missing.push("bank_holder");
      // Owner's rules (2026-12-22): the date of birth and the ID's expiry date are required (an expired ID is allowed, owner 2026-12-23).
      // (owner 2026-12-23: birth date and ID expiry are no longer required)
      if (reserve && row.birth_date) {
        const b = new Date(row.birth_date as string);
        if (new Date(saDay()) < new Date(Date.UTC(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate()))) missing.push("under_age");
      }
    }
    const g = record.geo ?? {};
    const geoOk = [g.lat, g.lng].every((v) => typeof v === "number" && Number.isFinite(v)) && Math.abs(g.lat) <= 90 && Math.abs(g.lng) <= 180;
    if (!cur && can?.gps && !geoOk) missing.push("location_gps");
    // Owner's rule (2026-12-21): an account in another person's name needs that person's ID number and a photo of their Iqama / ID.
    const ownException = await ownAccountException(row);   // owner 2026-12-28
    const otherHolder = !!row.bank_holder && holderDiffers(row, ownException);
    if (otherHolder) {
      // (a hire saved before this rule keeps what it has; the owner may fill it in later)
      row.holder_id_number = digits(row.holder_id_number) || (cur?.holder_id_number ?? null);
      if (!row.holder_name) row.holder_name = cur?.holder_name || row.bank_holder;
      if (!row.holder_id_number) { if (!cur) missing.push("holder_id_number"); }
      else if (!holderIdValid(row.holder_id_number)) missing.push("bad_holder_id");
      else if (row.holder_id_number === digits(row.id_number)) missing.push("holder_same_id");
      if (!holder_image && !cur) missing.push("holder_id_image");
    } else if (row.bank_holder) { row.holder_name = null; row.holder_id_number = null; }

    // Owner's fixed rules (2026-12-22), a new hire is never saved unless all of these hold:
    //  - the ID number is an ID / Iqama number and the IBAN is an IBAN (one is never typed in the other's place);
    //  - every photo was read, and is what its box asks for: the ID box an ID, the bank box a bank document,
    //    the account owner's box an ID (doc_seen from the photo reader);
    //  - what was typed matches the photo: the ID number on the ID, the IBAN on the bank document;
    //  - an account in another person's name: that person's ID photo is required, and the ID number and the name on it
    //    must match the typed account owner's ID number and the account holder's name on the bank document.
    let blockedSponsor: string | null = null;
    if (!cur) {
      const idN = digits(row.id_number), ibanN0 = ibanOf(row.iban);
      if (row.id_number && !idValid(idN)) missing.push("bad_id_number");
      else if (idNatClash(idN, row.nationality)) missing.push("id_nationality");   // owner 2026-12-28: 1 = Saudi only, 2 = Iqama
      if (row.iban && !ibanValid(ibanN0)) missing.push("bad_iban");
      const scanOf = async (img: string | null, kind: string) => {
        if (!img) return null;
        const { data } = await db.from("scans").select("data").eq("image_sha", await sha256(img)).eq("kind", kind).order("at", { ascending: false }).limit(1).maybeSingle();
        return (data?.data ?? null) as Record<string, any> | null;
      };
      const sId = await scanOf(id_image, "id"), sBank = await scanOf(bank_image, "bank");
      // The employer (sponsor) is taken from the photo, never from what was typed; a blocked sponsor is refused.
      if (sId?.employer) row.employer = String(sId.employer).slice(0, 200);
      blockedSponsor = await blockedEmployer(sId?.employer || row.employer);
      // Owner's rule (relaxed 2026-12-23): what is saved must agree with the photo, allowing for small misreads.
      if (id_image) {
        if (!sId) missing.push("id_unread");
        else if (sId.doc_seen !== "id") missing.push("wrong_doc_id");
        else {
          // Owner's rule (2026-12-24, strict): no editing. The ID number and both names must be read clearly and saved exactly as read.
          const sN = digits(sId.id_number);
          if (sN.length !== 10 || !norm(sId.name_ar) || !norm(sId.name_en)) missing.push("id_unclear");
          else {
            if (sN !== idN) missing.push("id_mismatch");
            if (norm(sId.name_ar) !== norm(row.name_ar) || norm(sId.name_en) !== norm(row.name_en)) missing.push("name_mismatch");
          }
          const nameOk = (sId.name_ar && shareWord(sId.name_ar, row.name_ar)) || (sId.name_en && shareWord(sId.name_en, row.name_en)) || (!sId.name_ar && !sId.name_en);
          if (!nameOk) missing.push("name_mismatch");
          else if (!firstNameKept(sId.name_en, sId.name_ar, row.name_en) || !firstNameKept(sId.name_en, sId.name_ar, row.name_ar)) missing.push("name_mismatch");   // first name replaced (strict, 2026-12-24)
        }
      }
      if (bank_image) {
        if (!sBank) missing.push("bank_unread");
        else if (sBank.doc_seen !== "bank") missing.push("wrong_doc_bank");
        else {
          const sI = ibanOf(sBank.iban);
          // Owner's rule (2026-12-24, strict): the IBAN and the account holder must be read clearly and saved exactly as read.
          if (!ibanValid(sI) || !norm(sBank.bank_holder)) missing.push("bank_unclear");
          else {
            if (sI !== ibanN0) missing.push("iban_mismatch");
            if (norm(sBank.bank_holder) !== norm(row.bank_holder)) missing.push("bank_holder_mismatch");
          }
          if (norm(sBank.bank_holder) && (!shareWord(sBank.bank_holder, row.bank_holder) || !firstNameKept(sBank.bank_holder, null, row.bank_holder))) missing.push("bank_holder_mismatch");   // first name kept (strict, 2026-12-24)
        }
      }
      if (otherHolder) {
        const sH = await scanOf(holder_image, "id");
        if (holder_image) {
          const words = (s: unknown) => norm(s).split(" ").filter((w) => w.length > 2);
          const hn = new Set(words(`${sH?.name_ar ?? ""} ${sH?.name_en ?? ""}`));
          if (!sH) missing.push("holder_unread");
          else if (sH.doc_seen !== "id") missing.push("wrong_doc_holder");
          else if (digits(sH.id_number).length !== 10 || (!norm(sH.name_ar) && !norm(sH.name_en))) missing.push("holder_unclear");   // strict 2026-12-24
          else if (digits(sH.id_number) !== digits(row.holder_id_number)) missing.push("holder_id_mismatch");
          else if (hn.size && (!words(row.bank_holder).some((w) => hn.has(w)) || namesDiffer(sH?.name_en, sH?.name_ar, row.bank_holder) === true)) missing.push("holder_name_mismatch");   // owner's ID must BE the account holder (strict, 2026-12-24)
        }
      }
    }
    if (blockedSponsor) return json({ ok: false, error: "employer_blocked", employer: blockedSponsor });
    if (missing.length) return json({ ok: false, error: "missing", missing: [...new Set(missing)] });

    // Dates (phones only, owner's settings): no start date too far back or ahead, and the stop rules.
    if (who.device) {
      if (row.start_date !== (cur?.start_date ?? null)) {
        if ((row.start_date as string) < saDay(-cfg.back_days)) return json({ ok: false, error: "backdated", days: cfg.back_days });
        if ((row.start_date as string) > saDay(cfg.ahead_start)) return json({ ok: false, error: "too_far", days: cfg.ahead_start });
      }
      const bad = stopCheck(row.stop_date as string | null);
      if (bad) return bad;
    }

    // Rule: one bank account belongs to one person. The same account may come back for the same person (a re-hire).
    // Another person's account: the owner may save it anyway (and phones too when the owner allowed it in the settings);
    // it is then flagged for the owner with the other hires' codes.
    const ibanN = ibanOf(row.iban), acctN = digits(row.account_number);
    const sameBank: { id_number: string | null; emp_code: number | null }[] = [];
    for (const [col, v] of [["iban_norm", ibanN], ["account_norm", acctN]]) {
      if (!v) continue;
      const { data, error: e3 } = await db.from("employees").select("id_number,emp_code").neq("id", row.id as string).eq(col, v);
      if (e3) throw e3;
      sameBank.push(...(data ?? []));
    }
    const sharedWith = [...new Set(sameBank.filter((x) => norm(x.id_number) !== norm(row.id_number)).map((x) => x.emp_code ?? x.id_number))];
    if (sharedWith.length) return json({ ok: false, error: "bank_taken" });   // one IBAN = one person, for everyone
    if (reserve) {
      // Not twice in the reserve list, and the reserve's IBAN not used by another person waiting there.
      const { data: open, error: eO } = await db.from("reserves").select("id_number,iban,created_at").is("hired_at", null);
      if (eO) throw eO;
      if ((open ?? []).some((x) => norm(x.id_number) === norm(row.id_number) && x.created_at >= reserveCutoff())) return json({ ok: false, error: "reserve_dup" });
      if ((open ?? []).some((x) => ibanOf(x.iban) === ibanN && norm(x.id_number) !== norm(row.id_number) && x.created_at >= reserveCutoff())) return json({ ok: false, error: "bank_taken" });
    }
    // One pay per person, hires and reserves alike (owner 2026-12-24).
    if (!cur) {
      const clash = await bankClash(row, { employee: row.id as string });
      if (clash) return json({ ok: false, ...clash });
    }
    // A phone can't put a hire's pay into the account of someone on the roster or a user of the app (holder name).
    if (who.device) {
      const { data: st } = await db.from("staff").select("name");
      const { data: dv } = await db.from("devices").select("name").eq("status", "approved");
      const holder = norm(row.bank_holder);
      const emp = new Set([norm(row.name_ar), norm(row.name_en)]);
      if (holder && !emp.has(holder) && [...(st ?? []), ...(dv ?? [])].some((p) => norm(p.name) === holder)) return json({ ok: false, error: "bank_staff" });
    }

    const s = staff!;
    if (!cur && geoOk) Object.assign(row, {
      geo_lat: g.lat, geo_lng: g.lng, geo_accuracy: typeof g.accuracy === "number" && Number.isFinite(g.accuracy) ? Math.round(g.accuracy) : null,
      geo_at: now,
    });
    if (who.device) {
      // Kingdom-wide management (the project manager, owner's rule 2026-12-21) hires in any region; everyone else in their own.
      if (s.region !== who.device.region && !(who.device.kingdom && who.device.role === "manager")) return json({ ok: false, error: "wrong_region" });
      if (cur) row.supervisor = cur.supervisor;   // an edit keeps who entered the hire
      else { row.device_id = who.device.id; row.supervisor = who.device.name; }
    } else row.supervisor = cur?.supervisor || row.supervisor || "المدير";
    row.staff_id = s.id; row.started_with = s.name; row.region = s.region;
    row.district = cityIn(s.region, s.district);
    Object.assign(row, extraFields(record));
    const br = branchList(record.branch_codes);
    if (br !== null) {
      if (!(await branchesOk(br, row.region as string))) return json({ ok: false, error: "bad_branch" });
      row.branch_codes = br;
    }

    if (row.stop_date && row.start_date && (row.stop_date as string) < (row.start_date as string)) return json({ ok: false, error: "bad_dates" });
    // Hiring rule: 18 or older on the start date (checked when both dates are known).
    if (row.birth_date && row.start_date) {
      const b = new Date(row.birth_date as string), st = new Date(row.start_date as string);
      const eighteenth = new Date(Date.UTC(b.getUTCFullYear() + 18, b.getUTCMonth(), b.getUTCDate()));
      if (st < eighteenth) return json({ ok: false, error: "under_age" });
    }
    const dup = await findOverlap(row as Record<string, string | null>);
    if (dup) return dupError(dup);
    // The target cap: a new hire by a phone (not a reserve, not a replacement, which keeps the count) above the target is refused.
    if (!cur && !reserve && who.device && !UUID.test(record.replaces_id ?? "")) {
      const full = await targetFull(row.region as string, row.district as string | null, (row.start_date as string | null) ?? null);
      if (full) return budgetError(full);
    }
    // At most 5 open reserves per city once its project has started (the owner is not limited).
    if (reserve && who.device) {
      const n = await reserveCapHit(row.region as string, row.district as string | null, who.device.id);
      if (n != null) return json({ ok: false, error: "reserve_full", max: RESERVE_MAX });
    }
    row.stopped_at = row.stop_date === (cur?.stop_date ?? null) ? (cur?.stopped_at ?? null) : row.stop_date ? now : null;

    // Warning flags for the owner: typed data that differs from the photo, an account in another name, a late entry.
    const flags: Record<string, unknown> = { ...(cur?.flags ?? {}) };
    if (id_image) { const c = await scanCheck("id", id_image, row); flags.id_scan = c.status; flags.id_edited = c.edited; }
    if (bank_image) { const c = await scanCheck("bank", bank_image, row); flags.bank_scan = c.status; flags.bank_edited = c.edited; }
    // A replacement: the new hire is linked to the hire it replaces (ended as "replaced", not yet replaced, same scope).
    // Owner's rules (2026-12-22): the only thing they share is the route number; the replacement is fully documented
    // like any hire (ID, photos, bank) and may not reuse the replaced hire's ID, IBAN or mobile.
    let replaces: { id: string } | null = null;
    // Safe replacement (owner 2026-12-25): the app no longer ends the old hire first. It sends the replacement with the
    // old hire's last day and the reason; the old hire is ended only after the replacement is saved (below). The older
    // way (the old hire already ended as "replaced") is still accepted for copies of the app not yet updated.
    let replaceStop: { date: string; reason: string } | null = null;
    if (!cur && UUID.test(record.replaces_id ?? "")) {
      const { data: old, error: e4 } = await db.from("employees").select("id,region,district,device_id,stop_type,stop_date,start_date,replaced_by,route_no,id_number,iban,phone").eq("id", record.replaces_id).maybeSingle();
      if (e4) throw e4;
      if (!old || old.replaced_by) return json({ ok: false, error: "replace_invalid" });
      // Owner 2026-12-30: management allowed to stop employees may replace any hire it sees, not only the ones it entered.
      const mgr = who.device?.role === "manager" ? permsOf(who.device, cfg) : null;
      const mgrMay = !!mgr && mgr.stop && mgr.all_region && (who.device!.kingdom || old.region === who.device!.region);
      if (who.device && old.device_id !== who.device.id && !mgrMay) return json({ ok: false, error: "not_your_hire" });
      // Owner 2026-12-29: the replacement is in the same region and city as the employee it replaces.
      if (old.region !== row.region || (old.district ?? null) !== (row.district ?? null)) return json({ ok: false, error: "replace_place" });
      if (old.stop_type !== "replaced") {
        if (old.stop_date) return json({ ok: false, error: "replace_invalid" });   // ended by a normal stop: not replaceable
        const date = DATE.test(record.replace_date ?? "") ? String(record.replace_date) : "";
        const reason = String(record.replace_reason ?? "").trim().slice(0, 80);
        if (!date || reason.length < 3) return json({ ok: false, error: "missing", missing: ["replace_info"] });
        if (old.start_date && date < old.start_date) return json({ ok: false, error: "bad_dates" });
        if (who.device && (cfg.replace_days <= 0 || !old.start_date || old.start_date < saDay(-cfg.replace_days))) return json({ ok: false, error: "replace_late", days: cfg.replace_days });
        if (date > saDay() && date > (old.start_date ?? "")) return json({ ok: false, error: "too_far", days: 0 });
        replaceStop = { date, reason };
      }
      const same = [norm(old.id_number) && norm(old.id_number) === norm(row.id_number) ? "id_number" : "",
        ibanOf(old.iban) && ibanOf(old.iban) === ibanOf(row.iban) ? "iban" : "",
        digits(old.phone) && digits(old.phone).slice(-9) === digits(row.phone).slice(-9) ? "phone" : ""].filter(Boolean);
      if (same.length) return json({ ok: false, error: "replace_same", fields: same });
      replaces = old; row.replaces_id = old.id; row.route_no = old.route_no;
    }
    flags.bank_shared = sharedWith.length ? sharedWith : false;
    // Decided here from the names, not by the user: another person's account is accepted and flagged.
    flags.holder_differs = row.bank_holder || !cur ? holderDiffers(row, ownException) : !!cur.bank_holder_differs;
    row.bank_holder_differs = flags.holder_differs;
    if (ownException) flags.own_account_exception = "owner 2026-12-28";   // kept on the record so the owner sees why
    const entered = (cur?.created_at ?? now).slice(0, 10);
    const late = reserve ? 0 : Math.round((Date.parse(entered) - Date.parse(row.start_date as string)) / 864e5);
    flags.entered_late_days = late > 0 ? late : 0;
    row.flags = flags;

    if (id_image) row.id_image_path = await upload(record.id, "id", id_image);
    if (bank_image) row.bank_image_path = await upload(record.id, "bank", bank_image);
    if (holder_image && otherHolder) row.holder_id_image_path = await upload(record.id, "holder", holder_image);

    if (row.stop_date !== (cur?.stop_date ?? null)) row.stop_type = row.stop_date ? (cur?.stop_type === "replaced" ? "replaced" : "stop") : null;
    if (reserve) {
      const { error: eI } = await db.from("reserves").insert(row);
      if (eI?.code === "23505") return json({ ok: true, reserve: true, repeat: true });   // the same reserve sent twice at the same moment
      const refusedRes = await dbRefusal(eI, row);
      if (refusedRes) return refusedRes;
      if (eI) throw eI;
      return json({ ok: true, reserve: true });
    }
    // Safe replacement (owner 2026-12-25): the old hire is ended, the replacement saved and the two linked in ONE database
    // transaction (save_replacement). If the old hire was already ended or replaced, or the insert is refused, nothing changes.
    const { data: saved, error } = cur ? await db.from("employees").update(row).eq("id", record.id).select("route_no,emp_code").single()
      : replaceStop ? await db.rpc("save_replacement", { p_row: row, p_old: replaces!.id, p_date: replaceStop.date, p_reason: replaceStop.reason, p_actor: who.actor }).single()
      : await db.from("employees").insert(row).select("route_no,emp_code").single();
    if (replaceStop && String(error?.message ?? "").includes("replace_invalid")) {
      // The same replacement sent twice at the same moment: the first one did it all; answer with it.
      const { data: first } = await db.from("employees").select("route_no,emp_code,device_id").eq("id", record.id).maybeSingle();
      if (first && (!who.device || first.device_id === who.device.id)) return json({ ok: true, repeat: true, route_no: first.route_no ?? null, emp_code: first.emp_code ?? null });
      return json({ ok: false, error: "replace_invalid" });
    }
    if (replaceStop && String(error?.message ?? "").includes("replace_late")) return json({ ok: false, error: "replace_late", days: cfg.replace_days });
    if (!cur && error?.code === "23505") {
      // The same hire sent twice at the same moment (double tap, lost reply): the first one is saved; answer with it (2026-12-25).
      const { data: first } = await db.from("employees").select("route_no,emp_code,device_id").eq("id", record.id).maybeSingle();
      if (first && (!who.device || first.device_id === who.device.id)) return json({ ok: true, repeat: true, route_no: first.route_no ?? null, emp_code: first.emp_code ?? null });
    }
    const refused = await dbRefusal(error, row);
    if (refused) return refused;
    if (error?.code === "2200H") return json({ ok: false, error: "route_full" });   // all 5000 route numbers are used
    if (String(error?.message ?? "").startsWith("budget_full")) return json({ ok: false, error: "target_full" });   // the database lock caught a same-moment hire
    if (error) throw error;
    if (replaces && oldReturned !== null) {   // owner 2026-12-28: did the replaced hire hand the uniform back
      const { error: eU } = await db.from("employees").update({ uniform_returned: oldReturned }).eq("id", replaces.id);
      if (eU) throw eU;
    }
    if (replaces && !replaceStop) {   // the older way: the old hire was already ended as "replaced"
      const { error: e5 } = await db.from("employees").update({ replaced_by: record.id, updated_at: now, updated_by: who.actor }).eq("id", replaces.id).is("replaced_by", null);
      if (e5) throw e5;
    }
    const showTarget = !who.device || (who.device.role === "manager" && can!.dash);
    return json({ ok: true, route_no: saved?.route_no ?? null, emp_code: saved?.emp_code ?? null, target: showTarget ? await targetFor(row.region as string, row.district as string | null) : null });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
