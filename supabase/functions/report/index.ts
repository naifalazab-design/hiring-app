// Daily hiring report (owner's rule, 2026-12-21): every day at 6 PM (Saudi time) the sender script in the
// project's Gmail account asks this function for the e-mails to send, one per region:
//  - To: that region's manager(s); CC: the project team; BCC: the owner. Recipients live in report_recipients
//    (server only, never in this public code). A region with no manager yet goes to the CC list.
//  - Attached: the region's full, up-to-date RRs Database; hires entered in the last 24 hours in green,
//    hires stopped (separated) in the last 24 hours in red.
// The script proves itself with a key; only the key's hash is stored (report_config). Nothing is sent to hired employees.
// demo: true = the same e-mail with three made-up rows, sent to the BCC list only (to check the look).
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
  tabuk: "Tabuk", taif: "Taif", yanbu: "Yanbu", rabigh: "Rabigh", umluj: "Umluj", hanakiya: "Hanakiya", alula: "AlUla", haram_makkah: "Haram — Makkah",
  haram_madinah: "Haram — Madinah", dammam: "Dammam", jubail: "Jubail", hofuf: "Hofuf", hafer: "Hafer Al-Batin", khafji: "Khafji", arar: "Arar",
  sakaka: "Sakaka", qurayyat: "Qurayyat", rafha: "Rafha", tabarjal: "Tabarjal", turaif: "Turaif", asir: "Asir", jizan: "Jizan", baha: "Baha",
  najran: "Najran", unaizah: "Unaizah", majmaah: "Majmaah", quwayiyah: "Quwayiyah", afif: "Afif", aflaj: "Aflaj", nabhaniyah: "Nabhaniyah",
  jeddah_south: "Jeddah South", haram_makkah_east: "Haram — Makkah East", khamis: "Khamis Mushait", muhail: "Muhail", namas: "Namas", bisha: "Bisha",
  darb: "Darb", baljurashi: "Baljurashi", mikhwah: "Mikhwah", qunfudah: "Qunfudah", sharurah: "Sharurah", wadi_dawasir: "Wadi Dawasir",
};
const NAVY = "FF0B2545", GOLD = "FFC9A227", GREEN = "FFC6F6D5", RED = "FFFECACA", GREY = "FFF1F5F9";
const LINE = { style: "thin", color: { argb: "FFD5DCE6" } };

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const saDate = (iso: string | number) => new Date(new Date(iso).getTime() + 3 * 3600e3).toISOString().slice(0, 10);
const D0 = (iso: string | null) => iso ? new Date(String(iso).slice(0, 10) + "T00:00:00Z") : null;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

type Emp = Record<string, any>;
// The region's RRs Database (same columns as the app's download), with the day's movements coloured.
async function buildFile(regionEn: string, day: string, recs: Emp[], spv: Record<string, { name: string; phone: string | null }>, isNew: (r: Emp) => boolean, isStop: (r: Emp) => boolean) {
  const wb = new ExcelJS.Workbook(); wb.creator = "Ramadan Seasonal HC"; wb.created = new Date();
  const ws = wb.addWorksheet("RRs Databse", { views: [{ state: "frozen", ySplit: 2, showGridLines: false }] });
  const H = ["", "ID Number\nرقم الهوية", "Code\nالكود", "JR Name\nرقم خط السير", "Name (English)\nالاسم بالإنجليزي", "Name (Arabic)\nالاسم بالعربي", "Status\nالحالة",
    "DOJ\nتاريخ المباشرة", "DOT\nتاريخ الإيقاف", "Nationality\nالجنسية", "Mobile\nالجوال", "Region\nالمنطقة", "City\nالمدينة", "SPV Name\nاسم المشرف", "SPV Mobile\nجوال المشرف",
    "Hi Has Baladyah cards\nعنده بطاقة بلدية", "Baladyah Card Status\nحالة بطاقة البلدية", "JobTitle\nالمسمى الوظيفي",
    "Iban Name\nالاسم في الآيبان", "Iban Number\nرقم الآيبان", "Bank Name\nاسم البنك", "Account holder ID number\nرقم هوية صاحب الحساب", "Iban Owner Name\nاسم صاحب الآيبان",
    "Account in Employee's Name\nالحساب باسم الموظف", "Last 24 hours\nآخر 24 ساعة"];
  ws.columns = [3, 14, 10, 13, 28, 28, 11, 12, 12, 14, 13, 10, 13, 24, 13, 14, 14, 14, 30, 28, 20, 18, 30, 18, 20].map((w) => ({ width: w }));
  const nNew = recs.filter(isNew).length, nStop = recs.filter(isStop).length, onDuty = recs.filter((r) => !r.stop_date).length;
  ws.mergeCells(1, 2, 1, H.length);
  ws.getCell(1, 2).value = `${regionEn} — ${day}      🟩 New hires (24h): ${nNew}      🟥 Separated (24h): ${nStop}      On duty: ${onDuty}`;
  ws.getCell(1, 2).font = { bold: true, size: 13, color: { argb: NAVY } }; ws.getRow(1).height = 24;
  const head = ws.getRow(2); head.values = H; head.height = 44;
  head.eachCell((c: any, col: number) => {
    const bank = col >= 19 && col <= 24;
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bank ? (col === 22 ? "FFFFFF00" : "FFE6C619") : NAVY } };
    c.font = { name: "Calibri", size: 11, bold: true, color: { argb: bank ? "FF000000" : "FFFFFFFF" } };
    c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    c.border = { bottom: { style: "medium", color: { argb: GOLD } } };
  });
  const other = (r: Emp) => r.bank_holder_differs === true;
  // New and separated first (newest first), then everyone else by start date.
  const rank = (r: Emp) => isNew(r) ? 0 : isStop(r) ? 1 : 2;
  const rows = [...recs].sort((a, b) => rank(a) - rank(b) || (a.start_date || "").localeCompare(b.start_date || "") || (a.route_no || "").localeCompare(b.route_no || ""));
  for (const r of rows) {
    const s = spv[r.device_id] ?? { name: r.supervisor || "", phone: "" };
    const mark = isNew(r) ? "🟩 New · تعيين جديد" : isStop(r) ? "🟥 Separated · انفصل" : "";
    const row = ws.addRow(["", r.id_number || "", r.emp_code ?? "", r.route_no || "", r.name_en || "", r.name_ar || "", r.stop_date ? "Terminate" : "OnDuty",
      D0(r.start_date), D0(r.stop_date), r.nationality || "", r.phone || "", REGIONS.find((x) => x[0] === r.region)?.[2] ?? "", CITY[r.district] ?? "",
      s.name, s.phone || "", r.baladiya_card || "", r.baladiya_status || "", r.job_title || "", r.bank_holder || "", r.iban || "", r.bank_name || "",
      other(r) ? r.holder_id_number || "" : r.id_number || "", other(r) ? r.holder_name || r.bank_holder || "" : r.name_en || r.name_ar || "",
      r.bank_holder ? (other(r) ? "No / لا" : "Yes / نعم") : "", mark]);
    const fill = isNew(r) ? GREEN : isStop(r) ? RED : r.stop_date ? GREY : null;
    row.height = 20;
    for (let c = 1; c <= H.length; c++) {
      const cell = row.getCell(c);
      cell.border = { top: LINE, bottom: LINE, left: LINE, right: LINE };
      cell.alignment = { vertical: "middle" };
      if (fill) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    }
    if (mark) row.getCell(25).font = { bold: true, color: { argb: isNew(r) ? "FF15803D" : "FFB91C1C" } };
    if (String(row.getCell(24).value).startsWith("No")) row.getCell(24).font = { bold: true, color: { argb: "FFB91C1C" } };
  }
  for (const c of [2, 20, 22]) ws.getColumn(c).numFmt = "@";
  ws.getColumn(8).numFmt = ws.getColumn(9).numFmt = "dd/mm/yyyy";
  ws.getColumn(24).alignment = { horizontal: "center" };
  ws.autoFilter = { from: { row: 2, column: 2 }, to: { row: 2, column: H.length } };
  return { b64: encodeBase64(new Uint8Array(await wb.xlsx.writeBuffer())), nNew, nStop, onDuty };
}

const listHtml = (title: string, color: string, rs: Emp[]) => rs.length ? `<p style="margin:14px 0 4px;font-weight:700;color:${color}">${title} (${rs.length})</p>
<table style="border-collapse:collapse;font-size:13px">${rs.map((r) => `<tr><td style="padding:3px 8px;border-bottom:1px solid #e5e7eb" dir="ltr">${esc(r.route_no)}</td>
<td style="padding:3px 8px;border-bottom:1px solid #e5e7eb">${esc(r.name_ar || r.name_en)}</td><td style="padding:3px 8px;border-bottom:1px solid #e5e7eb">${esc(CITY[r.district] ?? "")}</td>
<td style="padding:3px 8px;border-bottom:1px solid #e5e7eb" dir="ltr">${esc(r.stop_date || r.start_date)}</td></tr>`).join("")}</table>` : "";

function demoRows(region: string): Emp[] {
  const today = saDate(Date.now()), now = new Date().toISOString(), old = new Date(Date.now() - 5 * 864e5).toISOString();
  const base = { region, district: REGIONS[0][0] === region ? "riyadh" : region === "west" ? "jeddah" : region === "east" ? "dammam" : "asir", nationality: "DEMO", phone: "0500000000",
    job_title: "Retail Rep", baladiya_card: "No", bank_name: "DEMO BANK", iban: "SA0000000000000000000000", bank_holder_differs: false, device_id: null, supervisor: "DEMO" };
  return [
    { ...base, route_no: "27RAM-DEMO1", name_en: "DEMO NEW HIRE", name_ar: "تجربة تعيين جديد", bank_holder: "DEMO NEW HIRE", id_number: "0000000001", start_date: today, created_at: now, stop_date: null },
    { ...base, route_no: "27RAM-DEMO2", name_en: "DEMO SEPARATED", name_ar: "تجربة منفصل", bank_holder: "DEMO SEPARATED", id_number: "0000000002", start_date: saDate(old), created_at: old, stop_date: today, stopped_at: now },
    { ...base, route_no: "27RAM-DEMO3", name_en: "DEMO ON DUTY", name_ar: "تجربة على رأس العمل", bank_holder: "DEMO ON DUTY", id_number: "0000000003", start_date: saDate(old), created_at: old, stop_date: null },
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
    const since = Date.now() - 24 * 3600e3, day = saDate(Date.now());
    const { data: people, error: e1 } = await db.from("report_recipients").select("email,kind,region").eq("active", true);
    if (e1) throw e1;
    const cc = (people ?? []).filter((p) => p.kind === "cc").map((p) => p.email);
    const bcc = (people ?? []).filter((p) => p.kind === "bcc").map((p) => p.email);
    const { data: all, error: e2 } = await db.from("employees").select("id,emp_code,route_no,name_ar,name_en,id_number,nationality,phone,start_date,stop_date,stopped_at,created_at,region,district,supervisor,device_id,job_title,baladiya_card,baladiya_status,bank_holder,bank_name,iban,bank_holder_differs,holder_name,holder_id_number");
    if (e2) throw e2;
    const ids = [...new Set((all ?? []).map((e) => e.device_id).filter(Boolean))] as string[];
    const spv: Record<string, { name: string; phone: string | null }> = {};
    if (ids.length) {
      const { data: ds, error: e3 } = await db.from("devices").select("id,name,phone").in("id", ids);
      if (e3) throw e3;
      for (const d of ds ?? []) spv[d.id] = { name: d.name, phone: d.phone };
    }
    const isNew = (r: Emp) => !!r.created_at && Date.parse(r.created_at) >= since;
    const isStop = (r: Emp) => !!r.stop_date && !!r.stopped_at && Date.parse(r.stopped_at) >= since;
    const emails = [];
    for (const [code, ar, en] of REGIONS) {
      const recs = demo ? demoRows(code) : (all ?? []).filter((e) => e.region === code);
      if (!recs.length) continue;   // a region with no hires yet: nothing to send
      const to = (people ?? []).filter((p) => p.kind === "to" && p.region === code).map((p) => p.email);
      // demo: the owner (BCC list) only. A region with no manager yet: the project team gets it as "To".
      const send = demo ? { to: bcc, cc: [] as string[], bcc: [] as string[] } : to.length ? { to, cc, bcc } : { to: cc, cc: [] as string[], bcc };
      if (!send.to.length) continue;
      const f = await buildFile(en, day, recs, spv, isNew, isStop);
      const subject = `${demo ? "[DEMO] " : ""}التعيينات اليومية — ${ar} | Daily Hiring — ${en} Region — ${day}`;
      const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:14px;color:#0b2545">
<p>السلام عليكم،</p>
<p>مرفق ملف التعيينات المحدّث لمنطقة <b>${ar}</b> حتى الساعة 6 مساءً بتاريخ ${day}.</p>
<p>🟩 تعيينات جديدة خلال آخر 24 ساعة: <b>${f.nNew}</b><br>🟥 انفصال خلال آخر 24 ساعة: <b>${f.nStop}</b><br>👥 على رأس العمل: <b>${f.onDuty}</b></p>
${listHtml("🟩 التعيينات الجديدة", "#15803d", recs.filter(isNew))}${listHtml("🟥 المنفصلون", "#b91c1c", recs.filter(isStop))}
<p style="margin-top:16px">في الملف: السطر <b style="color:#15803d">الأخضر</b> = تعيين جديد، و<b style="color:#b91c1c">الأحمر</b> = انفصل، خلال آخر 24 ساعة.</p>
<hr style="border:none;border-top:1px solid #e5e7eb">
<p dir="ltr" style="text-align:left">Attached is the updated hiring file for the <b>${en}</b> region as of 6 PM, ${day}.<br>
New hires (last 24h): <b>${f.nNew}</b> · Separated (last 24h): <b>${f.nStop}</b> · On duty: <b>${f.onDuty}</b><br>Green row = new hire, red row = separated (last 24 hours).</p>
<p style="color:#64748b;font-size:12px">رسالة آلية من نظام تعيينات موسم رمضان — سرّي، للاستخدام الداخلي فقط.</p></div>`;
      emails.push({ region: code, ...send, subject, html, filename: `${demo ? "DEMO_" : ""}RRs_Database_${en}_${day}.xlsx`, file_b64: f.b64, new: f.nNew, stopped: f.nStop, total: recs.length });
      await db.from("report_log").insert({ region: code, new_count: f.nNew, stop_count: f.nStop, total: recs.length, recipients: send.to.length + send.cc.length + send.bcc.length, demo });
    }
    if (!demo) await db.from("report_config").update({ last_sent_at: new Date().toISOString() }).eq("id", 1);
    return json({ ok: true, day, emails });
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: "server_error" });
  }
});
