import { formatIST } from "@/lib/timezone";

/** 22:00–08:00 IST: send nothing. 08:00 inclusive is awake. */
export function isQuietHours(now: Date = new Date()): boolean {
  const hour = Number(formatIST(now, "H"));
  if (!Number.isFinite(hour)) return false;
  return hour >= 22 || hour < 8;
}
