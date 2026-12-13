// Demo kit: a phone-style chat on the left, a live server log on the right.
// Every customer message goes the same way it does in production:
//   Meta webhook body -> X-Hub-Signature-256 check -> parseWebhook -> flow handler -> Graph API payloads
import * as wa from "./wa.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmt = (s) => esc(s).replace(/\*([^*\n]+)\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
const clock = () => new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const APP_SECRET = "demo_app_secret"; // stand-in for your Meta App Secret

export function createKit({ customer, onMessage, templates = {} }) {
  const chat = $("#chat"), log = $("#log"), input = $("#msg"), form = $("#composer");
  let busy = Promise.resolve();

  function logStep(kind, title, json, extra = "") {
    const el = document.createElement("details");
    el.className = "step " + kind;
    if (kind === "out" || kind === "bad") el.open = log.children.length < 2;
    el.innerHTML = `<summary><span class="tag">${esc(kind === "in" ? "IN" : kind === "out" ? "OUT" : kind === "bad" ? "STOP" : kind === "data" ? "DATA" : "OK")}</span> ${esc(title)} <span class="t">${clock()}</span></summary>${extra}${json ? `<pre>${esc(JSON.stringify(json, null, 2))}</pre>` : ""}`;
    log.prepend(el);
  }

  function bubble(side, html) {
    const b = document.createElement("div");
    b.className = "bubble " + side;
    b.innerHTML = html + `<span class="time">${clock()}</span>`;
    chat.append(b);
    chat.scrollTop = chat.scrollHeight;
    return b;
  }

  function disableOld() {
    chat.querySelectorAll(".choices button:not([disabled])").forEach((x) => (x.disabled = true));
  }

  // Outgoing: render what the server sent to Meta as the customer would see it.
  wa.onSend(async (p) => {
    const to = p.to === customer.wa_id ? "customer" : "owner";
    logStep("out", `POST ${wa.GRAPH}/PHONE_NUMBER_ID/messages (${p.type}${p.interactive ? ": " + p.interactive.type : ""}) to ${to}`, p);
    if (to !== "customer") return; // owner alerts show in the side panel, not in this chat
    await new Promise((r) => setTimeout(r, 350));
    if (p.type === "text") bubble("them", fmt(p.text.body));
    if (p.type === "interactive" && p.interactive.type === "button") {
      const b = bubble("them", fmt(p.interactive.body.text) + `<div class="choices"></div>`);
      for (const btn of p.interactive.action.buttons) {
        const x = document.createElement("button");
        x.textContent = btn.reply.title;
        x.onclick = () => { disableOld(); send({ buttonReply: { id: btn.reply.id, title: btn.reply.title } }, btn.reply.title); };
        $(".choices", b).append(x);
      }
    }
    if (p.type === "interactive" && p.interactive.type === "list") {
      const b = bubble("them", fmt(p.interactive.body.text) + `<div class="choices list"><div class="list-h">${esc(p.interactive.action.sections[0].title)}</div></div>`);
      for (const row of p.interactive.action.sections[0].rows) {
        const x = document.createElement("button");
        x.innerHTML = `${esc(row.title)}${row.description ? `<small>${esc(row.description)}</small>` : ""}`;
        x.onclick = () => { disableOld(); send({ listReply: { id: row.id, title: row.title, description: row.description } }, row.title); };
        $(".choices", b).append(x);
      }
    }
    if (p.type === "template") {
      const t = templates[p.template.name];
      const params = p.template.components.find((c) => c.type === "body")?.parameters.map((x) => x.text) || [];
      const text = t ? t.text.replace(/\{\{(\d+)\}\}/g, (_, i) => params[i - 1] ?? "") : `[template ${p.template.name}]`;
      const b = bubble("them template", `<div class="tpl">Template: ${esc(p.template.name)}</div>` + fmt(text) + (t?.buttons ? `<div class="choices"></div>` : ""));
      (t?.buttons || []).forEach((label, i) => {
        const payload = p.template.components.find((c) => c.type === "button" && c.index === String(i))?.parameters[0].payload;
        const x = document.createElement("button");
        x.textContent = label;
        x.onclick = () => { disableOld(); send({ templateButton: { payload, text: label } }, label); };
        $(".choices", b).append(x);
      });
    }
  });

  // Incoming: build Meta's webhook body, sign it, verify it, parse it, hand it to the flow.
  async function send(content, shown) {
    bubble("me", fmt(shown ?? content.text));
    busy = busy.then(async () => {
      const body = wa.metaWebhook({ from: customer.wa_id, name: customer.name, ...content });
      const raw = JSON.stringify(body);
      const sig = await wa.signBody(APP_SECRET, raw);
      logStep("in", "POST /webhook from Meta", body);
      const ok = await wa.verifySignature(APP_SECRET, raw, sig);
      if (!ok) return logStep("bad", "Bad X-Hub-Signature-256: rejected with 401", null);
      logStep("ok", "X-Hub-Signature-256 verified. 200 OK sent to Meta, then work starts", null);
      for (const m of wa.parseWebhook(JSON.parse(raw))) {
        logStep("ok", "parseWebhook() -> message the flow reads", m);
        try { await onMessage(m); } catch (e) { logStep("bad", "Flow error: " + e.message, null); }
      }
    });
    return busy;
  }

  // Demo of the security check: a forged webhook with a wrong signature.
  async function forged() {
    const raw = JSON.stringify(wa.metaWebhook({ from: customer.wa_id, name: "Attacker", text: "fake message" }));
    logStep("in", "POST /webhook (forged, signed with the wrong secret)", JSON.parse(raw));
    const ok = await wa.verifySignature(APP_SECRET, raw, await wa.signBody("wrong_secret", raw));
    if (!ok) logStep("bad", "Signature does not match: 401, the message never reaches the flow", null);
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const t = input.value.trim();
    if (!t) return;
    input.value = "";
    disableOld();
    send({ text: t });
  });

  // Scripted runs for the "Try" buttons: waits for the bot each time.
  async function script(steps) {
    for (const s of steps) {
      await busy;
      await new Promise((r) => setTimeout(r, 650));
      if (s.text) { disableOld(); await send({ text: s.text }); continue; }
      const btn = [...chat.querySelectorAll(".choices button:not([disabled])")].find((b) => b.textContent.startsWith(s.tap));
      if (btn) btn.click(); else { disableOld(); await send({ text: s.tap }); }
      await new Promise((r) => setTimeout(r, 50));
    }
    await busy;
  }

  return { send, logStep, forged, script, bubble, clear: () => { chat.innerHTML = ""; log.innerHTML = ""; } };
}
