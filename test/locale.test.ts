import { afterEach, describe, expect, it } from 'vitest';
import { dayLabel, dayName, dayRange, setLocaleForTests } from '../src/ui/locale';

const now = new Date(2026, 10, 10, 9, 0); // Tue 10 Nov 2026

describe('dates as the computer writes them', () => {
  afterEach(() => setLocaleForTests('en-GB'));
  it('US region: month first, words in English', () => {
    setLocaleForTests('en-US');
    expect(dayLabel('2026-11-09', now)).toBe('Mon, Nov 9');
    expect(dayName('2026-11-10', now)).toBe('Today');
    expect(dayName('2026-11-09', now)).toBe('Yesterday');
    expect(dayName('2026-11-06', now)).toBe('Fri, Nov 6');
  });
  it('Slovak region: day first, words in Slovak', () => {
    setLocaleForTests('sk-SK');
    expect(dayName('2026-11-10', now)).toBe('Dnes');
    expect(dayName('2026-11-09', now)).toBe('Včera');
    expect(dayLabel('2026-11-06', now)).toBe('pi 6. 11.');
  });
  it('British region; the year only when it is not this year', () => {
    setLocaleForTests('en-GB');
    expect(dayLabel('2026-11-06', now)).toBe('Fri 6 Nov');
    expect(dayLabel('2025-12-30', now)).toBe('Tue, 30 Dec 2025');
    expect(dayRange('2026-11-03', '2026-11-16', now)).toMatch(/^3\s?[–-]\s?16 Nov$/);
    expect(dayRange('', '', now)).toBe(''); // no dates: no crash, no line
  });
});
