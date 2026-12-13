// Browser port of shared/wa.js from the Node.js demo.
// The payload builders below are the same code as the server version.
// One thing is swapped: post() does not call graph.facebook.com. It hands the exact
// payload to the page (onSend listeners) so you can see what the server would send to Meta.

export const GRAPH = "https://graph.facebook.com/v25.0";
const listeners = [];
export const onSend = (fn) => listeners.push(fn);
let n = 0;

async function post(payload) {
  const full = { messaging_product: "whatsapp", recipient_type: "individual", ...payload };
  const id = "wamid.demo." + (++n);
  for (const fn of listeners) await fn(full, id);
  return { messages: [{ id }] };
}

export const sendText = (to, body) => post({ to, type: "text", text: { body, preview_url: false } });

// Up to 3 reply buttons, title max 20 chars each.
export const sendButtons = (to, body, buttons) =>
  post({
    to,
    type: "interactive",
    interactive: {
      type: "button",
      body: { text: body },
      action: { buttons: buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title.slice(0, 20) } })) }
    }
  });

// List message: up to 10 rows, row title max 24 chars.
export const sendList = (to, body, buttonLabel, rows, sectionTitle = "Options") =>
  post({
    to,
    type: "interactive",
    interactive: {
      type: "list",
      body: { text: body },
      action: {
        button: buttonLabel.slice(0, 20),
        sections: [{ title: sectionTitle.slice(0, 24), rows: rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, 24), description: r.description })) }]
      }
    }
  });

// Approved template (needed to message someone first, outside the 24-hour window).
export const sendTemplate = (to, name, lang, bodyParams = [], buttonPayloads = []) =>
  post({
    to,
    type: "template",
    template: {
      name,
      language: { code: lang },
      components: [
        { type: "body", parameters: bodyParams.map((t) => ({ type: "text", text: String(t) })) },
        ...buttonPayloads.map((p, i) => ({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload: p }] }))
      ]
    }
  });

// Same as the server: turns Meta's nested webhook body into a flat list of messages.
export function parseWebhook(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages || []) {
        const item = { id: m.id, from: m.from, name: names[m.from] || "", ts: Number(m.timestamp) * 1000, type: m.type };
        if (m.type === "text") item.text = m.text.body;
        if (m.type === "interactive") {
          item.buttonId = m.interactive.button_reply?.id;
          item.listId = m.interactive.list_reply?.id;
          item.text = m.interactive.button_reply?.title || m.interactive.list_reply?.title;
        }
        if (m.type === "button") { item.buttonId = m.button.payload; item.text = m.button.text; }
        out.push(item);
      }
    }
  }
  return out;
}

// ---- Inbound side (what Meta POSTs to /webhook) ----
// Builds a webhook body in Meta's format for one customer message.
let m = 0;
export function metaWebhook({ from, name, text, buttonReply, listReply, templateButton }) {
  const msg = { from, id: "wamid.in." + (++m), timestamp: String(Math.floor(Date.now() / 1000)) };
  if (buttonReply) Object.assign(msg, { type: "interactive", interactive: { type: "button_reply", button_reply: buttonReply } });
  else if (listReply) Object.assign(msg, { type: "interactive", interactive: { type: "list_reply", list_reply: listReply } });
  else if (templateButton) Object.assign(msg, { type: "button", button: templateButton });
  else Object.assign(msg, { type: "text", text: { body: text } });
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "WABA_ID",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "BUSINESS_NUMBER", phone_number_id: "PHONE_NUMBER_ID" },
          contacts: [{ profile: { name }, wa_id: from }],
          messages: [msg]
        }
      }]
    }]
  };
}

// X-Hub-Signature-256 = HMAC-SHA256 of the raw body with the App Secret.
// The server rejects any webhook where this does not match (401). Same check, WebCrypto version.
async function hmacHex(secret, raw) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const signBody = async (secret, raw) => "sha256=" + (await hmacHex(secret, raw));
export async function verifySignature(secret, raw, header) {
  if (!secret || !header || !header.startsWith("sha256=")) return false;
  const expected = await hmacHex(secret, raw);
  const given = header.slice(7);
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
