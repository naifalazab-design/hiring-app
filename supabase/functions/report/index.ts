// Daily hiring report (owner's rule, 2026-12-21): every day at 4 PM (Saudi time; was 6 PM until 2026-12-23) the sender script in the
// project's Gmail account asks this function for the e-mails to send, one per region:
//  - One e-mail per region (owner 2026-12-23) To that region's manager(s) only, no copies; then one All Regions e-mail To the team and the owner;
//    manager(s) get their own region only. Recipients live in report_recipients
//    (server only, never in this public code).
//  - Attached: the full, up-to-date RRs Database (same columns as the app, from A1), English; in the last 24 hours the ID Number is green (Hired),
//    red (Terminated) or yellow (edited, with the edited cells yellow). Short subject, no data in the body.
//  - Owner 2026-12-28: region e-mails in formal Arabic, CC the management team; the Kingdom e-mail in formal English. A region
//    with nothing in the system gets a short Arabic e-mail with no file (start date + please upload). One run per region a day.
// The script proves itself with a key; only the key's hash is stored (report_config). Nothing is sent to hired employees.
// demo: true = the same e-mail with made-up rows, sent to the BCC list only (to check the look).
import { createClient } from "npm:@supabase/supabase-js@2.119.1";
import ExcelJS from "npm:exceljs@4.4.0";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { ...cors, "Content-Type": "application/json" } });
const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const REGIONS: [string, string, string][] = [["central", "الوسطى", "Central"], ["west", "الغربية", "West"], ["east", "الشرقية", "East"], ["south", "الجنوبية", "South"]];
const CITY: Record<string, string> = {
  riyadh: "Riyadh", kharj: "Al-Kharj", buraidah: "Buraidah", hail: "Hail", dawadmi: "Dawadmi", jeddah: "Jeddah", makkah: "Makkah", madinah: "Madinah",
  tabuk: "Tabuk", taif: "Taif", yanbu: "Yanbu", rabigh: "Rabigh", umluj: "Umluj", hanakiya: "Hanakiya", alula: "AlUla", haram_makkah: "Haram - Makkah",
  haram_madinah: "Haram - Madinah", dammam: "Dammam", jubail: "Jubail", hofuf: "Hofuf", hafer: "Hafer Al-Batin", khafji: "Khafji", arar: "Arar",
  sakaka: "Sakaka", qurayyat: "Qurayyat", rafha: "Rafha", tabarjal: "Tabarjal", turaif: "Turaif", asir: "Asir", jizan: "Jizan", baha: "Baha",
  najran: "Najran", unaizah: "Unaizah", majmaah: "Majmaah", quwayiyah: "Quwayiyah", afif: "Afif", aflaj: "Aflaj", nabhaniyah: "Nabhaniyah",
  jeddah_south: "Jeddah South", haram_makkah_east: "Haram - Makkah East", khamis: "Khamis Mushait", muhail: "Muhail", namas: "Namas", bisha: "Bisha",
  darb: "Darb", baljurashi: "Baljurashi", mikhwah: "Mikhwah", qunfudah: "Qunfudah", sharurah: "Sharurah", wadi_dawasir: "Wadi Dawasir",
};
const NAVY = "FF0B2545", GOLD = "FFC9A227", GREEN = "FF92D050", RED = "FFFF0000", YELLOW = "FFFFFF00";
// Owner's rule (2026-12-21): only the ID Number cell is coloured - green = hired, red = terminated, yellow = edited -
// and each edited cell is yellow too, for changes in the last 24 hours. Field -> columns it shows in (A = 1).
const FIELD_COLS: Record<string, number[]> = { id_number: [1, 21], emp_code: [2], route_no: [3], name_en: [4, 22], name_ar: [5], start_date: [7], stop_date: [8],
  nationality: [9], phone: [10], region: [11], district: [12], started_with: [13], supervisor: [13], staff_id: [13, 14], baladiya_card: [15], baladiya_status: [16],
  job_title: [17], bank_holder: [18], iban: [19], bank_name: [20], holder_id_number: [21], holder_name: [22], bank_holder_differs: [21, 22, 23] };
const LINE = { style: "thin", color: { argb: "FFD5DCE6" } };

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const saDate = (iso: string | number) => new Date(new Date(iso).getTime() + 3 * 3600e3).toISOString().slice(0, 10);
// The account that made a change, without its id tag ("Name [1a2b3c4d]" -> "Name"); the owner shows as "Admin".
const editorName = (a: unknown) => { const s = String(a ?? "").replace(/\s*\[[0-9a-f]+\]$/i, "").trim(); return !s || s === "owner" ? "Admin" : s; };
const D0 = (iso: string | null) => iso ? new Date(String(iso).slice(0, 10) + "T00:00:00Z") : null;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

type Emp = Record<string, any>;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const nice = (d: string) => `${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const MON_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const niceAr = (d: string) => `${Number(d.slice(8, 10))} ${MON_AR[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
// Owner's rule (2026-12-21): the attachment is the RRs Database exactly as in the app's download (same columns, same
// order, the company's terms: Status OnDuty / Terminate, DOJ, DOT), in English, with the day's movements coloured
// inside the sheet: green = Hired in the last 24 hours, red = Terminated in the last 24 hours.
const RRS_HEAD = ["ID Number", "Code", "JR Name", "Name (English)", "Name (Arabic)", "Status", "DOJ", "DOT", "Nationality", "Mobile", "Region", "City",
  "SPV Name", "SPV Mobile", "Hi Has Baladyah cards", "Baladyah Card Status", "JobTitle", "Iban Name", "Iban Number", "Bank Name", "Account holder ID number",
  "Iban Owner Name", "Account in Employee's Name", "Edited By"];
// Owner's notes on the file (2026-12-21): nationality and bank name in English.
const NATION: [RegExp, string][] = [
  [/سعود/, "Saudi Arabia"], [/مصر/, "Egypt"], [/سوري/, "Syria"], [/لبنان/, "Lebanon"], [/فلسطين/, "Palestine"], [/أردن|اردن/, "Jordan"], [/يمن/, "Yemen"],
  [/سودان/, "Sudan"], [/عراق/, "Iraq"], [/مغرب/, "Morocco"], [/تونس/, "Tunisia"], [/جزائر/, "Algeria"], [/ليبي/, "Libya"], [/كويت/, "Kuwait"], [/بحرين/, "Bahrain"],
  [/قطر/, "Qatar"], [/إمارات|امارات/, "United Arab Emirates"], [/عمان|عُمان/, "Oman"], [/موريتاني/, "Mauritania"], [/صومال/, "Somalia"], [/جيبوتي/, "Djibouti"],
  [/جزر القمر/, "Comoros"], [/باكستان/, "Pakistan"], [/هند/, "India"], [/بنغلاد|بنجلاد/, "Bangladesh"], [/فلبين/, "Philippines"], [/إندونيسي|اندونيسي/, "Indonesia"],
  [/نيبال/, "Nepal"], [/سريلانك/, "Sri Lanka"], [/أفغان|افغان/, "Afghanistan"], [/إثيوبي|اثيوبي/, "Ethiopia"], [/إريتري|اريتري/, "Eritrea"], [/نيجيري/, "Nigeria"],
  [/تشاد/, "Chad"], [/ترك/, "Turkey"], [/ميانمار|بورم/, "Myanmar"], [/كيني/, "Kenya"], [/أوغند|اوغند/, "Uganda"],
];
const BANKS: [RegExp, string][] = [
  [/راجحي|rajhi/i, "Al Rajhi Bank"], [/أهلي|اهلي|الوطني السعودي|snb|ncb/i, "Saudi National Bank (SNB)"], [/رياض|riyad/i, "Riyad Bank"],
  [/إنماء|انماء|inma/i, "Alinma Bank"], [/بلاد|bilad/i, "Bank Albilad"], [/جزيرة|jazira/i, "Bank AlJazira"], [/العربي الوطني|arab national|anb/i, "Arab National Bank"],
  [/فرنسي|fransi/i, "Banque Saudi Fransi"], [/الأول|الاول|ساب|sab\b|awwal/i, "Saudi Awwal Bank (SAB)"], [/الاستثمار|investment|saib/i, "Saudi Investment Bank"],
  [/الخليج الدولي|gulf international|gib/i, "Gulf International Bank"], [/stc/i, "STC Bank"], [/d360|دال/i, "D360 Bank"], [/الإمارات دبي|emirates nbd/i, "Emirates NBD"],
];
const toEn = (v: unknown, map: [RegExp, string][]) => { const s = String(v ?? "").trim(); if (!s || !/[\u0600-\u06FF]/.test(s)) return s; return map.find(([re]) => re.test(s))?.[1] ?? s; };
async function buildFile(recs: Emp[], spv: Record<string, { name: string; phone: string | null }>, isNew: (r: Emp) => boolean, isStop: (r: Emp) => boolean, edits: Record<string, string[]>, by: Record<string, string[]> = {}, rsv: Emp[] = []) {
  const wb = new ExcelJS.Workbook(); wb.creator = "Ramadan Seasonal HC"; wb.created = new Date();
  // Owner's notes: no title line and no empty first column; the sheet starts at A1 with the column headers.
  const ws = wb.addWorksheet("RRs Databse", { views: [{ state: "frozen", ySplit: 1, showGridLines: false }] });
  const H = RRS_HEAD;
  ws.columns = [14, 10, 13, 28, 28, 11, 13, 13, 16, 13, 10, 13, 26, 13, 14, 14, 14, 30, 28, 24, 18, 30, 18, 26].map((w) => ({ width: w }));
  const nNew = recs.filter(isNew).length, nStop = recs.filter(isStop).length, onDuty = recs.filter((r) => !r.stop_date).length;
  const head = ws.getRow(1); head.values = H; head.height = 32;
  head.eachCell((c: any, col: number) => {
    const bank = col >= 18 && col <= 23, edBy = col === 24;
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: edBy ? "FFFFFF00" : bank ? (col === 21 ? "FFFFFF00" : "FFE6C619") : NAVY } };
    c.font = { name: "Calibri", size: 11, bold: true, color: { argb: bank || edBy ? "FF000000" : "FFFFFFFF" } };
    c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    c.border = { bottom: { style: "medium", color: { argb: GOLD } } };
  });
  const other = (r: Emp) => r.bank_holder_differs === true;
  // Hired, Terminated and edited (last 24 hours) first, then everyone else by DOJ.
  const rank = (r: Emp) => isStop(r) ? 1 : isNew(r) ? 0 : edits[r.id]?.length ? 2 : 3;
  const rows = [...recs].sort((a, b) => rank(a) - rank(b) || (a.start_date || "").localeCompare(b.start_date || "") || (a.route_no || "").localeCompare(b.route_no || ""));
  for (const r of rows) {
    // Owner's note: SPV Name / SPV Mobile = the person the employee started with ("started with"), from the staff list.
    const s = spv[r.staff_id] ?? { name: r.started_with || r.supervisor || "", phone: "" };
    const row = ws.addRow([String(r.id_number || ""), r.emp_code == null ? "" : "MASR" + String(r.emp_code).padStart(4, "0"), r.route_no || "", r.name_en || "", r.name_ar || "", r.stop_date ? "Terminate" : "OnDuty",
      D0(r.start_date), D0(r.stop_date), toEn(r.nationality, NATION), String(r.phone || ""), REGIONS.find((x) => x[0] === r.region)?.[2] ?? "", CITY[r.district] ?? "",
      r.started_with || s.name, String(s.phone || ""), r.baladiya_card || "", r.baladiya_status || "", r.job_title || "", r.bank_holder || "", r.iban || "", toEn(r.bank_name, BANKS),
      String(other(r) ? r.holder_id_number || "" : r.id_number || ""), other(r) ? r.holder_name || r.bank_holder || "" : r.name_en || r.name_ar || "",
      r.bank_holder ? (other(r) ? "No" : "Yes") : "", ""]);
    const ed = edits[r.id] ?? [], term = ed.includes("stopped_at");   // a termination also changes stop_date: that is the red, not an edit
    const yellow = isNew(r) ? new Set<number>() : new Set(ed.filter((f) => !(term && f === "stop_date")).flatMap((f) => FIELD_COLS[f] ?? []));
    const idFill = isStop(r) ? RED : isNew(r) ? GREEN : yellow.size ? YELLOW : null;   // hired and terminated the same day: red
    // Owner's rule (2026-12-22): the last column names the account(s) that made the yellow edits.
    if (yellow.size) row.getCell(24).value = (by[r.id] ?? []).join(", ");
    row.height = 20;
    for (let c = 1; c <= H.length; c++) {
      const cell = row.getCell(c);
      cell.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
      cell.alignment = { vertical: "middle", horizontal: c === 23 ? "center" : undefined };
      // A plain font on every cell (no strikethrough, bold or italic), set cell by cell rather than per column.
      cell.font = { name: "Calibri", size: 11, bold: false, italic: false, strike: false, color: { argb: "FF000000" } };
      const f = c === 1 ? idFill : yellow.has(c) ? YELLOW : null;
      if (f) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: f } };
      if (c === 7 || c === 8) cell.numFmt = "dd/mm/yyyy";
      if ([1, 10, 14, 19, 21].includes(c)) cell.numFmt = "@";   // IDs, mobiles and IBANs stay text (keeps the leading 0)
    }
    if (row.getCell(23).value === "No") row.getCell(23).font = { name: "Calibri", size: 11, bold: true, strike: false, color: { argb: "FFB91C1C" } };
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: H.length } };
  // Owner 2026-12-28: reserves count like hires - a second sheet with the open reserves (same as the app's download),
  // the ID Number green for a reserve entered in the last 24 hours.
  if (rsv.length) {
    const wr = wb.addWorksheet("Reserves", { views: [{ state: "frozen", ySplit: 1, showGridLines: false }], properties: { tabColor: { argb: "FFE6C619" } } });
    const HR = H.slice(0, 23).concat(["Entered On", "Cancelled On", "Cancel Reason"]);
    wr.columns = [...ws.columns.slice(0, 24).map((c: any) => ({ width: c.width })), { width: 14 }, { width: 30 }];
    const hr = wr.getRow(1); hr.values = HR; hr.height = 32;
    hr.eachCell((c: any, col: number) => {
      const bank = col >= 18 && col <= 23;
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bank ? (col === 21 ? "FFFFFF00" : "FFE6C619") : NAVY } };
      c.font = { name: "Calibri", size: 11, bold: true, color: { argb: bank ? "FF000000" : "FFFFFFFF" } };
      c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      c.border = { bottom: { style: "medium", color: { argb: GOLD } } };
    });
    for (const r of [...rsv].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""))) {
      const s = spv[r.staff_id] ?? { name: r.started_with || r.supervisor || "", phone: "" };
      const row = wr.addRow([String(r.id_number || ""), "", "", r.name_en || "", r.name_ar || "", r.cancelled_at ? "Cancelled" : "Reserve", null, null, toEn(r.nationality, NATION), String(r.phone || ""),
        REGIONS.find((x) => x[0] === r.region)?.[2] ?? "", CITY[r.district] ?? "", r.started_with || s.name, String(s.phone || ""), r.baladiya_card || "", r.baladiya_status || "",
        r.job_title || "", r.bank_holder || "", r.iban || "", toEn(r.bank_name, BANKS),
        String(other(r) ? r.holder_id_number || "" : r.id_number || ""), other(r) ? r.holder_name || r.bank_holder || "" : r.name_en || r.name_ar || "",
        r.bank_holder ? (other(r) ? "No" : "Yes") : "", D0(saDate(r.created_at)), r.cancelled_at ? D0(saDate(r.cancelled_at)) : null, r.cancel_reason || ""]);
      row.height = 20;
      for (let c = 1; c <= HR.length; c++) {
        const cell = row.getCell(c);
        cell.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
        cell.alignment = { vertical: "middle", horizontal: c === 23 || c === 6 ? "center" : undefined };
        cell.font = { name: "Calibri", size: 11, bold: false, italic: false, strike: false, color: { argb: "FF000000" } };
        if (c === 1 && isNew(r)) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: GREEN } };
        if (c === 24 || c === 25) cell.numFmt = "dd/mm/yyyy";
        if (c === 6 && r.cancelled_at) cell.font = { name: "Calibri", size: 11, bold: true, strike: false, color: { argb: "FFB91C1C" } };
        if (c === 1 && r.cancelled_at && Date.parse(r.cancelled_at) >= Date.now() - 24 * 3600e3) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: RED } };
        if ([1, 10, 14, 19, 21].includes(c)) cell.numFmt = "@";
      }
      if (row.getCell(23).value === "No") row.getCell(23).font = { name: "Calibri", size: 11, bold: true, strike: false, color: { argb: "FFB91C1C" } };
    }
    wr.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: HR.length } };
  }
  return { b64: encodeBase64(new Uint8Array(await wb.xlsx.writeBuffer())), nNew, nStop, onDuty };
}

// The e-mails (owner 2026-12-28): a region's e-mail is in formal Arabic only; the Kingdom (management) e-mail in formal
// English only. Formal opening (no religious greeting), short subject, no data in the body (all of it is in the file).
const SCOPE_AR: Record<string, string> = { "All Regions": "جميع المناطق", "Central Region": "المنطقة الوسطى", "West Region": "المنطقة الغربية", "East Region": "المنطقة الشرقية", "South Region": "المنطقة الجنوبية" };
// The time the data is taken at, Riyadh time (4:00 PM on the daily run; the real time when sent by hand).
function asOf() {
  const d = new Date(Date.now() + 3 * 3600e3), h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, "0"), h12 = h % 12 || 12;
  return { en: `${h12}:${m} ${h < 12 ? "AM" : "PM"}`, ar: `${h12}:${m} ${h < 12 ? "صباحاً" : h < 15 ? "ظهراً" : h < 18 ? "عصراً" : "مساءً"}` };
}
const BOX = `font-family:Calibri,Arial,sans-serif;font-size:14px;color:#0b2545;line-height:1.6`;
function arMail(subject: string, lines: string[]) {
  const html = `<div dir="rtl" style="${BOX};text-align:right">
<p>السادة الكرام،</p>
${lines.map((l) => `<p>${esc(l)}</p>`).join("\n")}
<p>مع خالص التحية،<br>Ramadan Seasonal HC</p></div>`;
  const text = `السادة الكرام،\n\n${lines.join("\n\n")}\n\nمع خالص التحية،\nRamadan Seasonal HC`;
  return { subject, html, text };
}
function mail(scopeEn: string, day: string) {
  const t = asOf();
  if (scopeEn === "All Regions") {
    const line = `Please find attached the updated RRs Database for all regions as of ${t.en}, ${nice(day)}.`;
    return { subject: `Daily Hiring Report - All Regions - ${nice(day)}`,
      html: `<div style="${BOX}">\n<p>Dear All,</p>\n<p>${esc(line)}</p>\n<p>Best regards,<br>Ramadan Seasonal HC</p></div>`,
      text: `Dear All,\n\n${line}\n\nBest regards,\nRamadan Seasonal HC` };
  }
  const scopeAr = SCOPE_AR[scopeEn] ?? scopeEn;
  return arMail(`تقرير التعيين اليومي - ${scopeAr} - ${niceAr(day)}`,
    [`مرفق لكم قاعدة بيانات RRs المحدّثة لـ${scopeAr} حتى الساعة ${t.ar} بتاريخ ${niceAr(day)}، وتشمل الاحتياطي والتعيين والفصل.`]);
}
// Owner 2026-12-28: a region with nothing in the system (no reserve, hire or termination) still gets a daily e-mail,
// with no attachment: nothing entered yet, the region's start date (first batch in the plan), and a request to upload.
function emptyMail(scopeEn: string, day: string, start: string | null) {
  const scopeAr = SCOPE_AR[scopeEn] ?? scopeEn, t = asOf();
  return arMail(`تقرير التعيين اليومي - ${scopeAr} - ${niceAr(day)}`, [
    `نفيدكم بأنه حتى الساعة ${t.ar} بتاريخ ${niceAr(day)}، لا يوجد في النظام أي موظف احتياطي أو تعيين أو فصل لـ${scopeAr}.`,
    ...(start ? [`علماً بأن تاريخ بدء ${scopeAr} هو ${niceAr(start)}.`] : []),
    "نأمل منكم رفع بيانات موظفيكم على النظام في أقرب وقت.",
  ]);
}

function demoRows(region: string): Emp[] {
  const today = saDate(Date.now()), now = new Date().toISOString(), old = new Date(Date.now() - 5 * 864e5).toISOString();
  const base = { region, district: region === "central" ? "riyadh" : region === "west" ? "jeddah" : region === "east" ? "dammam" : "asir", nationality: "DEMO", phone: "0500000000",
    job_title: "Retail Rep", baladiya_card: "No", bank_name: "DEMO BANK", iban: "SA0000000000000000000000", bank_holder_differs: false, device_id: null, staff_id: null, started_with: "DEMO", supervisor: "DEMO" };
  return [
    { ...base, route_no: "27RAM-DEMO1", name_en: "DEMO HIRED", name_ar: "تجربة", bank_holder: "DEMO HIRED", id_number: "0000000001", start_date: today, created_at: now, stop_date: null },
    { ...base, route_no: "27RAM-DEMO2", name_en: "DEMO TERMINATED", name_ar: "تجربة", bank_holder: "DEMO TERMINATED", id_number: "0000000002", start_date: saDate(old), created_at: old, stop_date: today, stopped_at: now },
  ];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const body = await req.json();
    const { data: cfg, error: e0 } = await db.from("report_config").select("key_hash").eq("id", 1).single();
    if (e0) throw e0;
    if (typeof body.key !== "string" || !cfg.key_hash || (await sha256(body.key)) !== cfg.key_hash) return json({ ok: false, error: "unauthorized" });
    const demo = body.demo === true;
    // scope "all": one e-mail with every region (for Kingdom-wide management); the sender script picks its recipients.
    const kingdom = body.scope === "all";
    const since = Date.now() - 24 * 3600e3, day = saDate(Date.now());
    const { data: people, error: e1 } = await db.from("report_recipients").select("email,kind,region").eq("active", true);
    if (e1) throw e1;
    const cc = (people ?? []).filter((p) => p.kind === "cc").map((p) => p.email);
    const bcc = (people ?? []).filter((p) => p.kind === "bcc").map((p) => p.email);
    const { data: all, error: e2 } = await db.from("employees").select("id,emp_code,route_no,name_ar,name_en,id_number,nationality,phone,start_date,stop_date,stopped_at,created_at,region,district,supervisor,device_id,staff_id,started_with,job_title,baladiya_card,baladiya_status,bank_holder,bank_name,iban,bank_holder_differs,holder_name,holder_id_number");
    if (e2) throw e2;
    // SPV Name / Mobile: the person each hire started with, from the staff list (owner's note, 2026-12-21).
    // Owner 2026-12-28: open reserves (not hired, entered in the last 30 days) count like hires: an e-mail goes out when a
    // region has hires OR reserves, and the file gets a Reserves sheet. Nothing at all = no e-mail.
    let rsvAll: Emp[] = [];
    if (!demo) {
      const { data: rv, error: eR } = await db.from("reserves").select("id,name_ar,name_en,id_number,nationality,phone,region,district,started_with,supervisor,staff_id,job_title,baladiya_card,baladiya_status,bank_holder,bank_name,iban,holder_id_number,holder_name,bank_holder_differs,created_at,cancelled_at,cancel_reason")
        .is("hired_at", null).gte("created_at", new Date(Date.now() - 30 * 864e5).toISOString());
      if (eR) throw eR;
      // Owner 2026-12-28: cancelled reserves stay in the file (status Cancelled, with the reason), with no personal data.
      rsvAll = (rv ?? []).filter((r) => !r.cancelled_at || Date.parse(r.cancelled_at) >= Date.now() - 30 * 864e5);
    }
    const ids = [...new Set([...(all ?? []), ...rsvAll].map((e) => e.staff_id).filter(Boolean))] as string[];
    const spv: Record<string, { name: string; phone: string | null }> = {};
    if (ids.length) {
      const { data: ds, error: e3 } = await db.from("staff").select("id,name,phone").in("id", ids);
      if (e3) throw e3;
      for (const d of ds ?? []) spv[d.id] = { name: d.name, phone: d.phone };
    }
    const isNew = (r: Emp) => !!r.created_at && Date.parse(r.created_at) >= since;
    const isStop = (r: Emp) => !!r.stop_date && !!r.stopped_at && Date.parse(r.stopped_at) >= since;
    // Fields edited in the last 24 hours (names only), per hire: yellow in the file.
    const edits: Record<string, string[]> = {}, by: Record<string, string[]> = {};
    if (!demo) {
      const { data: log, error: e4 } = await db.from("audit_log").select("row_id,changed,actor").eq("tbl", "employees").eq("op", "UPDATE").gte("at", new Date(since).toISOString()).limit(5000);
      if (e4) throw e4;
      for (const l of log ?? []) if (l.changed?.length) {
        edits[l.row_id] = [...new Set([...(edits[l.row_id] ?? []), ...l.changed])];
        // Who edited (a termination is the red, not an edit).
        if (!l.changed.includes("stopped_at")) by[l.row_id] = [...new Set([...(by[l.row_id] ?? []), editorName(l.actor)])];
      }
    }
    const emails = [];
    // Recipients (owner 2026-12-23): one e-mail per region to its manager(s) only, then one All Regions e-mail to the team and the owner.
    const none = [] as string[];
    const groups: [string, string, Emp[], { to: string[]; cc: string[]; bcc: string[] }][] = [];
    if (demo) groups.push(...REGIONS.map(([code, , en]) => [code, `${en} Region`, demoRows(code), { to: bcc, cc: none, bcc: none }] as [string, string, Emp[], { to: string[]; cc: string[]; bcc: string[] }]));
    else if (kingdom) groups.push(["all", "All Regions", all ?? [], { to: bcc, cc: none, bcc: none }]);
    else {
      // Owner 2026-12-23 (final): each region's e-mail goes to that region's manager(s) only, with no copies; then one
      // Kingdom-wide (All Regions) e-mail To the project team and the owner together (Wafaa, Osama, Mohamad Taleb, Naif), no CC.
      const team = [...cc, ...bcc.filter((x) => !cc.includes(x))];
      for (const [code, , en] of REGIONS) {
        const to = (people ?? []).filter((p) => p.kind === "to" && p.region === code).map((p) => p.email).filter((x) => !team.includes(x));
        // Owner 2026-12-24: the owner gets every e-mail from the project account as a hidden copy (BCC), except the Kingdom e-mail where he is visible.
        // Owner 2026-12-28: the region e-mails also go in CC to the management team (the "cc" rows: Osama, Mohamad Taleb,
        // Wafaa, Anwar, Abdulaziz) so they see what each region received; to stop it later, change this line only.
        // Owner 2026-12-28: the owner is in that CC too, visible (no longer a hidden copy on region e-mails).
        const ccToday = team.filter((x) => !to.includes(x));
        groups.push([code, `${en} Region`, (all ?? []).filter((e) => e.region === code), { to, cc: ccToday, bcc: none }]);
      }
      groups.push(["all", "All Regions", all ?? [], { to: team, cc: none, bcc: none }]);
    }
    // Owner 2026-12-28: e-mails without a file are made only for a sender that says it can send them (nofile: true),
    // so an older copy of the sender script never gets one. Start date of a region = its first batch in the plan.
    const nofile = body.nofile === true && !demo && !kingdom;
    const starts: Record<string, string> = {};
    if (nofile) {
      const { data: pl, error: eP } = await db.from("hc_plan").select("region,start_date");
      if (eP) throw eP;
      for (const p of pl ?? []) if (p.start_date && (!starts[p.region] || p.start_date < starts[p.region])) starts[p.region] = p.start_date;
    }
    // One run per region per day: a run by hand earlier today means the 4 PM run sends nothing for that region.
    const sentToday = new Set<string>();
    if (!demo) {
      const { data: lg, error: eL } = await db.from("report_log").select("region,at").eq("demo", false).gte("at", new Date(Date.now() - 24 * 3600e3).toISOString());
      if (eL) throw eL;
      for (const l of lg ?? []) if (saDate(l.at) === day) sentToday.add(l.region);
    }
    for (const [code, scopeEn, recs, send] of groups) {
      if (!send.to.length || sentToday.has(code)) continue;   // nobody to send to, or already sent today
      const rsv = code === "all" ? rsvAll : rsvAll.filter((r) => r.region === code);
      if (!recs.length && !rsv.length) {
        // Nothing in the system for this region: a short e-mail with no file (only for a sender that can send one).
        if (!nofile || code === "all") continue;
        emails.push({ region: code, ...send, ...emptyMail(scopeEn, day, starts[code] ?? null), filename: null, file_b64: null, new: 0, stopped: 0, total: 0 });
        await db.from("report_log").insert({ region: code, new_count: 0, stop_count: 0, total: 0, recipients: send.to.length + send.cc.length + send.bcc.length, demo });
        continue;
      }
      const f = await buildFile(recs, spv, isNew, isStop, edits, by, rsv);
      const m = mail(scopeEn, day);
      emails.push({ region: code, ...send, ...m, filename: `RRs_Database_${scopeEn.replace(/\s+/g, "_")}_${day}.xlsx`, file_b64: f.b64, new: f.nNew, stopped: f.nStop, total: recs.length });
      await db.from("report_log").insert({ region: code, new_count: f.nNew, stop_count: f.nStop, total: recs.length, recipients: send.to.length + send.cc.length + send.bcc.length, demo });
    }
    // Only when something actually goes out (2026-12-28: it used to be stamped even with nothing to send).
    if (!demo && !kingdom && emails.length) await db.from("report_config").update({ last_sent_at: new Date().toISOString() }).eq("id", 1);
    return json({ ok: true, day, emails });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
