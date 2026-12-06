// Reads an ID / Iqama or bank card photo with Claude and returns the fields as JSON.
// Secrets (set once in Supabase): ANTHROPIC_API_KEY, APP_PASSCODE.
import Anthropic from "npm:@anthropic-ai/sdk@1.10.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });

const SPECS: Record<string, { fields: string[]; prompt: string }> = {
  id: {
    fields: ["name_ar", "name_en", "id_number", "doc_type", "nationality", "occupation", "birth_date", "employer", "religion", "issue_place"],
    prompt: `هذه صورة هوية وطنية سعودية أو إقامة (هوية مقيم) أو وثيقة هوية مشابهة.
استخرج البيانات كما هي مكتوبة في الوثيقة بدقة. القواعد:
- name_ar: الاسم بالعربي كاملاً. name_en: الاسم بالإنجليزي كاملاً كما هو مطبوع.
- id_number: رقم الهوية/الإقامة (10 أرقام عادةً) بالأرقام الإنجليزية فقط.
- doc_type: واحد من "هوية وطنية" أو "إقامة" أو "أخرى".
- nationality و occupation و employer و religion و issue_place: بالعربي كما في الوثيقة إن وجد.
- تاريخ الميلاد: بصيغة YYYY-MM-DD. إذا وُجد ميلادي وهجري فاستخدم الميلادي. إذا كان التاريخ هجرياً فقط فاكتبه هجرياً بنفس الصيغة (مثال 1445-03-12) وسيتم تحويله تلقائياً.
- حوّل الأرقام العربية (٠١٢٣) إلى إنجليزية (0123).
- إذا لم يظهر حقل أو لم يكن مقروءاً اترك قيمته "" ولا تخمّن.
- كل المهن مقبولة (بما فيها "ابن" أو "تابع")، وعبارة "غير مصرح له بالعمل" مقبولة: اكتب المهنة كما هي ولا تعتبرها مشكلة.
- notes: اذكر باختصار فقط ما لم تستطع قراءته بوضوح، أو "" إذا كل شيء واضح. لا تذكر ملاحظات عن المهنة أو تصريح العمل أو تاريخ الإصدار أو الانتهاء.`,
  },
  bank: {
    fields: ["bank_holder", "bank_name", "account_number", "iban"],
    prompt: `هذه صورة بطاقة بنكية أو شهادة آيبان أو كشف/خطاب حساب بنكي (غالباً بنك سعودي).
استخرج:
- bank_holder: اسم صاحب الحساب كما هو مكتوب.
- bank_name: اسم البنك بالعربي (مثل: مصرف الراجحي، البنك الأهلي السعودي، بنك الرياض، مصرف الإنماء، بنك البلاد، البنك السعودي الفرنسي، البنك العربي الوطني، ساب...).
- account_number: رقم الحساب بالأرقام فقط بدون مسافات.
- iban: رقم الآيبان بدون مسافات وبحروف كبيرة (يبدأ بـ SA ويتكون من 24 خانة).
- إذا لم يظهر رقم الحساب لكن ظهر الآيبان فاترك account_number "" ولا تحسبه.
- حوّل الأرقام العربية إلى إنجليزية. لا تخمّن: أي حقل غير واضح اتركه "".
- notes: اذكر باختصار أي شيء غير واضح، أو "".`,
  },
};

const client = new Anthropic(); // reads ANTHROPIC_API_KEY

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { passcode, kind, image } = await req.json();
    if (!passcode || passcode !== Deno.env.get("APP_PASSCODE")) return json({ ok: false, error: "unauthorized" });
    const spec = SPECS[kind];
    if (!spec || typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,")) return json({ ok: false, error: "bad_request" });

    const props = Object.fromEntries([...spec.fields, "notes"].map((f) => [f, { type: "string" }]));
    const params = {
      model: "claude-opus-5-5",
      max_tokens: 4000,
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
    return json({ ok: true, data: JSON.parse(text) });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.AuthenticationError) return json({ ok: false, error: "server_key" });
    if (e instanceof Anthropic.RateLimitError) return json({ ok: false, error: "busy" });
    return json({ ok: false, error: "server_error" });
  }
});
