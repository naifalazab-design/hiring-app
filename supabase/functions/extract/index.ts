// Reads an ID / Iqama or bank card photo with Claude and returns the fields as JSON.
// Each reading is kept (scans) under the photo's fingerprint, so the save can flag data typed differently from the photo.
// Secrets (set once in Supabase): ANTHROPIC_API_KEY, APP_PASSCODE.
import Anthropic from "npm:@anthropic-ai/sdk@1.10.0";
import { createClient } from "npm:@supabase/supabase-js@2.119.1";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
// Allowed callers: the owner (APP_PASSCODE, with a limit on wrong tries) or a phone the owner approved.
// Returns the caller (device id, or "" for the owner), false, or "locked".
async function authorized(req: Request, body: { passcode?: string; device_token?: string }): Promise<string | false | "locked"> {
  if (typeof body.passcode === "string" && body.passcode) {
    const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
    const { count } = await db.from("auth_fail").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", new Date(Date.now() - 15 * 60e3).toISOString());
    if ((count ?? 0) >= 8) return "locked";
    if ((await sha256(body.passcode)) === (await sha256(Deno.env.get("APP_PASSCODE") ?? "\u0000"))) return "";
    await db.from("auth_fail").insert({ ip });
    return false;
  }
  if (typeof body.device_token !== "string" || !/^[0-9a-f]{64}$/.test(body.device_token)) return false;
  const { data } = await db.from("devices").select("id,status,expires_at").eq("token_hash", await sha256(body.device_token)).maybeSingle();
  if (data?.expires_at && Date.parse(data.expires_at) < Date.now()) return false;   // activation-code period ended
  return data?.status === "approved" ? data.id : false;
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

const SPECS: Record<string, { fields: string[]; prompt: string }> = {
  // Only what the hiring sheet needs (RRs Database): names, ID number, nationality; account holder, bank name and IBAN.
  id: {
    fields: ["name_ar", "name_en", "id_number", "nationality", "birth_date", "id_expiry", "employer"],
    prompt: `يُفترض أن تكون هذه صورة هوية وطنية سعودية أو إقامة (هوية مقيم) أو وثيقة هوية مشابهة.
استخرج هذه الحقول فقط كما هي مكتوبة في الوثيقة بدقة:
- name_ar: الاسم بالعربي كاملاً. name_en: الاسم بالإنجليزي كاملاً كما هو مطبوع.
- إذا لم يكن الاسم الإنجليزي مطبوعاً في الوثيقة، أو مكتوباً NA أو N/A أو غير ذلك مما ليس اسماً: اكتب في name_en الاسم العربي نفسه بحروف إنجليزية كبيرة بالتهجئة الشائعة في السعودية والخليج، اسماً اسماً وبنفس الترتيب ودون حذف أو إضافة (مثال: نواف محمد يحيى ← NAWAF MOHAMMED YAHYA، عبدالله ← ABDULLAH)، واجعل name_en_source = "translated". إذا كان الاسم الإنجليزي مطبوعاً فانقله كما هو واجعل name_en_source = "printed".
- id_number: رقم الهوية/الإقامة (10 أرقام عادةً) بالأرقام الإنجليزية فقط.
- nationality: الجنسية بالعربي كما في الوثيقة (للهوية الوطنية: سعودي).
- birth_date: تاريخ الميلاد بالميلادي بصيغة YYYY-MM-DD. إذا كان مكتوباً بالهجري فقط فحوّله إلى الميلادي بدقة.
- id_expiry: تاريخ انتهاء الهوية/الإقامة بالميلادي بصيغة YYYY-MM-DD. إذا كان مكتوباً بالهجري فقط فحوّله إلى الميلادي بدقة.
- employer: صاحب العمل / الكفيل كما هو مكتوب في الإقامة بالعربي (مثل: شركة ... المحدودة، أو اسم الكفيل الفرد). للهوية الوطنية السعودية أو إذا لم يظهر اتركه "". هذا الحقل لا يؤثر على clear.
- حوّل الأرقام العربية (٠١٢٣) إلى إنجليزية (0123).
- إذا لم يظهر حقل أو لم يكن مقروءاً اترك قيمته "" ولا تخمّن.
- doc_seen: نوع الوثيقة في الصورة فعلاً: "id" إذا كانت هوية وطنية أو إقامة أو جواز، "bank" إذا كانت بطاقة بنكية أو شهادة آيبان أو كشف حساب، "other" لأي شيء آخر.
- notes: اذكر باختصار فقط ما لم تستطع قراءته بوضوح من هذه الحقول، أو "" إذا كل شيء واضح.
- clear: true فقط إذا كانت الصورة واضحة وكل الحقول المطلوبة (الاسم بالعربي، والاسم بالإنجليزي إن كان مطبوعاً في الوثيقة، رقم الهوية، الجنسية، تاريخ الميلاد، تاريخ الانتهاء) مقروءة بثقة تامة — عدم وجود الاسم الإنجليزي في الوثيقة أصلاً لا يجعلها غير واضحة؛ false إذا كانت الصورة مقصوصة أو مهزوزة أو مظلمة أو فيها انعكاس أو أي حقل غير مؤكد.`,
  },
  bank: {
    fields: ["bank_holder", "bank_name", "iban"],
    prompt: `يُفترض أن تكون هذه صورة بطاقة بنكية أو شهادة آيبان أو كشف/خطاب حساب بنكي (غالباً بنك سعودي).
استخرج هذه الحقول فقط:
- bank_holder: اسم صاحب الحساب كما هو مكتوب (بالعربي أو الإنجليزي كما يظهر).
- bank_name: اسم البنك بالعربي (مثل: مصرف الراجحي، البنك الأهلي السعودي، بنك الرياض، مصرف الإنماء، بنك البلاد، البنك السعودي الفرنسي، البنك العربي الوطني، ساب...).
- iban: رقم الآيبان بدون مسافات وبحروف كبيرة (يبدأ بـ SA ويتكون من 24 خانة).
- حوّل الأرقام العربية إلى إنجليزية. لا تخمّن: أي حقل غير واضح اتركه "".
- doc_seen: نوع الوثيقة في الصورة فعلاً: "bank" إذا كانت بطاقة بنكية أو شهادة آيبان أو كشف حساب، "id" إذا كانت هوية وطنية أو إقامة أو جواز، "other" لأي شيء آخر.
- notes: اذكر باختصار أي شيء غير واضح في هذه الحقول، أو "".
- clear: true فقط إذا كانت الصورة واضحة واسم صاحب الحساب والآيبان كاملاً (24 خانة) مقروءين بثقة تامة؛ false إذا كانت الصورة مقصوصة أو مهزوزة أو مظلمة أو أي خانة من الآيبان أو الاسم غير مؤكدة.`,
  },
};

// Owner's cost rules (2026-12-22):
//  - the same photo is never read twice: its earlier reading is returned free;
//  - a phone may read at most 40 photos a day (owner 2026-12-31, was 150), and the whole system 1,500 (the owner is not limited);
//  - two stages: the fast, low-cost reader (Haiku) first; when it is not sure, or a check fails (the ID number's
//    check digit, the IBAN's check digits, missing fields, another kind of document), the strong reader (Opus)
//    reads the photo again and its answer is the one used. The owner can force the strong reader in the settings
//    (app_settings.config.reader = "strong").
const FAST = "claude-haiku-5-5", STRONG = "claude-opus-5-5";
const PER_PHONE = 40, PER_SYSTEM = 1500;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const digitsOf = (s: unknown) => String(s ?? "").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/\D/g, "");
// Saudi ID / Iqama: 10 digits starting 1 or 2, with a Luhn check digit.
function idValid(s: unknown) {
  const v = digitsOf(s);
  if (!/^[12]\d{9}$/.test(v)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) { let d = Number(v[i]); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; }
  return sum % 10 === 0;
}
function ibanValid(s: unknown) {
  const v = String(s ?? "").replace(/\s/g, "").toUpperCase();
  if (!/^SA\d{22}$/.test(v)) return false;
  let r = 0;
  for (const ch of (v.slice(4) + v.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55))) r = (r * 10 + Number(ch)) % 97;
  return r === 1;
}
// Is the fast reading good enough to use without the strong reader?
function sure(kind: string, d: Record<string, any>) {
  if (!d || d.clear !== true || d.doc_seen !== kind) return false;
  if (kind === "id") return idValid(d.id_number) && !!(d.name_ar || d.name_en) && !!d.nationality && DATE.test(d.birth_date ?? "") && DATE.test(d.id_expiry ?? "");
  return ibanValid(d.iban) && !!String(d.bank_holder ?? "").trim();
}

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { kind, image } = body;
    const who = await authorized(req, body);
    if (who === "locked") return json({ ok: false, error: "too_many_tries" });
    if (who === false) return json({ ok: false, error: "unauthorized" });
    const spec = SPECS[kind];
    if (!spec || typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,")) return json({ ok: false, error: "bad_request" });
    const sha = await sha256(image);

    // The same photo read before: its reading is returned (no cost, not counted).
    const { data: had } = await db.from("scans").select("data").eq("image_sha", sha).eq("kind", kind).order("at", { ascending: false }).limit(1).maybeSingle();
    // An ID read before the employer was asked for (owner 2026-12-24: blocked sponsors) is read again.
    if (had?.data && !(kind === "id" && !("employer" in (had.data as Record<string, unknown>)))) return json({ ok: true, data: had.data, cached: true });

    if (who) {
      const since = new Date(Date.now() - 864e5).toISOString();
      const { count } = await db.from("scans").select("id", { count: "exact", head: true }).eq("device_id", who).gte("at", since);
      if ((count ?? 0) >= PER_PHONE) return json({ ok: false, error: "daily_limit", max: PER_PHONE });
      const { count: all } = await db.from("scans").select("id", { count: "exact", head: true }).gte("at", since);
      if ((all ?? 0) >= PER_SYSTEM) return json({ ok: false, error: "system_limit" });
    }

    // doc_seen: what the photo really is, so a bank card put in the ID box (or the reverse) is refused (owner's rule 2026-12-22).
    const props: Record<string, unknown> = { ...Object.fromEntries([...spec.fields, "notes"].map((f) => [f, { type: "string" }])), doc_seen: { type: "string", enum: ["id", "bank", "other"] }, clear: { type: "boolean" } };
    // Owner 2026-12-28: an ID with no English name (or "NA") gets the Arabic name written in English letters, marked "translated".
    if (kind === "id") props.name_en_source = { type: "string", enum: ["printed", "translated"] };
    const read = async (model: string) => {
      const params = {
        model,
        max_tokens: 1500,
        output_config: {
          effort: "low" as const,
          format: { type: "json_schema" as const, schema: { type: "object", properties: props, required: Object.keys(props), additionalProperties: false } },
        },
        messages: [{
          role: "user" as const,
          content: [
            { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: image.split(",")[1] } },
            { type: "text" as const, text: spec.prompt },
          ],
        }],
      };
      let response;
      try {
        // Server-side fallback: if the model declines, the API retries on a fallback model.
        response = await client.beta.messages.create({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
      } catch (e) {
        if (!(e instanceof Anthropic.BadRequestError)) throw e;
        console.warn("Fallback request rejected, retrying plain:", e.message);
        response = await client.messages.create(params);
      }
      if (response.stop_reason === "refusal") return null;
      const text = response.content.filter((b: { type: string }) => b.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
      return JSON.parse(text) as Record<string, any>;
    };

    const { data: st } = await db.from("app_settings").select("config").eq("id", 1).maybeSingle();
    const strongOnly = (st?.config as Record<string, unknown> | undefined)?.reader === "strong";
    let data: Record<string, any> | null = null, by = STRONG;
    if (!strongOnly) {
      try { data = await read(FAST); by = FAST; } catch (e) { if (e instanceof Anthropic.AuthenticationError) throw e; console.warn("fast reader failed:", e); data = null; }
    }
    if (!data || !sure(kind, data)) { data = await read(STRONG); by = STRONG; }
    if (!data) return json({ ok: false, error: "refusal" });
    data._by = by;
    await db.from("scans").insert({ device_id: who || null, kind, image_sha: sha, data });
    return json({ ok: true, data });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.AuthenticationError) return json({ ok: false, error: "server_key" });
    if (e instanceof Anthropic.RateLimitError) return json({ ok: false, error: "busy" });
    return json({ ok: false, error: "server_error" });
  }
});
