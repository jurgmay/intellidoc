import { describe, expect, it } from 'vitest';
import { ukDate, ukDateTime, ukToday, ukDateTimeFromUtc } from './dates';

describe('ukDate', () => {
  it('writes day, month, year', () => {
    expect(ukDate('2026-11-18')).toBe('18/11/2026');
    expect(ukDate('2026-01-05T09:30:00')).toBe('05/01/2026');
    expect(ukDate('2026-11-18T23:59:59.000Z')).toBe('18/11/2026'); // not moved to another day
  });
  it('leaves anything else alone', () => { expect(ukDate('')).toBe(''); expect(ukDate('soon')).toBe('soon'); });
  it('adds the time', () => {
    expect(ukDateTime('2026-11-18T09:31:00')).toBe('18/11/2026 09:31');
    expect(ukDateTime('2026-11-18')).toBe('18/11/2026');
  });
});

describe('ukToday and ukDateTimeFromUtc', () => {
  it('give the UK day, in winter and in summer', () => {
    expect(ukToday(new Date('2026-12-04T16:30:00Z'))).toBe('2026-12-04');
    expect(ukToday(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-02');   // 00:30 in British Summer Time
    expect(ukToday(new Date('2026-07-01T22:59:00Z'))).toBe('2026-07-01');
  });
  it('writes a UTC timestamp as UK time', () => {
    expect(ukDateTimeFromUtc('2026-07-01T23:30:00.000Z')).toBe('02/07/2026 00:30');
    expect(ukDateTimeFromUtc('2026-12-04T17:00:12.000Z')).toBe('04/12/2026 17:00');
    expect(ukDateTimeFromUtc('not a date')).toBe('not a date');
  });
});
