import { formatInTimeZone } from "date-fns-tz/formatInTimeZone";
import { fromZonedTime } from "date-fns-tz/fromZonedTime";
import { IST_TIMEZONE } from "@/lib/timezone";

const HAS_OFFSET = /[zZ]|[+-]\d{2}:?\d{2}$/;

function asDate(value: Date | string): Date {
  return typeof value === "string" ? new Date(value) : value;
}

/**
 * ISO instants for tool output: always IST wall clock with an explicit +05:30.
 * Uses formatInTimeZone so the offset is Asia/Kolkata, not the host TZ.
 */
export function toIstIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const d = asDate(value);
  if (Number.isNaN(d.getTime())) return null;
  return formatInTimeZone(d, IST_TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

/**
 * Tools accept ISO datetimes only. A value with no offset is IST wall clock.
 */
export function parseToolDateTime(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("Pick a valid date and time.");
  if (HAS_OFFSET.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) throw new Error("Pick a valid date and time.");
    return d.toISOString();
  }
  const local = trimmed.includes("T") ? trimmed : trimmed.replace(" ", "T");
  const utc = fromZonedTime(local, IST_TIMEZONE);
  if (Number.isNaN(utc.getTime())) throw new Error("Pick a valid date and time.");
  return utc.toISOString();
}
