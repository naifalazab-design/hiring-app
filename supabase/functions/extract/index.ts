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
    fields: ["name_ar", "name_en", "id_number", "nationality", "birth_date", "id_expiry"],
    prompt: `يُفترض أن تكون هذه صورة هوية وطنية سعودية أو إقامة (هوية مقيم) أو وثيقة هوية مشابهة.
استخرج هذه الحقول فقط كما هي مكتوبة في الوثيقة بدقة:
- name_ar: الاسم بالعربي كاملاً. name_en: الاسم بالإنجليزي كاملاً كما هو مطبوع.
- id_number: رقم الهوية/الإقامة (10 أرقام عادةً) بالأرقام الإنجليزية فقط.
- nationality: الجنسية بالعربي كما في الوثيقة (للهوية الوطنية: سعودي).
- birth_date: تاريخ الميلاد بالميلادي بصيغة YYYY-MM-DD. إذا كان مكتوباً بالهجري فقط فحوّله إلى الميلادي بدقة.
- id_expiry: تاريخ انتهاء الهوية/الإقامة بالميلادي بصيغة YYYY-MM-DD. إذا كان مكتوباً بالهجري فقط فحوّله إلى الميلادي بدقة.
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

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { kind, image } = body;
    const who = await authorized(req, body);
    if (who === "locked") return json({ ok: false, error: "too_many_tries" });
    if (who === false) return json({ ok: false, error: "unauthorized" });
    // A phone may read at most 150 photos a day (stops abuse of the paid reader).
    if (who) {
      const { count } = await db.from("scans").select("id", { count: "exact", head: true }).eq("device_id", who).gte("at", new Date(Date.now() - 864e5).toISOString());
      if ((count ?? 0) >= 150) return json({ ok: false, error: "busy" });
    }
    const spec = SPECS[kind];
    if (!spec || typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,")) return json({ ok: false, error: "bad_request" });

    // doc_seen: what the photo really is, so a bank card put in the ID box (or the reverse) is refused (owner's rule 2026-12-22).
    const props: Record<string, unknown> = { ...Object.fromEntries([...spec.fields, "notes"].map((f) => [f, { type: "string" }])), doc_seen: { type: "string", enum: ["id", "bank", "other"] }, clear: { type: "boolean" } };
    const params = {
      model: "claude-opus-5-5",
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
    if (response.stop_reason === "refusal") return json({ ok: false, error: "refusal" });
    const text = response.content.filter((b: { type: string }) => b.type === "text").map((b: { text?: string }) => b.text ?? "").join("");
    const data = JSON.parse(text);
    await db.from("scans").insert({ device_id: who || null, kind, image_sha: await sha256(image), data });
    return json({ ok: true, data });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.AuthenticationError) return json({ ok: false, error: "server_key" });
    if (e instanceof Anthropic.RateLimitError) return json({ ok: false, error: "busy" });
    return json({ ok: false, error: "server_error" });
  }
});
