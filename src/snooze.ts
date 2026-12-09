// Exact T3 Code snooze presets, custom snooze resolution, wake labels, and time formatting.

export const INDEFINITE_SNOOZE_MS = Date.parse("9999-12-31T23:59:59.000Z");

export type SnoozePresetSetting =
  | { readonly kind: "after"; readonly minutes: number }
  | {
      readonly kind: "at";
      readonly day: "today" | "tomorrow" | "monday";
      readonly time: string;
    };

export const DEFAULT_SNOOZE_PRESETS: readonly SnoozePresetSetting[] = [
  { kind: "after", minutes: 60 },
  { kind: "after", minutes: 180 },
  { kind: "at", day: "today", time: "18:00" },
  { kind: "at", day: "tomorrow", time: "09:00" },
  { kind: "at", day: "monday", time: "09:00" },
];

export interface SnoozePreset {
  readonly id: string;
  readonly label: string;
  readonly whenLabel: string;
  readonly snoozedUntil: number;
}

export type CustomSnoozeInput =
  | { readonly mode: "date"; readonly date: string; readonly time: string }
  | {
      readonly mode: "duration";
      readonly amount: string;
      readonly unit: "minutes" | "hours" | "days";
    };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let cachedTimeFormatter: Intl.DateTimeFormat | undefined;
function formatTimeOfDay(date: Date): string {
  cachedTimeFormatter ??= new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return cachedTimeFormatter.format(date);
}

function addLocalDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

function durationLabel(minutes: number): string {
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return days === 1 ? "In 1 day" : `In ${days} days`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "In 1 hour" : `In ${hours} hours`;
  }
  return minutes === 1 ? "In 1 minute" : `In ${minutes} minutes`;
}

function presetDaysAhead(
  setting: Extract<SnoozePresetSetting, { kind: "at" }>,
  now: Date,
): number {
  if (setting.day === "today") return 0;
  if (setting.day === "tomorrow") return 1;
  // Next Monday (at least 1 day ahead, or 7 if today is Monday)
  return (1 - now.getDay() + 7) % 7 || 7;
}

function presetLabel(setting: SnoozePresetSetting, daysAhead: number): string {
  if (setting.kind === "after") return durationLabel(setting.minutes);
  if (daysAhead === 0) {
    const hour = Number(setting.time.slice(0, 2));
    if (hour < 12) return "This morning";
    if (hour < 17) return "This afternoon";
    return "This evening";
  }
  if (daysAhead === 1) return "Tomorrow";
  return "Next week";
}

function presetId(setting: SnoozePresetSetting): string {
  return setting.kind === "after"
    ? `after:${setting.minutes}`
    : `at:${setting.day}:${setting.time}`;
}

export function isIndefiniteSnooze(snoozedUntil: number): boolean {
  return snoozedUntil >= INDEFINITE_SNOOZE_MS;
}

/**
 * Resolve T3's snooze menu presets: soonest first, one row per wake minute,
 * ending with Indefinitely.
 */
export function resolveSnoozePresets(
  now: Date = new Date(),
  settings: readonly SnoozePresetSetting[] = DEFAULT_SNOOZE_PRESETS,
): SnoozePreset[] {
  const resolved: SnoozePreset[] = [];
  for (const setting of settings) {
    let wake: Date;
    let daysAhead = 0;
    if (setting.kind === "after") {
      wake = new Date(now.getTime() + setting.minutes * MINUTE_MS);
    } else {
      daysAhead = presetDaysAhead(setting, now);
      wake = addLocalDays(now, daysAhead);
      const hour = Number(setting.time.slice(0, 2));
      const minute = Number(setting.time.slice(3, 5));
      wake.setHours(hour, minute, 0, 0);
      if (wake.getTime() <= now.getTime()) continue;
    }

    const label = presetLabel(setting, daysAhead);
    const labelNamesDay = setting.kind === "at" && !(daysAhead > 1 && setting.day === "monday");
    const time = formatTimeOfDay(wake);
    const whenLabel =
      labelNamesDay || wake.toDateString() === now.toDateString()
        ? time
        : `${wake.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;

    resolved.push({
      id: presetId(setting),
      label,
      whenLabel,
      snoozedUntil: wake.getTime(),
    });
  }

  const seenMinutes = new Set<number>();
  const deduped = resolved
    .sort((a, b) => Math.floor(a.snoozedUntil / MINUTE_MS) - Math.floor(b.snoozedUntil / MINUTE_MS))
    .filter((preset) => {
      const minute = Math.floor(preset.snoozedUntil / MINUTE_MS);
      if (seenMinutes.has(minute)) return false;
      seenMinutes.add(minute);
      return true;
    });

  deduped.push({
    id: "indefinite",
    label: "Indefinitely",
    whenLabel: "",
    snoozedUntil: INDEFINITE_SNOOZE_MS,
  });

  return deduped;
}

export function snoozeWakeLabel(snoozedUntil: number, nowMs: number): string {
  if (isIndefiniteSnooze(snoozedUntil)) return "∞";
  if (snoozedUntil <= nowMs) return "now";
  const minutes = Math.max(1, Math.floor(snoozedUntil / MINUTE_MS) - Math.floor(nowMs / MINUTE_MS));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.ceil(minutes / 60)}h`;
  return `${Math.ceil(minutes / (24 * 60))}d`;
}

export function localSnoozeDate(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function localSnoozeTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export function resolveCustomSnooze(input: CustomSnoozeInput, now: Date = new Date()): number | null {
  let wake: Date;
  if (input.mode === "duration") {
    const amount = Number(input.amount);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const unitMs =
      input.unit === "minutes" ? MINUTE_MS : input.unit === "hours" ? HOUR_MS : DAY_MS;
    wake = new Date(now.getTime() + amount * unitMs);
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) {
      return null;
    }
    wake = new Date(`${input.date}T${input.time}:00`);
    if (localSnoozeDate(wake) !== input.date || localSnoozeTime(wake) !== input.time) {
      return null;
    }
  }
  const ms = wake.getTime();
  return Number.isFinite(ms) && ms > now.getTime() ? Math.round(ms) : null;
}

/** Compact relative time matching T3 Code ("now", "4m", "2h", "3d", "2w", "3mo"). */
export function formatCompactRelativeTime(timestampMs: number, nowMs: number): string {
  const diff = Math.max(0, nowMs - timestampMs);
  if (diff < MINUTE_MS) return "now";
  const minutes = Math.floor(diff / MINUTE_MS);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return `${weeks}w`;
  const months = Math.floor(days / 30);
  return `${Math.max(1, months)}mo`;
}

/** Compact live duration for working threads ("12s", "2m", "1h 5m"). */
export function formatWorkingDuration(elapsedMs: number): string {
  const safe = Math.max(0, elapsedMs);
  const totalSeconds = Math.floor(safe / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}
