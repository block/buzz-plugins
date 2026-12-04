import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dateBounds,
  localScheduleTime,
  parseScheduleTime,
  scheduleError,
  schedulePresets,
  scheduleZoneLabel,
  timeOfDay,
} from "./schedule-time";

afterEach(() => vi.unstubAllEnvs());

describe("the schedule time controls", () => {
  it("accepts free-form 12- and 24-hour times and rejects invalid clocks", () => {
    expect(timeOfDay(" 12 AM ")).toBe("00:00");
    expect(timeOfDay("12:15pm")).toBe("12:15");
    expect(timeOfDay("9:05")).toBe("09:05");
    expect(timeOfDay("23:59")).toBe("23:59");
    for (const invalid of ["0 PM", "13 AM", "24:00", "9:60", "9:5", "later"])
      expect(timeOfDay(invalid)).toBeUndefined();
  });

  it("round-trips a local minute and rejects rolled dates and skipped DST minutes", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(parseScheduleTime("2026-02-30T12:00")).toBeNaN();
    expect(parseScheduleTime("2026-03-08T02:30")).toBeNaN();
    expect(localScheduleTime(parseScheduleTime("2026-03-08T03:30"))).toBe(
      "2026-03-08T03:30",
    );
    const repeated = parseScheduleTime("2026-11-01T01:30");
    expect(new Date(repeated).getTimezoneOffset()).toBe(240);
    expect(scheduleZoneLabel(repeated)).toMatch(/GMT-4/);
  });

  it("uses a future relay second and an inclusive 120-day limit", () => {
    vi.stubEnv("TZ", "America/New_York");
    const now = new Date(2026, 2, 7, 23, 45, 20, 250).getTime();
    const until = now + 120 * 86_400_000;
    expect(scheduleError(now + 749, now)).toMatch(/Choose a future time/);
    expect(scheduleError(now + 750, now)).toBeUndefined();
    expect(scheduleError(until, now)).toBeUndefined();
    expect(scheduleError(until + 1, now)).toMatch(/120 days/);
    expect(dateBounds(now)).toEqual({ min: "2026-03-07", max: "2026-07-06" });
  });

  it("uses local presets and omits Later today when its time crosses midnight", () => {
    vi.stubEnv("TZ", "America/New_York");
    const monday = new Date(2026, 10, 2, 8, 22).getTime();
    expect(schedulePresets(monday).map(({ time }) => localScheduleTime(time))).toEqual([
      "2026-11-02T12:00",
      "2026-11-03T09:00",
      "2026-11-09T09:00",
    ]);
    const night = new Date(2026, 10, 2, 22, 22).getTime();
    expect(schedulePresets(night).map(({ time }) => localScheduleTime(time))).toEqual([
      "2026-11-03T09:00",
      "2026-11-09T09:00",
    ]);
  });
});
