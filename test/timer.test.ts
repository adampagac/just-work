import { describe, expect, it } from 'vitest';
import { issueFromBranch, projectFromRemote } from '../src/integrations/branchTask';
import { attachPreps, readTimerDay } from '../src/day/close';
import { buildSlots } from '../src/day/slots';
import { cutSeconds, intervals, manualEntries, meetingTrackStart, TimerEvent } from '../src/timer/log';
import { canAutoStart, initialState, reduce, TaskRef } from '../src/timer/state';
import { Entry, Issue } from '../src/types';

const t = (h: number, m: number) => new Date(2026, 9, 22, h, m).toISOString();
const A: TaskRef = { ref: 'g/p#1', title: 'Task A' };
const B: TaskRef = { ref: 'g/p#2', title: 'Task B' };
const M: TaskRef = { ref: 'meeting:x', title: 'Standup', meetingId: 'x' };

describe('timer reducer', () => {
  it('a trigger may start a task over a manual pause', () => {
    let s = reduce(initialState, { type: 'start', at: t(9, 0), task: A, source: 'manual' });
    s = reduce(s, { type: 'pause', at: t(9, 30), manual: true });
    expect(canAutoStart(s, B)).toBe(true);
    expect(reduce(s, { type: 'start', at: t(9, 40), task: M, source: 'meeting' }).status).toBe('running');
    const r = reduce(s, { type: 'resume', at: t(9, 45), source: 'auto' });
    expect(r).toMatchObject({ status: 'running', source: 'auto', task: A });
  });

  it('a meeting remembers the task it interrupted', () => {
    let s = reduce(initialState, { type: 'start', at: t(10, 0), task: A, source: 'manual' });
    s = reduce(s, { type: 'start', at: t(11, 0), task: M, source: 'meeting' });
    expect(s.previous).toEqual({ task: A, source: 'manual' });
  });

  it('starting the running task again changes nothing', () => {
    const s = reduce(initialState, { type: 'start', at: t(10, 0), task: A, source: 'manual' });
    expect(reduce(s, { type: 'start', at: t(10, 5), task: A, source: 'auto' })).toBe(s);
  });
});

describe('timer log', () => {
  const events: TimerEvent[] = [
    { ts: t(9, 0), type: 'start', task: A, source: 'manual' },
    { ts: t(10, 0), type: 'start', task: B, source: 'auto' },
    { ts: t(10, 30), type: 'pause', manual: true },
    { ts: t(10, 45), type: 'resume' },
    { ts: t(11, 0), type: 'stop' },
    { ts: t(11, 5), type: 'discard', from: t(9, 20), to: t(9, 40) },
    { ts: t(11, 6), type: 'prep', meetingId: 'x', meetingTitle: 'Standup', minutes: 30 },
    { ts: t(11, 7), type: 'not-attending', meetingId: 'y' },
  ];

  it('turns events into running intervals', () => {
    const iv = intervals(events, t(23, 0));
    expect(iv.map((i) => [i.task.ref, i.from, i.to, i.source])).toEqual([
      ['g/p#1', t(9, 0), t(10, 0), 'manual'],
      ['g/p#2', t(10, 0), t(10, 30), 'auto'],
      ['g/p#2', t(10, 45), t(11, 0), 'manual'],
    ]);
  });

  it('manual timer minutes count as work, discarded idle does not', () => {
    const day = readTimerDay(events, '2026-10-22');
    expect(day.preps).toHaveLength(1);
    expect([...day.notAttending]).toEqual(['y']);
    const prompt = { ts: t(10, 5), session: 's', cwd: '/w', text: 'x' };
    const r = buildSlots({ heartbeats: [], prompts: [prompt], meetings: [], personalPathPatterns: [], idleMinutes: 10, timer: day.signal });
    const work = r.slots.reduce((a, s) => a + s.workMinutes, 0);
    // 9:00–10:00 manual minus 20 discarded, 10:00 slot from the prompt, 10:45–11:00 resumed (manual).
    // The auto-started 10:15–10:30 has no other evidence, so it adds nothing: an auto start is a hint only.
    expect(work).toBe(60 - 20 + 15 + 15);
    expect(r.slots.find((s) => s.start === '10:15')).toBeUndefined();
    expect(r.slots.find((s) => s.start === '10:00')).toMatchObject({ timerTask: 'g/p#2', timerSource: 'auto' });
  });
});

describe('prep', () => {
  const issue = (iid: number): Issue => ({ id: iid, iid, project: 'g/p', title: `I${iid}` });
  it('goes to the issue of its meeting entry, else to the first fallback (low)', () => {
    const entries: Entry[] = [{ key: 'm', issue: issue(5), minutes: 60, confidence: 'medium', kind: 'meeting', meetingId: 'x', reason: '', summary: '' }];
    const out = attachPreps(
      [
        { meetingId: 'x', meetingTitle: 'Standup', minutes: 30 },
        { meetingId: 'z', meetingTitle: 'Other', minutes: 15 },
      ],
      entries,
      [issue(5), issue(4)],
      [{ ref: 'g/p#4', purpose: 'pm' }],
    );
    expect(out.map((e) => [e.issue.iid, e.minutes, e.confidence, e.kind])).toEqual([
      [5, 30, 'medium', 'prep'],
      [4, 15, 'low', 'prep'],
    ]);
  });
});

describe('branch trigger', () => {
  const issues: Issue[] = [
    { id: 1, iid: 552, project: 'acme/projects/portal/docs', title: 't-478 — Check the résumé download' },
    { id: 2, iid: 12, project: 'acme/other', title: 'Other' },
  ];
  it('reads the project from ssh and https remotes', () => {
    expect(projectFromRemote('git@gitlab.com:acme/x/y.git')).toBe('acme/x/y');
    expect(projectFromRemote('ssh://git@gitlab.com/acme/x/y.git')).toBe('acme/x/y');
    expect(projectFromRemote('https://gitlab.com/acme/x/y')).toBe('acme/x/y');
  });
  it('finds the issue by task number or iid', () => {
    expect(issueFromBranch('feature/t-478-export', undefined, issues)?.id).toBe(1);
    expect(issueFromBranch('552-export', 'acme/projects/portal/docs', issues)?.id).toBe(1);
    expect(issueFromBranch('main', undefined, issues)).toBeUndefined();
  });
});

describe('time entry edits', () => {
  const base: TimerEvent[] = [
    { ts: t(9, 0), type: 'start', task: A, source: 'manual' },
    { ts: t(10, 0), type: 'start', task: B, source: 'auto' },
  ];
  it('changes start, end, note and task of an entry by its id', () => {
    const iv = intervals(
      [
        ...base,
        { ts: t(10, 1), type: 'adjust', id: t(9, 0), from: t(9, 15), to: t(9, 50), note: 'review' },
        { ts: t(10, 2), type: 'adjust', id: t(10, 0), task: A },
      ],
      t(11, 0),
    );
    expect(iv.map((i) => [i.from, i.to, i.task.ref, i.note ?? '', i.running])).toEqual([
      [t(9, 15), t(9, 50), 'g/p#1', 'review', false],
      [t(10, 0), t(11, 0), 'g/p#1', '', true],
    ]);
  });
  it('a later edit wins; delete removes the entry', () => {
    const iv = intervals(
      [
        ...base,
        { ts: t(10, 1), type: 'adjust', id: t(9, 0), note: 'first' },
        { ts: t(10, 2), type: 'adjust', id: t(9, 0), note: 'second' },
        { ts: t(10, 3), type: 'adjust', id: t(10, 0), deleted: true },
      ],
      t(11, 0),
    );
    expect(iv.map((i) => [i.id, i.note])).toEqual([[t(9, 0), 'second']]);
  });
  it('cut-outs are subtracted per entry; deleted manual entries disappear', () => {
    expect(cutSeconds({ from: t(9, 0), to: t(10, 0) }, [{ from: t(9, 50), to: t(10, 20) }])).toBe(600);
    const ev: TimerEvent[] = [
      { ts: t(12, 0), type: 'manual', issue: { id: 1, iid: 1, project: 'g/p', title: 'X' }, minutes: 30, note: 'a' },
      { ts: t(12, 1), type: 'manual', issue: { id: 2, iid: 2, project: 'g/p', title: 'Y' }, minutes: 15, note: 'b' },
      { ts: t(12, 2), type: 'adjust', id: `manual:${t(12, 0)}`, deleted: true },
      { ts: t(12, 3), type: 'adjust', id: `manual:${t(12, 1)}`, note: 'changed' },
    ];
    expect(manualEntries(ev).map((m) => [m.issue?.title, m.note])).toEqual([['Y', 'changed']]);
  });
});

describe('meeting attendance', () => {
  it('"attending" after "not attending" undoes it', async () => {
    const { notAttendingSet } = await import('../src/timer/log');
    const set = notAttendingSet([
      { ts: t(9, 0), type: 'not-attending', meetingId: 'a' },
      { ts: t(9, 1), type: 'not-attending', meetingId: 'b' },
      { ts: t(9, 2), type: 'attending', meetingId: 'a' },
    ]);
    expect([...set]).toEqual(['b']);
  });
});

describe('timer command', () => {
  it('finds a task by #iid, t-number or title words; ambiguity returns several', async () => {
    const { findTask } = await import('../scripts/timer');
    const all: TaskRef[] = [
      { ref: 'g/p#552', title: 't-478 — Check the résumé download and print', issue: { id: 1, iid: 552, project: 'g/p', title: 't-478 — Check the résumé download and print' } },
      { ref: 'g/p#521', title: 't-450 — Fix the café checkout', issue: { id: 2, iid: 521, project: 'g/p', title: 't-450 — Fix the café checkout' } },
    ];
    expect(findTask(all, '#552').map((t) => t.ref)).toEqual(['g/p#552']);
    expect(findTask(all, 't-450').map((t) => t.ref)).toEqual(['g/p#521']);
    expect(findTask(all, 'résumé print').map((t) => t.ref)).toEqual(['g/p#552']);
    expect(findTask(all, 't-').length).toBe(2);
  });

  it('marks changes made from outside, and clears the mark on the next change inside VS Code', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { TimerStore } = await import('../src/timer/store');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-'));
    const s = new TimerStore(root);
    s.dispatch({ type: 'start', at: t(9, 0), task: A, source: 'manual' }, 'cli');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'timer.json'), 'utf8')).origin).toBe('cli');
    s.dispatch({ type: 'pause', at: t(9, 30), manual: true });
    expect(JSON.parse(fs.readFileSync(path.join(root, 'timer.json'), 'utf8')).origin).toBeUndefined();
    s.dispose();
  });
});

describe('meeting end: "Still in the meeting" continues, no gap', () => {
  it('a continuation from the pause instant is one entry', () => {
    const ev: TimerEvent[] = [
      { ts: t(15, 15), type: 'start', task: M, source: 'meeting' },
      { ts: t(16, 46), type: 'pause', manual: false },
      { ts: t(16, 46), type: 'start', task: M, source: 'meeting' }, // clicked at 17:09, dated back to the pause
    ];
    const iv = intervals(ev, t(17, 30));
    expect(iv).toHaveLength(1);
    expect(iv[0]).toMatchObject({ from: t(15, 15), to: t(17, 30), running: true, task: M });
  });
});

describe('▶ Start on a meeting that just ended continues it (missed notification)', () => {
  const end = t(16, 45);
  it('continues from its pause at the calendar end: one entry', () => {
    const ev: TimerEvent[] = [
      { ts: t(15, 15), type: 'start', task: M, source: 'meeting' },
      { ts: t(16, 46), type: 'pause', manual: false },
    ];
    const from = meetingTrackStart(end, ev, false, new Date(t(17, 9)));
    expect(from).toBe(t(16, 46));
    const iv = intervals([...ev, { ts: from, type: 'start', task: M, source: 'meeting' }], t(17, 30));
    expect(iv).toHaveLength(1);
    expect(iv[0]).toMatchObject({ from: t(15, 15), to: t(17, 30) });
  });

  it('never overlaps what was tracked after the meeting, and starts now when something runs or the hour is over', () => {
    const ev: TimerEvent[] = [{ ts: t(16, 50), type: 'start', task: A, source: 'manual' }, { ts: t(17, 0), type: 'stop' }];
    expect(meetingTrackStart(end, ev, false, new Date(t(17, 9)))).toBe(t(17, 0));
    expect(meetingTrackStart(end, ev, true, new Date(t(17, 9)))).toBe(t(17, 9));
    expect(meetingTrackStart(end, [], false, new Date(t(17, 50)))).toBe(t(17, 50));
    expect(meetingTrackStart(end, [], false, new Date(t(16, 0)))).toBe(t(16, 0));
  });
});
