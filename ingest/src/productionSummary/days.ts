/** The days of the week the report can be made on, Monday first, as they are written in the setting. */
export const WEEKDAY_CODES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type WeekdayCode = (typeof WEEKDAY_CODES)[number];

/** The setting's text for these days: the codes in week order, comma separated, no repeats ("Mon,Wed,Fri"). Anything that is not a day is ignored. */
export function formatDays(days: Iterable<string>): string {
  const set = new Set(days);
  return WEEKDAY_CODES.filter((d) => set.has(d)).join(',');
}

/** The days in the setting's text; null when the text holds something that is not a day (so a bad value is refused, never half read). */
export function parseDays(text: string): WeekdayCode[] | null {
  const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (parts.some((p) => !(WEEKDAY_CODES as readonly string[]).includes(p))) return null;
  return WEEKDAY_CODES.filter((d) => parts.includes(d));
}

/** Whether the report is made on a day of the week given as JavaScript's day number (0 Sunday to 6 Saturday). */
export function daySelected(days: readonly WeekdayCode[], jsWeekday: number): boolean {
  return days.includes(WEEKDAY_CODES[(jsWeekday + 6) % 7]!);
}

/** "HH:MM" as minutes since midnight, or null when it is not a time of day. */
export function parseTime(text: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
