import type { IsoDate, RepeatUnit } from "./types";

const DAY_MS = 86_400_000;

export function parseIso(date: IsoDate): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatIso(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return formatIso(new Date(parseIso(date).getTime() + days * DAY_MS));
}

/**
 * Moves a date by interval x unit. Months clamp to the end of the month (Jan 31 + 1 month = Feb 28/29).
 * Pass `anchorDay` (the series' original day of month) so a clamped date doesn't drift: Feb 28 + 1 month with anchor 31 = Mar 31.
 */
export function shiftDate(date: IsoDate, unit: RepeatUnit, interval: number, anchorDay?: number | null, weekdays?: number[] | null): IsoDate {
  if (unit === "day") return addDays(date, interval);
  if (unit === "week") return weekdays?.length ? nextWeekday(date, interval, weekdays) : addDays(date, interval * 7);
  const [y, m, d0] = date.split("-").map(Number);
  const d = Math.max(d0, anchorDay ?? 0);
  const index = y * 12 + (m - 1) + interval;
  const year = Math.floor(index / 12);
  const month = index % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return formatIso(new Date(Date.UTC(year, month, Math.min(d, lastDay))));
}

/**
 * The next chosen weekday (0 = Sunday) strictly after `date`. Once the chosen days of the current week
 * (Monday to Sunday) are used up, it moves on to the week `interval` weeks later.
 */
export function nextWeekday(date: IsoDate, interval: number, weekdays: number[]): IsoDate {
  const offsets = [...new Set(weekdays)].map(d => (d + 6) % 7).sort((a, b) => a - b); // days since Monday
  const today = (weekday(date) + 6) % 7;
  const later = offsets.find(o => o > today);
  if (later !== undefined) return addDays(date, later - today);
  return addDays(date, interval * 7 - today + offsets[0]);
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((parseIso(to).getTime() - parseIso(from).getTime()) / DAY_MS);
}

/** 0 = Sunday. */
export function weekday(date: IsoDate): number {
  return parseIso(date).getUTCDay();
}

/** Today's date and the current minute of the day in an IANA time zone. */
export function nowIn(timeZone: string, at: Date = new Date()): { date: IsoDate; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** "18:30" -> 1110 */
export function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

/** 1110 -> "18:30" */
export function fromMinutes(total: number): string {
  const m = Math.max(0, Math.round(total));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export const round2 = (x: number) => Math.round(x * 100) / 100;
