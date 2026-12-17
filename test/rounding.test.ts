import { describe, expect, it } from 'vitest';
import { allocate } from '../src/day/rounding';

describe('allocate', () => {
  it('reproduces the a reference allocation (5:48 → 5:45)', () => {
    expect(allocate([60, 70, 53, 45, 75, 30, 15])).toEqual([60, 75, 45, 45, 75, 30, 15]);
  });

  it('keeps the rounded total even when every entry is small', () => {
    const r = allocate([7, 7, 7, 7, 7, 7]);
    expect(r.reduce((a, b) => a + b, 0)).toBe(45);
  });

  it('returns zeros for an empty day', () => {
    expect(allocate([0, 0])).toEqual([0, 0]);
  });
});

describe('parseDuration (Harvest style)', () => {
  it('reads h:mm, decimal hours and minutes', async () => {
    const { parseDuration } = await import('../src/time');
    expect(parseDuration('1:30')).toBe(5400);
    expect(parseDuration('0:05')).toBe(300);
    expect(parseDuration('1.5')).toBe(5400);
    expect(parseDuration('0,25')).toBe(900);
    expect(parseDuration('45m')).toBe(2700);
    expect(parseDuration('abc')).toBeUndefined();
  });
});

describe('rounded with a duration set in the review', () => {
  it('keeps the typed duration exactly and rounds only the measured entries', async () => {
    const { rounded } = await import('../src/day/close');
    const issue = { id: 1, iid: 1, project: 'g/p', title: 'X' };
    const e = (key: string, minutes: number, fixed = false) => ({ key, issue, minutes, confidence: 'medium' as const, kind: 'work' as const, reason: '', summary: '', fixed });
    const r = rounded([e('a', 52), e('b', 38), e('c', 20, true)]);
    expect([r.get('a'), r.get('b'), r.get('c')]).toEqual([45, 45, 20]);
  });
});
