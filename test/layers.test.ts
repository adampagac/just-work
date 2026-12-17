import { describe, expect, it } from 'vitest';
import { consolidate, ConsolidateInput } from '../src/day/consolidate';
import { decidedMinutes, normalizeUnits, UnitsSplitInput } from '../src/day/split';
import { cwdMatches, sessionForPid } from '../src/focus/bind';
import { FocusEvent, focusIntervals, isClaudeTerminal, titleFromTerminal } from '../src/focus/log';
import { Issue, Meeting } from '../src/types';

const t = (h: number, m: number) => new Date(2026, 9, 23, h, m).toISOString();
const issue = (iid: number): Issue => ({ id: iid, iid, project: 'g/p', title: `Task ${iid}` });

describe('terminal names (real ones seen on 2026-10-23)', () => {
  it('recognises Claude terminals and their session titles', () => {
    expect(isClaudeTerminal('✳ experiment')).toBe(true);
    expect(isClaudeTerminal('◑ ux-gaps-2')).toBe(true);
    expect(isClaudeTerminal('claude.exe')).toBe(true);
    expect(isClaudeTerminal('zsh')).toBe(false);
    expect(titleFromTerminal('✳ Café vendor shortlist')).toBe('Café vendor shortlist');
    expect(titleFromTerminal('claude.exe')).toBeUndefined();
    expect(titleFromTerminal('✳ Claude Code')).toBeUndefined(); // Claude's default title, not a /rename
  });
  it('binds only matching folders and ignores stale process ids', () => {
    expect(cwdMatches('/a/b', '/a/b/')).toBe(true);
    expect(cwdMatches('/a/b', '/a/c')).toBe(false);
    expect(cwdMatches(undefined, '/a/c')).toBe(true);
    const b = { byPid: { '42': { session: 's1', at: new Date(Date.now() - 3 * 86_400_000).toISOString() }, '7': { session: 's2', at: new Date().toISOString() } }, byTitle: {} };
    expect(sessionForPid(b, 42)).toBeUndefined();
    expect(sessionForPid(b, 7)).toBe('s2');
  });
});

describe('focusIntervals', () => {
  it('merges repeats, closes on change and on null, keeps the last one open', () => {
    const ev: FocusEvent[] = [
      { ts: t(9, 0), type: 'focus', key: 'session:a', title: 'A' },
      { ts: t(9, 10), type: 'focus', key: 'session:a', title: 'A' },
      { ts: t(9, 11), type: 'prompt', key: 'session:a', text: 'x' },
      { ts: t(9, 20), type: 'focus', key: 'editor:shop', title: 'Editor · shop' },
      { ts: t(9, 30), type: 'focus', key: null },
      { ts: t(9, 40), type: 'focus', key: 'session:b', title: 'B' },
    ];
    expect(focusIntervals(ev, t(10, 0)).map((i) => [i.key, i.from, i.to, i.running])).toEqual([
      ['session:a', t(9, 0), t(9, 20), false],
      ['editor:shop', t(9, 20), t(9, 30), false],
      ['session:b', t(9, 40), t(10, 0), true],
    ]);
  });
});

describe('consolidate', () => {
  const meeting: Meeting = { id: 'm1', start: t(11, 0), end: t(12, 0), summary: 'Standup', attendees: [], personal: false, attended: true };
  const base: ConsolidateInput = {
    hand: [{ from: t(9, 0), to: t(9, 30), task: { ref: 'g/p#1', title: 'Task 1', issue: issue(1) }, source: 'manual', note: 'review' }],
    discards: [{ from: t(10, 50), to: t(11, 0) }],
    focus: [
      { key: 'session:a', title: 'A', cwd: '/w', from: t(9, 0), to: t(10, 0), running: false },
      { key: 'session:b', title: 'B', cwd: '/home/personal', from: t(10, 0), to: t(10, 30), running: false },
      { key: 'editor:shop', title: 'Editor · shop', cwd: '/w', from: t(10, 30), to: t(11, 30), running: false },
    ],
    heartbeats: [],
    meetings: [meeting],
    prompts: [{ ts: t(9, 40), session: 'a', cwd: '/w', text: 'fix the export script' }],
    assigns: { 'editor:shop': { ref: 'g/p#2', title: 'Task 2', issue: issue(2) } },
    personalPathPatterns: ['personal'],
    idleMinutes: 10,
  };

  it('hand beats focus, cut-outs and personal folders own nothing, a meeting outranks mere focus', () => {
    const c = consolidate(base);
    const by = Object.fromEntries(c.units.map((u) => [u.key, u.minutes]));
    expect(by['hand:g/p#1']).toBe(30); // 9:00–9:30 although session A was in focus
    expect(by['session:a']).toBe(30); // 9:30–10:00
    expect(by['session:b']).toBeUndefined(); // personal folder
    // 1.12.2: focus without a typed prompt inside an attended meeting is the meeting.
    expect(by['editor:shop']).toBe(20); // 10:30–10:50, cut 10:50–11:00; its 11:00–11:30 focus fell inside m1
    expect(by['meeting:m1']).toBe(60); // 11:00–12:00
    expect(c.overlaps).toEqual([]);
    expect(c.units.find((u) => u.key === 'session:a')?.prompts).toEqual(['fix the export script']);
    expect(c.units.find((u) => u.key === 'editor:shop')?.task?.ref).toBe('g/p#2');
  });

  it('never counts a minute twice: owned minutes add up to the union of all minutes', () => {
    const c = consolidate(base);
    const owned = c.units.reduce((a, u) => a + u.minutes, 0);
    // union: 9:00–10:00 (60) + 10:30–10:50 (20) + 11:00–12:00 (60); 10:00–10:30 personal, 10:50–11:00 cut
    expect(owned).toBe(140);
    expect(c.totalMinutes).toBe(140);
  });

  it('splits units: fixed ones stay as entered, Claude decides the rest and the overlap, total stays the union', () => {
    const c = consolidate(base);
    const inp: UnitsSplitInput = { date: '2026-10-23', units: c.units, overlaps: c.overlaps, meetings: [meeting], issues: [issue(1), issue(2), issue(3)], fallbacks: [], precedents: [], selfEmail: '' };
    // decided: session:a 30 + meeting:m1 60 (the fixed editor unit has no overlap since 1.12.2)
    expect(decidedMinutes(c.units, c.overlaps)).toBe(90);
    const entries = normalizeUnits(
      [
        { unit: 'session:a', issue: 'g/p#3', minutes: 30, kind: 'work', confidence: 'medium', reason: '', summary: '' },
        { unit: 'meeting:m1', issue: 'g/p#3', minutes: 50, kind: 'meeting', meeting: 'm1', confidence: 'low', reason: '', summary: '' },
        { unit: 'editor:shop', issue: 'g/p#2', minutes: 10, kind: 'work', confidence: 'high', reason: '', summary: '' },
        { unit: 'session:a', issue: 'nope#1', minutes: 5, kind: 'work', confidence: 'high', reason: '', summary: '' },
      ],
      inp,
    );
    const fixed = entries.filter((e) => e.key.startsWith('fixed'));
    expect(fixed.map((e) => [e.issue.iid, e.minutes, e.confidence]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual([
      [1, 30, 'high'],
      [2, 20, 'high'], // editor 20 (its in-meeting focus went to the meeting)
    ]);
    expect(entries.reduce((a, e) => a + e.minutes, 0)).toBeCloseTo(140);
    expect(entries.find((e) => e.reason === '' && e.minutes === 10)?.confidence).toBe('medium'); // an unknown issue downgrades "high"
  });
});

describe('Sessions today names (2026-10-27)', () => {
  const none: ConsolidateInput = { hand: [], discards: [], focus: [], heartbeats: [], meetings: [], prompts: [], assigns: {}, personalPathPatterns: [], idleMinutes: 5 };
  it('a /rename name beats the first prompt and the focus title', () => {
    const c = consolidate({
      ...none,
      focus: [
        { key: 'session:a', title: 'why is link not clickable', cwd: '/w', from: t(9, 0), to: t(9, 20), running: false },
        { key: 'session:b', title: 'Claude Code', cwd: '/w', from: t(9, 20), to: t(9, 30), running: false },
      ],
      prompts: [
        { ts: t(9, 5), session: 'a', cwd: '/w', text: 'why is link not clickable' },
        { ts: t(9, 15), session: 'a', cwd: '/w', text: 'steering committee', title: 'mm' },
        { ts: t(9, 25), session: 'b', cwd: '/w', text: 'merge our MRs' },
      ],
    });
    const title = (k: string) => c.units.find((u) => u.key === k)?.title;
    expect(title('session:a')).toBe('mm');
    expect(title('session:b')).toBe('merge our MRs');
  });
  it('heartbeats named after the workspace file count as the same editor unit', () => {
    const hb = (m: number) => ({ ts: t(10, m), window: 'w', workspace: 'shop (Workspace)', focused: true, active: true });
    const c = consolidate({
      ...none,
      focus: [{ key: 'editor:shop', title: 'Editor · shop', cwd: '/w', from: t(10, 0), to: t(10, 5), running: false }],
      heartbeats: [0, 1, 2, 3, 4, 6, 7].map(hb),
    });
    expect(c.units.filter((u) => u.kind === 'editor').map((u) => u.key)).toEqual(['editor:shop']);
  });
});
