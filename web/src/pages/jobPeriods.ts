/** Ready-made periods for the date filter: each gives the first and last day (YYYY-MM-DD, both included). Weeks run Monday to Sunday. */
export interface Period { key: string; label: string; range: (today: string) => { from: string; to: string } }

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const utc = (s: string): Date => new Date(`${s}T00:00:00Z`);
const addDays = (s: string, n: number): string => { const d = utc(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const mondayOf = (s: string): string => addDays(s, -((utc(s).getUTCDay() + 6) % 7));
const monthStart = (y: number, m: number): string => ymd(new Date(Date.UTC(y, m, 1)));
const monthEnd = (y: number, m: number): string => ymd(new Date(Date.UTC(y, m + 1, 0)));
const parts = (s: string): { y: number; m: number } => ({ y: Number(s.slice(0, 4)), m: Number(s.slice(5, 7)) - 1 });

/** Today's date in the UK, as YYYY-MM-DD. */
export const ukToday = (now: Date = new Date()): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

const quarter = (year: 'this' | 'last', q: number): Period => ({
  key: `${year}-q${q}`, label: `${year === 'this' ? 'This year' : 'Last year'} Q${q}`,
  range: (t) => { const y = parts(t).y - (year === 'last' ? 1 : 0); return { from: monthStart(y, (q - 1) * 3), to: monthEnd(y, q * 3 - 1) }; },
});

export const PERIODS: Period[] = [
  { key: 'today', label: 'Today', range: (t) => ({ from: t, to: t }) },
  { key: 'yesterday', label: 'Yesterday', range: (t) => ({ from: addDays(t, -1), to: addDays(t, -1) }) },
  { key: 'last7', label: 'Last 7 days', range: (t) => ({ from: addDays(t, -6), to: t }) },
  { key: 'last30', label: 'Last 30 days', range: (t) => ({ from: addDays(t, -29), to: t }) },
  { key: 'this-week', label: 'This week', range: (t) => ({ from: mondayOf(t), to: addDays(mondayOf(t), 6) }) },
  { key: 'last-week', label: 'Last week', range: (t) => ({ from: addDays(mondayOf(t), -7), to: addDays(mondayOf(t), -1) }) },
  { key: 'this-month', label: 'This month', range: (t) => { const { y, m } = parts(t); return { from: monthStart(y, m), to: monthEnd(y, m) }; } },
  { key: 'last-month', label: 'Last month', range: (t) => { const { y, m } = parts(t); return { from: monthStart(y, m - 1), to: monthEnd(y, m - 1) }; } },
  { key: 'this-year', label: 'This year', range: (t) => { const { y } = parts(t); return { from: monthStart(y, 0), to: monthEnd(y, 11) }; } },
  { key: 'last-year', label: 'Last year', range: (t) => { const { y } = parts(t); return { from: monthStart(y - 1, 0), to: monthEnd(y - 1, 11) }; } },
  ...[1, 2, 3, 4].map((q) => quarter('this', q)),
  ...[1, 2, 3, 4].map((q) => quarter('last', q)),
];

export const periodByKey = (key: string): Period | undefined => PERIODS.find((p) => p.key === key);
