import { describe, expect, it } from 'vitest';
import { periodByKey, PERIODS, ukToday } from './jobPeriods';

const r = (key: string, today: string) => periodByKey(key)!.range(today);

describe('job periods', () => {
  // Wednesday 9 December 2026
  const t = '2026-12-09';
  it('days', () => {
    expect(r('today', t)).toEqual({ from: t, to: t });
    expect(r('yesterday', t)).toEqual({ from: '2026-12-08', to: '2026-12-08' });
    expect(r('last7', t)).toEqual({ from: '2026-12-03', to: t });
    expect(r('last30', t)).toEqual({ from: '2026-11-10', to: t });
  });
  it('weeks run Monday to Sunday', () => {
    expect(r('this-week', t)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(r('last-week', t)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(r('this-week', '2026-12-13')).toEqual({ from: '2026-12-07', to: '2026-12-13' });   // a Sunday belongs to the week before it
    expect(r('last-week', '2026-12-07')).toEqual({ from: '2026-11-30', to: '2026-12-06' });   // a Monday starts a new week
  });
  it('months, across a year end and a leap year', () => {
    expect(r('this-month', t)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(r('last-month', t)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(r('last-month', '2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(r('last-month', '2028-03-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('years and quarters', () => {
    expect(r('this-year', t)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(r('last-year', t)).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(r('this-q1', t)).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(r('this-q2', t)).toEqual({ from: '2026-04-01', to: '2026-06-30' });
    expect(r('this-q3', t)).toEqual({ from: '2026-07-01', to: '2026-09-30' });
    expect(r('this-q4', t)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(r('last-q4', t)).toEqual({ from: '2025-10-01', to: '2025-12-31' });
    expect(periodByKey('this-q1')!.label).toBe('This year Q1');
  });
  it('has unique keys and every range starts on or before it ends', () => {
    expect(new Set(PERIODS.map((p) => p.key)).size).toBe(PERIODS.length);
    for (const p of PERIODS) { const x = p.range(t); expect(x.from <= x.to).toBe(true); }
  });
  it('knows the UK date: just after midnight in summer is already tomorrow there', () => {
    expect(ukToday(new Date('2026-06-30T23:30:00Z'))).toBe('2026-07-01');
    expect(ukToday(new Date('2026-12-09T23:30:00Z'))).toBe('2026-12-09');
  });
});
