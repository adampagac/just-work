import { describe, expect, it } from 'vitest';
import { isTypedPrompt } from '../src/collect/transcripts';
import { consolidate } from '../src/day/consolidate';
import { Prompt } from '../src/types';

const t = (h: number, m: number) => new Date(2026, 9, 23, h, m).toISOString();
const prompt = (h: number, m: number, session = 's1', cwd = '/w/shop'): Prompt => ({ ts: t(h, m), session, cwd, text: `p ${h}:${m}` });
const base = { hand: [], discards: [], focus: [], heartbeats: [], meetings: [], assigns: {}, personalPathPatterns: ['personal'], idleMinutes: 10 };

describe('work typed from another device', () => {
  it('a typed prompt owns the writing time before it (3 min, not before the previous prompt), without any VS Code focus', () => {
    const c = consolidate({ ...base, prompts: [prompt(14, 0), prompt(14, 4), prompt(14, 30), prompt(14, 2, 'own', '/x/personal/kb')] });
    const s1 = c.units.find((u) => u.key === 'session:s1');
    expect(s1?.minutes).toBe(3 + 3 + 3); // 13:58–14:00, 14:02–14:04, 14:28–14:30 — Claude working after a prompt is not counted
    expect(c.units.some((u) => u.key === 'session:own')).toBe(false); // personal
    expect(c.totalMinutes).toBe(9);
  });

  it('focus and the hand timer still outrank prompt activity', () => {
    const c = consolidate({
      ...base,
      prompts: [prompt(9, 0)],
      focus: [{ key: 'editor:shop', title: 'Editor · shop', cwd: '/w/shop', from: t(9, 5), to: t(9, 8), running: false }],
    });
    expect(c.units.find((u) => u.key === 'session:s1')?.minutes).toBe(3); // 8:58–9:00
    expect(c.units.find((u) => u.key === 'editor:shop')?.minutes).toBe(3);
  });

  it('headless claude -p runs are not the person typing', () => {
    expect(isTypedPrompt({ type: 'user', entrypoint: 'sdk-cli', message: { content: 'Collect data for a timesheet' } })).toBe(false);
    expect(isTypedPrompt({ type: 'user', entrypoint: 'cli', message: { content: 'start t-478' } })).toBe(true);
  });
});

describe('timer started without a task', () => {
  it('fills only minutes nothing else explains, and is left to the split', () => {
    const c = consolidate({
      ...base,
      prompts: [prompt(10, 0)], // session owns its writing time 9:58–10:00
      hand: [{ from: t(10, 0), to: t(10, 30), task: { ref: 'unassigned', title: 'Task not chosen' }, source: 'manual' }],
    });
    expect(c.units.find((u) => u.key === 'session:s1')?.minutes).toBe(3);
    const u = c.units.find((x) => x.key === 'hand:unassigned');
    expect(u?.minutes).toBe(29); // 10:01–10:29: the 10:00 minute is the prompt's
    expect(u?.task).toBeUndefined();
    expect(c.totalMinutes).toBe(32);
  });
});

describe('Enter time without a task', () => {
  it('reaches Close day as an open item for the split, not as a fixed entry', async () => {
    const { readTimerDay } = await import('../src/day/close');
    const day = readTimerDay(
      [
        { ts: t(16, 0), type: 'manual', minutes: 45, note: 'call with the vendor' },
        { ts: t(16, 1), type: 'manual', issue: { id: 1, iid: 4, project: 'g/p', title: 'PM' }, minutes: 30, note: '' },
      ],
      '2026-10-23',
    );
    expect(day.openManual).toEqual([{ id: `manual:${t(16, 0)}`, minutes: 45, note: 'call with the vendor' }]);
    expect(day.manual.map((e) => e.issue.iid)).toEqual([4]);
  });
});

describe('Log full on a meeting', () => {
  it('books the whole calendar slot to the meeting, above sessions, with no overlap and no double count', () => {
    const mt = { id: 'm1', start: t(11, 0), end: t(12, 0), summary: 'Weekly', attendees: [], personal: false, attended: true };
    const prompts = [prompt(11, 10), prompt(11, 40)];
    const shared = consolidate({ ...base, meetings: [mt], prompts });
    const full = consolidate({ ...base, meetings: [mt], prompts, fullMeetings: ['m1'] });
    expect(shared.overlaps.length).toBeGreaterThan(0);
    expect(full.overlaps).toEqual([]);
    expect(full.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(60);
    expect(full.units.find((u) => u.key === 'session:s1')?.minutes ?? 0).toBe(0);
    expect(full.totalMinutes).toBe(60);
  });
});

describe('Close day without Claude', () => {
  it('keeps decided units and puts the rest on the first fallback, low, for the person to set', async () => {
    const { unitsWithoutClaude } = await import('../src/day/split');
    const pm = { id: 4, iid: 4, project: 'g/p', title: 'Project management' };
    const t478 = { id: 9, iid: 552, project: 'g/p', title: 't-478' };
    const u = (key: string, kind: any, minutes: number, task?: any) => ({ key, kind, title: key, minutes, task, notes: [], prompts: [], files: [], hints: [] });
    const e = unitsWithoutClaude(
      [u('hand:x', 'hand', 30, { ref: 'g/p#552', title: 't-478', issue: t478 }), u('session:a', 'session', 45), u('meeting:m', 'meeting', 60), u('session:z', 'session', 0)],
      [pm, t478],
      [{ ref: 'g/p#4', purpose: 'pm' }],
    );
    expect(e.map((x) => [x.issue.iid, x.minutes, x.confidence, x.kind])).toEqual([
      [552, 30, 'high', 'work'],
      [4, 45, 'low', 'work'],
      [4, 60, 'low', 'meeting'],
    ]);
  });
});

describe('Not attending wins over ▶ Start', () => {
  it('a Start timer on a meeting marked not attended gives the meeting nothing', () => {
    const mt = { id: 'm2', start: t(15, 0), end: t(15, 30), summary: 'Test meet', attendees: [], personal: false, attended: false };
    const c = consolidate({
      ...base,
      meetings: [mt],
      prompts: [],
      hand: [{ from: t(15, 0), to: t(15, 45), task: { ref: 'meeting:m2', title: 'Test meet', meetingId: 'm2' }, source: 'meeting' }],
    });
    expect(c.units.find((u) => u.key === 'meeting:m2')?.minutes ?? 0).toBe(0);
  });
});

describe('focus needs the person at this machine', () => {
  it('a session in focus counts only within idleMinutes of real input', () => {
    const hb = (h: number, m: number, active: boolean) => ({ ts: t(h, m), window: 'w', focused: true, active });
    const heartbeats = [hb(16, 0, true), ...Array.from({ length: 40 }, (_, i) => hb(16, i + 1, false))];
    const c = consolidate({
      ...base,
      prompts: [],
      heartbeats,
      focus: [{ key: 'session:s1', title: 'chat', cwd: '/w/shop', from: t(16, 0), to: t(16, 40), running: false }],
    });
    expect(c.units.find((u) => u.key === 'session:s1')?.minutes).toBe(11); // 16:00 input + 10 idle minutes, not 40
  });
});

describe('meetings started by the trigger', () => {
  const mt = (id: string, a: [number, number], b: [number, number], attendees: string[] = []) => ({ id, start: t(...a), end: t(...b), summary: id, attendees, personal: false, attended: true });
  it('cover only their calendar slot; a running trigger timer does not fill the gap to the next meeting', () => {
    const c = consolidate({
      ...base,
      prompts: [],
      meetings: [mt('m1', [9, 0], [10, 0])],
      hand: [{ from: t(9, 0), to: t(10, 30), task: { ref: 'meeting:m1', title: 'm1', meetingId: 'm1', autoStarted: true }, source: 'meeting' }],
    });
    expect(c.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(60);
    expect(c.totalMinutes).toBe(60);
  });
  it('▶ Start by the person still counts the overrun', () => {
    const c = consolidate({
      ...base,
      prompts: [],
      meetings: [mt('m1', [9, 0], [10, 0])],
      hand: [{ from: t(9, 0), to: t(10, 20), task: { ref: 'meeting:m1', title: 'm1', meetingId: 'm1' }, source: 'meeting' }],
    });
    expect(c.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(80);
  });
  it('overlapping meetings: the one with attendees gets the time', () => {
    const c = consolidate({ ...base, prompts: [], meetings: [mt('link', [10, 30], [12, 0]), mt('komisia', [10, 30], [12, 0], ['a@x', 'b@y'])] });
    expect(c.units.find((u) => u.key === 'meeting:komisia')?.minutes).toBe(90);
    expect(c.units.find((u) => u.key === 'meeting:link')?.minutes ?? 0).toBe(0);
  });
});

describe('meeting key', () => {
  it('is the same for the same meeting across loads, whatever ID Claude copied, and differs between meetings', async () => {
    const { meetingKey } = await import('../src/collect/remote');
    const a = meetingKey('2026-10-26T10:30:00+01:00', 'Steering committee with Acme');
    expect(meetingKey('2026-10-26T09:30:00Z', 'Steering committee with Acme ')).toBe(a); // same instant, other offset, trailing space
    expect(meetingKey('2026-10-26T13:00:00+01:00', 'Pricing calculator demo')).not.toBe(a);
    expect(meetingKey('2026-10-26T10:30:00+01:00', 'google meet')).not.toBe(a);
  });
});
