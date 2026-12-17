import { describe, expect, it } from 'vitest';
import { calendarDue } from '../src/cache';

const T = new Date('2026-11-05T08:00:00Z').getTime();
const ago = (min: number) => new Date(T - min * 60_000).toISOString();
const R = 10 * 60_000;

describe('calendar reload (overnight loads, morning warning)', () => {
  it('loads when today has no meetings yet, even while away', () => expect(calendarDue(undefined, undefined, T, R)).toBe(true));
  it('waits for the refresh interval', () => expect(calendarDue(ago(5), ago(1), T, R)).toBe(false));
  it('reloads when due and the person was active within 30 minutes', () => expect(calendarDue(ago(11), ago(2), T, R)).toBe(true));
  it('does not reload through the night or while away', () => {
    expect(calendarDue(ago(11), ago(45), T, R)).toBe(false);
    expect(calendarDue(ago(11), undefined, T, R)).toBe(false);
  });
});
