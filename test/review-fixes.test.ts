import { describe, expect, it } from 'vitest';
import { consolidate, ConsolidateInput } from '../src/day/consolidate';
import { FocusInterval } from '../src/focus/log';
import { commentWorthy, noCommentReason } from '../src/push/notes';
import { unitEdits } from '../src/timer/log';
import { Heartbeat, Issue, Meeting } from '../src/types';
import { dayTotalMinutes } from '../src/ui/dayTotal';

const t = (h: number, m: number) => new Date(2026, 9, 23, h, m).toISOString();
const A = { ref: 'g/p#1', title: 'Task 1', issue: { id: 1, iid: 1, project: 'g/p', title: 'Task 1' } };
const focus = (key: string, a: [number, number], b: [number, number], cwd = '/w/shop'): FocusInterval => ({
  key,
  title: key,
  cwd,
  from: t(...a),
  to: t(...b),
  running: false,
});
const hb = (h: number, m: number, o: Partial<Heartbeat> = {}): Heartbeat => ({ ts: t(h, m), window: 'w', workspace: 'ws', focused: true, active: true, ...o });
const base = (o: Partial<ConsolidateInput>): ConsolidateInput => ({
  hand: [],
  discards: [],
  focus: [],
  heartbeats: [],
  meetings: [],
  prompts: [],
  assigns: {},
  personalPathPatterns: [],
  idleMinutes: 10,
  ...o,
});
const meeting = (id: string, a: [number, number], b: [number, number]): Meeting => ({ id, start: t(...a), end: t(...b), summary: id, attendees: [], personal: false, attended: true });

describe('2 · personal folders own nothing in any layer', () => {
  it('a personal session does not fall through to window presence', () => {
    const beats = Array.from({ length: 30 }, (_, i) => hb(9, i, { folder: '/Users/x/github/me/personal/kb' }));
    const c = consolidate(
      base({ focus: [focus('session:p', [9, 0], [9, 30], '/Users/x/github/me/personal/kb')], heartbeats: beats, personalPathPatterns: ['github/me/personal'] }),
    );
    expect(c.totalMinutes).toBe(0);
  });
  it('presence in a personal window is not work, presence in a work window is', () => {
    const beats = [...Array.from({ length: 10 }, (_, i) => hb(9, i, { folder: '/p/github/me/personal' })), ...Array.from({ length: 10 }, (_, i) => hb(10, i, { folder: '/w/shop' }))];
    const c = consolidate(base({ heartbeats: beats, personalPathPatterns: ['github/me/personal'] }));
    expect(c.totalMinutes).toBe(10);
  });
});

describe('3 · only a manual timer owns minutes; automatic starts are hints', () => {
  it('an auto-started/resumed timer does not override the session in focus', () => {
    const c = consolidate(
      base({
        focus: [focus('session:b', [9, 0], [10, 0])],
        hand: [
          { from: t(9, 0), to: t(9, 30), task: A, source: 'auto' },
          { from: t(9, 30), to: t(10, 0), task: A, source: 'manual' },
        ],
      }),
    );
    const s = c.units.find((u) => u.key === 'session:b')!;
    expect(s.minutes).toBe(30);
    expect(s.hints).toEqual([{ task: 'g/p#1', title: 'Task 1', minutes: 30 }]);
    expect(c.units.find((u) => u.key === 'hand:g/p#1')!.minutes).toBe(30);
    expect(c.totalMinutes).toBe(60);
  });
});

describe('4 · headline total = what Close day counts', () => {
  it('measured union plus manual and prep', () => {
    const c = consolidate(base({ focus: [focus('session:a', [9, 0], [10, 0])], meetings: [meeting('m', [9, 30], [10, 30])] }));
    expect(c.totalMinutes).toBe(90);
    expect(dayTotalMinutes(c, 30, 15)).toBe(135);
  });
});

describe('5 · editing a session', () => {
  it('a shorter duration gives up the latest minutes; the note reaches the unit', () => {
    const edits = unitEdits([
      { ts: t(12, 0), type: 'unitEdit', key: 'session:a', minutes: 50 },
      { ts: t(12, 1), type: 'unitEdit', key: 'session:a', minutes: 40, note: 'review of the MR' },
    ]);
    expect(edits['session:a']).toEqual({ minutes: 40, note: 'review of the MR' });
    const c = consolidate(base({ focus: [focus('session:a', [9, 0], [10, 0])], unitEdits: edits }));
    const u = c.units.find((x) => x.key === 'session:a')!;
    expect(u.minutes).toBe(40);
    expect(u.notes).toEqual(['review of the MR']);
    expect(c.totalMinutes).toBe(40);
  });
});

describe('7 · Track extends a meeting past its calendar slot', () => {
  it('overrun minutes belong to the meeting; inside the slot unchanged', () => {
    const c = consolidate(
      base({
        meetings: [meeting('m', [11, 0], [12, 0])],
        hand: [{ from: t(11, 0), to: t(12, 20), task: { ref: 'meeting:m', title: 'm', meetingId: 'm' }, source: 'meeting' }],
      }),
    );
    expect(c.units.find((u) => u.key === 'meeting:m')!.minutes).toBe(80);
    expect(c.totalMinutes).toBe(80);
    expect(c.overlaps).toEqual([]);
  });
});

describe('8 · GitLab comments only where they inform', () => {
  const i = (iid: number): Issue => ({ id: iid, iid, project: 'g/p', title: `I${iid}` });
  it('skips fallback issues and meeting/prep-only time', () => {
    expect(commentWorthy(i(4), [{ kind: 'work' }], ['g/p#4'])).toBe(false);
    expect(commentWorthy(i(5), [{ kind: 'meeting' }, { kind: 'prep' }], [])).toBe(false);
    expect(commentWorthy(i(5), [{ kind: 'meeting' }, { kind: 'work' }], [])).toBe(true);
  });
  it('names why a task gets no comment, the same rule the push applies', () => {
    const none = new Set<string>();
    expect(noCommentReason(i(5), [{ kind: 'work' }], [], none)).toBeUndefined();
    expect(noCommentReason(i(5), [], [], none)).toBe('nothing pushed');
    expect(noCommentReason(i(4), [{ kind: 'work' }], ['g/p#4'], none)).toBe('catch-all task');
    expect(noCommentReason(i(5), [{ kind: 'meeting' }, { kind: 'prep' }], [], none)).toBe('meetings and prep only');
    expect(noCommentReason(i(5), [{ kind: 'work' }], [], new Set(['g/p#5']))).toBe('commented at an earlier push today');
  });
});
