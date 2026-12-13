// In-browser stand-in for the Google Calendar calls in shared/google.js.
// Same function names and the same return shapes as the real REST API, so flow.js runs unchanged.
// Each call is also shown in the log as the REST request the server makes in production.

export const events = [];
const listeners = [];
export const onCall = (fn) => listeners.push(fn);
const tell = (method, path, body, result) => listeners.forEach((fn) => fn(method, path, body, result));
const CAL = "https://www.googleapis.com/calendar/v3";
let n = 0;

export async function freeBusy(calendarId, timeMin, timeMax, timeZone) {
  const a = new Date(timeMin), b = new Date(timeMax);
  const busy = events
    .map((e) => ({ start: new Date(e.start.dateTime), end: new Date(e.end.dateTime) }))
    .filter((x) => x.start < b && x.end > a)
    .sort((x, y) => x.start - y.start);
  tell("POST", `${CAL}/freeBusy`, { timeMin, timeMax, timeZone, items: [{ id: "CALENDAR_ID" }] }, { busy: busy.length + " busy blocks" });
  return busy;
}

export async function insertEvent(calendarId, event) {
  const ev = { id: "evt" + (++n), status: "confirmed", ...structuredClone(event) };
  events.push(ev);
  tell("POST", `${CAL}/calendars/CALENDAR_ID/events`, event, { id: ev.id });
  return ev;
}

export async function patchEvent(calendarId, eventId, patch) {
  const ev = events.find((e) => e.id === eventId);
  Object.assign(ev, structuredClone(patch));
  tell("PATCH", `${CAL}/calendars/CALENDAR_ID/events/${eventId}`, patch, { id: ev.id });
  return ev;
}

export async function listEvents(calendarId, timeMin, timeMax) {
  const a = new Date(timeMin), b = new Date(timeMax);
  const items = events.filter((e) => new Date(e.start.dateTime) >= a && new Date(e.start.dateTime) < b);
  tell("GET", `${CAL}/calendars/CALENDAR_ID/events?timeMin=${timeMin}&timeMax=${timeMax}&singleEvents=true&orderBy=startTime`, null, { items: items.length + " events" });
  return items.map((e) => structuredClone(e));
}

// Not part of the API: seeds the calendar with other patients' visits (test data).
export function seed(list) {
  for (const e of list) events.push({ id: "evt" + (++n), seeded: true, ...e });
}
