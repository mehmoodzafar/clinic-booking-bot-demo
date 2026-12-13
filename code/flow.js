// Website form -> WhatsApp follow-up -> Google Calendar booking.
//
// WhatsApp rule that shapes this flow: a business may only START a chat with an approved
// template. So step 1 is a template with a "Pick a time" button. The tap opens the 24-hour
// window, and from then on we can send free-form messages (the list of real free times).

import * as wa from "../wa.js";
import { freeBusy, insertEvent, patchEvent, listEvents } from "./google-calendar.js";
import { freeSlots, nextWorkday, fmtTime, fmtDay } from "./slots.js";

const digits = (s) => String(s || "").replace(/\D/g, "");

// Cut the lead's own booking out of the busy list, so a reschedule can keep or reuse it.
// (freeBusy merges neighbouring blocks, so we subtract an interval instead of dropping one.)
function withoutOwn(busy, lead, minutes) {
  if (!lead.start) return busy;
  const start = new Date(lead.start);
  const end = new Date(start.getTime() + minutes * 60000);
  return busy.flatMap((b) => {
    if (b.end <= start || b.start >= end) return [b];
    const parts = [];
    if (b.start < start) parts.push({ start: b.start, end: start });
    if (b.end > end) parts.push({ start: end, end: b.end });
    return parts;
  });
}

// Step 1: form submitted on the website
export async function onForm(cfg, store, form) {
  if (form.website) return { status: 200, body: { ok: true } }; // honeypot: bots fill hidden fields, people don't
  const phone = digits(form.phone);
  const service = cfg.services[form.service];
  const name = String(form.name || "").trim().split(/\s+/)[0];
  const errors = [];
  if (!name) errors.push("name");
  if (phone.length < 10 || phone.length > 15) errors.push("phone");
  if (!service) errors.push("service");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.day || "")) errors.push("day");
  if (errors.length) return { status: 400, body: { ok: false, errors } };

  store.set("lead:" + phone, { name, fullName: String(form.name).trim(), service: form.service, day: form.day, formAt: Date.now() });
  await wa.sendTemplate(phone, cfg.template.name, cfg.template.lang, [name, service.title, cfg.business], ["PICK_TIME"]);
  return { status: 200, body: { ok: true } };
}

async function offerSlots(cfg, phone, lead, intro) {
  const svc = cfg.services[lead.service];
  let day = lead.day;
  for (let tries = 0; tries < 5; tries++) {
    const busy = withoutOwn(await freeBusy(cfg.calendarId, `${day}T00:00:00Z`, `${nextWorkday(day, cfg)}T12:00:00Z`, cfg.timeZone), lead, svc.minutes);
    const slots = freeSlots(cfg, day, svc.minutes, busy).slice(0, cfg.maxSlots);
    if (slots.length) {
      const first = fmtDay(slots[0], cfg.timeZone);
      const sameDay = day === lead.day;
      const body = `${intro || ""}${sameDay ? "Here are the free times on" : "That day is full. The next free times are on"} ${first}. Tap to choose:`;
      return wa.sendList(phone, body.trim(), "See times", slots.map((s) => ({ id: "slot:" + s.toISOString(), title: fmtTime(s, cfg.timeZone), description: `${svc.title}, ${svc.minutes} min` })), first);
    }
    day = nextWorkday(day, cfg);
  }
  return wa.sendText(phone, "Sorry, we have no free times this week. Our front desk will message you today.");
}

// Reminders: call once an hour (Vercel cron, GitHub Actions, any scheduler -> GET /cron/reminders).
// Sends an approved utility template to everyone booked 20-28 hours from now, once per booking.
export async function sendDueReminders(cfg, store, now = new Date()) {
  const from = new Date(now.getTime() + 20 * 3600000), to = new Date(now.getTime() + 28 * 3600000);
  const evs = await listEvents(cfg.calendarId, from.toISOString(), to.toISOString());
  const sent = [];
  for (const ev of evs) {
    const phone = (ev.description || "").match(/WhatsApp: \+(\d+)/)?.[1];
    if (!phone || !(ev.description || "").startsWith("Booked by the WhatsApp bot")) continue;
    const key = `reminded:${ev.id}:${ev.start.dateTime}`; // a moved booking gets a fresh reminder
    if (store.get(key)) continue;
    const start = new Date(ev.start.dateTime);
    const lead = store.get("lead:" + phone) || {};
    await wa.sendTemplate(phone, cfg.reminderTemplate.name, cfg.reminderTemplate.lang,
      [lead.name || "there", ev.summary.split(":")[0], `${fmtDay(start, cfg.timeZone)} at ${fmtTime(start, cfg.timeZone)}`, cfg.business]);
    store.set(key, true);
    sent.push({ phone, summary: ev.summary, start: ev.start.dateTime });
  }
  return sent;
}

// Step 2+: messages from WhatsApp
export async function onMessage(cfg, store, msg) {
  const lead = store.get("lead:" + msg.from);
  if (!lead) return wa.sendText(msg.from, `Hi! To book a visit at ${cfg.business}, please fill the short form on our website.`);
  const svc = cfg.services[lead.service];

  if (msg.buttonId === "PICK_TIME") return offerSlots(cfg, msg.from, lead, `Thanks ${lead.name}! `);
  if (/^change$/i.test((msg.text || "").trim())) return offerSlots(cfg, msg.from, lead, "No problem. ");

  if (msg.listId?.startsWith("slot:")) {
    const start = new Date(msg.listId.slice(5));
    const end = new Date(start.getTime() + svc.minutes * 60000);
    // Re-check: someone may have taken this time since we offered it.
    const busy = withoutOwn(await freeBusy(cfg.calendarId, start.toISOString(), end.toISOString(), cfg.timeZone), lead, svc.minutes);
    if (busy.some((b) => start < b.end && end > b.start)) {
      const localDay = start.toLocaleDateString("en-CA", { timeZone: cfg.timeZone }); // YYYY-MM-DD
      return offerSlots(cfg, msg.from, { ...lead, day: localDay }, "Sorry, that time was just taken. ");
    }
    const when = { start: { dateTime: start.toISOString(), timeZone: cfg.timeZone }, end: { dateTime: end.toISOString(), timeZone: cfg.timeZone } };
    let ev;
    if (lead.eventId) ev = await patchEvent(cfg.calendarId, lead.eventId, when);
    else ev = await insertEvent(cfg.calendarId, {
      summary: `${svc.title}: ${lead.fullName}`,
      description: `Booked by the WhatsApp bot.\nWhatsApp: +${msg.from}\nFrom the website form.`,
      ...when
    });
    const moved = !!lead.eventId;
    store.set("lead:" + msg.from, { ...lead, eventId: ev.id || lead.eventId, start: start.toISOString() });
    return wa.sendText(msg.from,
      `✅ ${moved ? "Moved" : "You're booked"}, ${lead.name}!\n\n*${svc.title}*\n${fmtDay(start, cfg.timeZone)} at ${fmtTime(start, cfg.timeZone)}\n${cfg.business}, ${cfg.address}\n\nWe'll remind you here the day before. Reply CHANGE to pick another time.`);
  }

  if (lead.start) return wa.sendText(msg.from, `You're booked for ${fmtDay(new Date(lead.start), cfg.timeZone)} at ${fmtTime(new Date(lead.start), cfg.timeZone)}. Reply CHANGE to pick another time.`);
  return offerSlots(cfg, msg.from, lead, "");
}
