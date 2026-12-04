/** dd/mm/yyyy from an ISO date or timestamp ("2026-11-18" or "2026-11-18T09:30:00"), read as written (no time zone shift). Anything else is returned as it is. */
export function ukDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** dd/mm/yyyy hh:mm from an ISO timestamp. */
export function ukDateTime(iso: string): string {
  const t = /^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/.exec(iso);
  return t ? `${ukDate(iso)} ${t[1]}:${t[2]}` : ukDate(iso);
}

const UK_PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const ukParts = (at: Date): Record<string, string> => Object.fromEntries(UK_PARTS.formatToParts(at).map((p) => [p.type, p.value]));

/** Today's date in the UK as YYYY-MM-DD (the value of a date input). */
export function ukToday(now: Date = new Date()): string {
  const p = ukParts(now);
  return `${p['year']}-${p['month']}-${p['day']}`;
}

/** dd/mm/yyyy hh:mm in UK time from a UTC timestamp ("2026-07-01T23:30:00.000Z" is 02/07/2026 00:30). */
export function ukDateTimeFromUtc(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const p = ukParts(at);
  return `${p['day']}/${p['month']}/${p['year']} ${p['hour']}:${p['minute']}`;
}
