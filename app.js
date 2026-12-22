import { createKit } from "./kit.js";
import * as wa from "./wa.js";
import * as gcal from "./code/google-calendar.js";
import { onForm, onMessage, sendDueReminders } from "./code/flow.js";
import { zoned, nextWorkday, fmtTime, fmtDay } from "./code/slots.js";

const cfg = await (await fetch("./code/config.json")).json();
const $ = (s) => document.querySelector(s);
const digits = (s) => String(s || "").replace(/\D/g, "");
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Key-value store (the server keeps this in a JSON file or Redis).
const mem = new Map();
const store = { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v), del: (k) => mem.delete(k) };

const customer = { wa_id: digits($("#f-phone").value), name: "Sarah" };
const kit = createKit({
  customer,
  templates: {
    [cfg.template.name]: { text: cfg.template.text, buttons: cfg.template.buttons },
    [cfg.reminderTemplate.name]: { text: cfg.reminderTemplate.text }
  },
  onMessage: (m) => onMessage(cfg, store, m)
});

// ---- Days: the next 5 clinic days, in the clinic's time zone. Day 3 is fully booked (test data).
const today = new Date().toLocaleDateString("en-CA", { timeZone: cfg.timeZone });
const days = [];
for (let d = today; days.length < 5; ) { d = nextWorkday(d, cfg); days.push(d); }
const FULL = days[2];
const label = (d) => fmtDay(zoned(d, "12:00", cfg.timeZone), cfg.timeZone);
$("#f-day").innerHTML = days.map((d) => `<option value="${d}">${label(d)}${d === FULL ? " (fully booked, try it)" : ""}</option>`).join("");
$("#f-service").innerHTML = Object.entries(cfg.services).map(([k, s]) => `<option value="${k}">${s.title} (${s.minutes} min)</option>`).join("");
$("#f-service").value = "whitening";

// ---- Other patients' visits (test data).
const ev = (day, a, b, summary) => ({ summary, start: { dateTime: zoned(day, a, cfg.timeZone).toISOString() }, end: { dateTime: zoned(day, b, cfg.timeZone).toISOString() } });
days.forEach((d, i) => {
  if (d === FULL) return gcal.seed([ev(d, "09:00", "17:00", "Team training day (closed for patients)")]);
  gcal.seed([
    ev(d, "09:00", "10:00", "Check-up and cleaning (other patient)"),
    ev(d, i % 2 ? "11:00" : "10:30", i % 2 ? "12:00" : "11:00", "Free consultation (other patient)"),
    ev(d, "13:00", "14:00", "Lunch break"),
    ev(d, "15:30", "16:30", "Teeth whitening (other patient)")
  ]);
});

let flashId = null;
function renderCal() {
  const html = days.map((d) => {
    const a = zoned(d, "00:00", cfg.timeZone), b = zoned(nextWorkday(d, cfg), "00:00", cfg.timeZone);
    const list = gcal.events.filter((e) => new Date(e.start.dateTime) >= a && new Date(e.start.dateTime) < b).sort((x, y) => new Date(x.start.dateTime) - new Date(y.start.dateTime));
    return `<div class="cal-day"><h3>${label(d)}</h3><div class="evs">${list.map((e) => {
      const s = new Date(e.start.dateTime), en = new Date(e.end.dateTime);
      const bot = (e.description || "").startsWith("Booked by the WhatsApp bot");
      return `<div class="ev ${bot ? "bot" : ""} ${e.takenDemo ? "taken" : ""} ${e.id === flashId ? "flash" : ""}"><b>${fmtTime(s, cfg.timeZone)} to ${fmtTime(en, cfg.timeZone)}</b><span>${esc(e.summary)}${bot ? " (bot)" : ""}</span></div>`;
    }).join("")}</div></div>`;
  }).join("");
  $("#cal").innerHTML = html;
}
renderCal();

gcal.onCall((method, path, body, result) => {
  kit.logStep("data", `Google Calendar API: ${method} ${path.replace("https://www.googleapis.com/calendar/v3", "")}`, { request: body, result });
  if (method !== "GET" && !path.endsWith("freeBusy")) { flashId = result.id; renderCal(); showPane("p-cal"); kit.cue("See it in the clinic calendar"); }
});

// Remember the times the bot offered last (for the "taken" demo).
let offered = [];
wa.onSend((p) => {
  const rows = p.interactive?.action?.sections?.[0]?.rows;
  if (rows?.[0]?.id?.startsWith("slot:")) offered = rows.map((r) => r.id.slice(5));
});

// ---- Tabs
function showPane(id) {
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.pane === id));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.id === id));
}
document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => showPane(b.dataset.pane)));

// ---- Website form -> POST /api/form -> onForm (same function the server route calls)
let formDone = Promise.resolve(); // the form now being sent
function submitForm() { return (formDone = sendForm()); }
async function sendForm() {
  const form = { name: $("#f-name").value, phone: $("#f-phone").value, service: $("#f-service").value, day: $("#f-day").value, website: $("#f-website").value };
  kit.logStep("in", "POST /api/form (website form)", form);
  customer.wa_id = digits(form.phone); // the chat on this page belongs to this number
  const r = await onForm(cfg, store, form);
  if (r.status !== 200) {
    $("#f-err").textContent = "Please check: " + r.body.errors.join(", ");
    kit.logStep("bad", `Form refused: ${r.status} ${JSON.stringify(r.body)}`, null);
    showPane("p-log");
    return false;
  }
  $("#f-err").textContent = "";
  customer.name = form.name.trim().split(/\s+/)[0];
  kit.logStep("ok", "Form accepted (200). Lead saved, template sent", null);
  return true;
}
let touched = false, autoRun = false, partial = false; // partial: the autoplay was cut off half way
function grab(e) {
  if (!e.isTrusted || !e.target.closest?.("button,a,input,select,textarea,summary")) return;
  touched = true;
  if (autoRun) { autoRun = false; partial = true; kit.stop(); }
}
for (const ev of ["click", "input"]) addEventListener(ev, grab, true);

// A visitor's action stops a playing run, waits for what is already being sent, and runs once per click.
let acting = false, used = false;
const act = (fn) => async (e) => {
  e?.preventDefault?.();
  if (acting) return;
  acting = used = true;
  kit.stop();
  try { await formDone; await kit.idle(); await fn(); } finally { acting = false; }
};
$("#bookform").addEventListener("submit", act(async () => { if (await submitForm()) kit.reach(); }));

// ---- Try buttons
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function fullRun(auto) {
  autoRun = !!auto;
  const t = kit.token();
  if (!(await submitForm())) return;
  if (!auto) kit.reach();
  kit.script([{ tap: "Pick a time" }, { tap: "" }], t).then(() => { autoRun = false; });
}
$("#t-quick").onclick = act(() => {
  if (digits($("#f-phone").value).length < 8) $("#f-phone").value = "+1 (555) 010-0148"; // after the bad number test
  return fullRun();
});
$("#t-badphone").onclick = act(() => { $("#f-phone").value = "12345"; return submitForm(); });
$("#t-forged").onclick = () => { showPane("p-log"); kit.forged(); };
$("#t-change").onclick = act(() => { kit.reach(); return kit.send({ text: "CHANGE" }); });
$("#t-taken").onclick = act(() => {
  if (!offered.length) { kit.logStep("bad", "No times offered yet. Submit the form and tap Pick a time first.", null); showPane("p-log"); return; }
  const start = new Date(offered[0]);
  const end = new Date(start.getTime() + 60 * 60000);
  gcal.seed([{ summary: "Booked online by another patient", takenDemo: true, start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() } }]);
  renderCal();
  kit.logStep("data", `Another patient just took ${fmtDay(start, cfg.timeZone)} ${fmtTime(start, cfg.timeZone)}. Now tap that same time in the chat: the bot re-checks before booking.`, null);
});
$("#t-remind").onclick = act(async () => {
  const booked = gcal.events.find((e) => (e.description || "").startsWith("Booked by the WhatsApp bot"));
  if (!booked) { kit.logStep("bad", "No booking yet. Book a time first.", null); showPane("p-log"); return; }
  const now = new Date(new Date(booked.start.dateTime).getTime() - 24 * 3600000);
  kit.logStep("in", `GET /cron/reminders (scheduler runs hourly). Pretend clock: ${fmtDay(now, cfg.timeZone)} ${fmtTime(now, cfg.timeZone)}`, null);
  const sent = await sendDueReminders(cfg, store, now);
  const again = await sendDueReminders(cfg, store, new Date(now.getTime() + 3600000));
  kit.logStep("ok", `Reminders sent: ${sent.length}. Run again one hour later: ${again.length} (each booking is reminded once).`, null);
});
$("#t-reset").onclick = () => location.reload();

// First visit: play the main run, so the page is never an empty chat.
setTimeout(() => {
  if (!touched) fullRun(true);
  else if (!used) kit.bubble("them", "<i>Fill in the form, or press Play a full booking. The WhatsApp chat starts here.</i>");
}, 900);
