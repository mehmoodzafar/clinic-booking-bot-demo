// Free-slot maths in the business's own time zone (no libraries).

// Offset in ms between UTC and `tz` at a given instant.
function tzOffset(date, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(date).map((x) => [x.type, x.value])
  );
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - date.getTime();
}

// "2026-11-10", "10:30" in America/New_York -> Date (UTC instant)
export function zoned(day, hhmm, tz) {
  const [y, m, d] = day.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - tzOffset(new Date(guess), tz);
  t = guess - tzOffset(new Date(t), tz); // second pass fixes DST edges
  return new Date(t);
}

export function weekday(day, tz) {
  return zoned(day, "12:00", tz).toLocaleDateString("en-US", { timeZone: tz, weekday: "short" });
}

export function nextWorkday(day, cfg) {
  const d = new Date(day + "T12:00:00Z");
  do d.setUTCDate(d.getUTCDate() + 1);
  while (!cfg.hours.days.includes(d.getUTCDay()));
  return d.toISOString().slice(0, 10);
}

// Free start times on `day` for a service of `minutes`, skipping busy blocks and the past.
export function freeSlots(cfg, day, minutes, busy, now = new Date()) {
  const dow = new Date(day + "T12:00:00Z").getUTCDay();
  if (!cfg.hours.days.includes(dow)) return [];
  const open = zoned(day, cfg.hours.start, cfg.timeZone);
  const close = zoned(day, cfg.hours.end, cfg.timeZone);
  const step = cfg.slotStepMinutes * 60000;
  const len = minutes * 60000;
  const out = [];
  for (let t = open.getTime(); t + len <= close.getTime(); t += step) {
    const s = new Date(t), e = new Date(t + len);
    if (s <= now) continue;
    if (busy.some((b) => s < b.end && e > b.start)) continue;
    out.push(s);
  }
  return out;
}

export const fmtTime = (d, tz) => d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
export const fmtDay = (d, tz) => d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
