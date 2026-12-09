import assert from "node:assert/strict";
import test from "node:test";
import {
  formatCompactRelativeTime,
  formatWorkingDuration,
  INDEFINITE_SNOOZE_MS,
  resolveCustomSnooze,
  resolveSnoozePresets,
  snoozeWakeLabel,
} from "./snooze.ts";

test("resolveSnoozePresets returns soonest-first options ending with Indefinitely", () => {
  const now = new Date("2026-12-09T10:00:00");
  const presets = resolveSnoozePresets(now);
  assert.ok(presets.length >= 4);
  assert.equal(presets[0]?.label, "In 1 hour");
  assert.equal(presets[presets.length - 1]?.id, "indefinite");
  assert.equal(presets[presets.length - 1]?.snoozedUntil, INDEFINITE_SNOOZE_MS);

  for (let i = 1; i < presets.length; i += 1) {
    assert.ok(presets[i]!.snoozedUntil >= presets[i - 1]!.snoozedUntil);
  }
});

test("snoozeWakeLabel formats minutes, hours, days, and indefinite", () => {
  const now = 1_700_000_000_000;
  assert.equal(snoozeWakeLabel(INDEFINITE_SNOOZE_MS, now), "∞");
  assert.equal(snoozeWakeLabel(now + 25 * 60_000, now), "25m");
  assert.equal(snoozeWakeLabel(now + 3 * 60 * 60_000, now), "3h");
  assert.equal(snoozeWakeLabel(now + 2 * 24 * 60 * 60_000, now), "2d");
});

test("resolveCustomSnooze validates duration and date/time inputs", () => {
  const now = new Date("2026-12-09T10:00:00");
  const dur = resolveCustomSnooze({ mode: "duration", amount: "45", unit: "minutes" }, now);
  assert.equal(dur, now.getTime() + 45 * 60_000);

  const invalidDur = resolveCustomSnooze({ mode: "duration", amount: "-5", unit: "hours" }, now);
  assert.equal(invalidDur, null);

  const futureDate = resolveCustomSnooze(
    { mode: "date", date: "2026-12-10", time: "14:30" },
    now,
  );
  assert.ok(futureDate !== null && futureDate > now.getTime());

  const pastDate = resolveCustomSnooze(
    { mode: "date", date: "2026-12-08", time: "09:00" },
    now,
  );
  assert.equal(pastDate, null);
});

test("compact time and working duration formatters match T3 Code", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatCompactRelativeTime(now - 20_000, now), "now");
  assert.equal(formatCompactRelativeTime(now - 5 * 60_000, now), "5m");
  assert.equal(formatCompactRelativeTime(now - 3 * 3_600_000, now), "3h");
  assert.equal(formatWorkingDuration(24_000), "24s");
  assert.equal(formatWorkingDuration(90_000), "1m");
  assert.equal(formatWorkingDuration(3_900_000), "1h 5m");
});
