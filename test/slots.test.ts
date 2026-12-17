import { describe, expect, it } from 'vitest';
import { buildSlots } from '../src/day/slots';
import { Heartbeat, Meeting, Prompt } from '../src/types';

const t = (h: number, m: number) => new Date(2026, 9, 21, h, m).toISOString();
const prompt = (h: number, m: number, cwd = '/w/shop'): Prompt => ({ ts: t(h, m), session: 's1', cwd, text: `p ${h}:${m}` });
const meeting = (a: [number, number], b: [number, number], extra: Partial<Meeting> = {}): Meeting => ({
  id: `m${a[0]}`,
  start: t(...a),
  end: t(...b),
  summary: 'Meeting',
  attendees: [],
  personal: false,
  attended: true,
  ...extra,
});

describe('buildSlots — transcripts mode', () => {
  it('counts a slot with a typed prompt in full and drops personal paths', () => {
    const r = buildSlots({
      heartbeats: [],
      prompts: [prompt(8, 36), prompt(8, 40), prompt(9, 31, '/home/personal/kb')],
      meetings: [],
      personalPathPatterns: ['personal'],
      idleMinutes: 10,
    });
    expect(r.mode).toBe('transcripts');
    expect(r.slots.map((s) => [s.start, s.minutes])).toEqual([['08:30', 15]]);
    expect(r.slots[0].sessions[0].prompts).toHaveLength(2);
  });

  it('adds attended meetings, skips not-attended ones, flags work inside personal blocks', () => {
    const r = buildSlots({
      heartbeats: [],
      prompts: [prompt(11, 54), prompt(12, 20)],
      meetings: [
        meeting([11, 0], [12, 0]),
        meeting([13, 30], [14, 45], { attended: false }),
        meeting([12, 0], [13, 0], { personal: true, summary: 'Personal - Busy' }),
      ],
      personalPathPatterns: [],
      idleMinutes: 10,
    });
    const total = r.slots.reduce((a, s) => a + s.minutes, 0);
    expect(total).toBe(60 + 15); // meeting hour + the 12:15 prompt slot (11:45 slot overlaps the meeting)
    expect(r.slots.find((s) => s.start === '11:45')).toMatchObject({ meetingMinutes: 15, workMinutes: 15, minutes: 15 });
    expect(r.flags).toHaveLength(1);
  });
});

describe('buildSlots — focus mode', () => {
  it('counts focused minutes within the idle window after the last interaction', () => {
    const hb = (h: number, m: number, active: boolean, focused = true): Heartbeat => ({ ts: t(h, m), window: 'w1', focused, active });
    const beats = [hb(9, 0, true), ...Array.from({ length: 20 }, (_, i) => hb(9, i + 1, false)), hb(9, 25, true, false)];
    const r = buildSlots({ heartbeats: beats, prompts: [], meetings: [], personalPathPatterns: [], idleMinutes: 10 });
    expect(r.mode).toBe('focus');
    expect(r.slots.reduce((a, s) => a + s.workMinutes, 0)).toBe(11); // 9:00 active + 10 idle-tolerated minutes
  });
});
