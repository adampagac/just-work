import { Issue } from '../types';
import { Source, TaskRef } from './state';

/**
 * The day log is append-only. Corrections are `adjust` events that point at an entry by id
 * (a timer entry's id is its original start time; a manual entry's id is `manual:<ts>`),
 * so the original record stays and later events win.
 */
export type TimerEvent =
  | { ts: string; type: 'start'; task: TaskRef; source: Source }
  | { ts: string; type: 'pause'; manual: boolean }
  | { ts: string; type: 'resume'; source?: Source }
  | { ts: string; type: 'stop' }
  | { ts: string; type: 'manual'; issue?: Issue; minutes: number; note: string } // no issue = task left to Close day
  | { ts: string; type: 'prep'; meetingId: string; meetingTitle: string; minutes: number }
  | { ts: string; type: 'prep-cancel'; id: string } // "−15 prep" in the review: the prep `prep:<ts>` no longer counts
  | { ts: string; type: 'discard'; from: string; to: string }
  | { ts: string; type: 'not-attending'; meetingId: string }
  | { ts: string; type: 'attending'; meetingId: string }
  | { ts: string; type: 'call'; on: boolean; app: 'teams' | 'browser' | 'slack' } // a Teams or browser call started / ended (power assertions)
  | { ts: string; type: 'meeting-full'; meetingId: string; on: boolean } // "Log full": the whole calendar slot is the meeting's
  | { ts: string; type: 'adjust'; id: string; from?: string; to?: string; note?: string; task?: TaskRef; minutes?: number; deleted?: boolean }
  | { ts: string; type: 'assign'; key: string; task?: TaskRef } // focus unit (session/editor) → task; no task = cleared
  | { ts: string; type: 'unitEdit'; key: string; minutes?: number; note?: string }; // focus unit: shorter duration and/or note

export type AdjustEvent = Extract<TimerEvent, { type: 'adjust' }>;

/** The latest task assignment per focus unit key (cleared assignments removed). */
export function assignments(events: TimerEvent[]): Record<string, TaskRef> {
  const out: Record<string, TaskRef> = {};
  for (const e of [...events].sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.type !== 'assign') continue;
    if (e.task) out[e.key] = e.task;
    else delete out[e.key];
  }
  return out;
}

export interface Interval {
  id: string;
  from: string;
  to: string;
  task: TaskRef;
  source: Source;
  note?: string;
  running: boolean;
}

/** Running intervals from a day's events, with corrections applied; an interval still open is closed at `end`. */
export function intervals(events: TimerEvent[], end: string): Interval[] {
  const raw: Interval[] = [];
  let open: { from: string; task: TaskRef; source: Source } | undefined;
  let last: TaskRef | undefined;
  const close = (ts: string, running = false) => {
    if (open && ts > open.from) raw.push({ id: open.from, ...open, to: ts, running });
    open = undefined;
  };
  // Picking up the same task at the very instant it was paused continues that entry ("Still in the meeting").
  const reopen = (ts: string, task: TaskRef, source: Source) => {
    const prev = raw.at(-1);
    if (!open && prev && prev.to === ts && prev.task.ref === task.ref && prev.source === source) {
      raw.pop();
      open = { from: prev.from, task: prev.task, source };
    } else open = { from: ts, task, source };
  };
  const sorted = [...events].sort((a, b) => a.ts.localeCompare(b.ts));
  for (const e of sorted) {
    if (e.type === 'start') {
      close(e.ts);
      reopen(e.ts, e.task, e.source);
      last = e.task;
    } else if (e.type === 'pause' || e.type === 'stop') {
      close(e.ts);
      if (e.type === 'stop') last = undefined;
    } else if (e.type === 'resume' && !open && last) {
      reopen(e.ts, last, e.source ?? 'manual');
    }
  }
  close(end, true);
  const adjusts = sorted.filter((e): e is AdjustEvent => e.type === 'adjust');
  const out: Interval[] = [];
  for (const iv of raw) {
    let cur: Interval | undefined = { ...iv };
    for (const a of adjusts) {
      if (a.id !== iv.id || !cur) continue;
      if (a.deleted) {
        cur = undefined;
        continue;
      }
      if (a.from) cur.from = a.from;
      if (a.to) {
        cur.to = a.to;
        cur.running = false;
      }
      if (a.note !== undefined) cur.note = a.note;
      if (a.task) cur.task = a.task;
    }
    if (cur && cur.to > cur.from) out.push(cur);
  }
  return out;
}

/**
 * Where ▶ Start on a meeting begins. Within an hour after its calendar end, with no timer running, it continues
 * the meeting from where tracking stopped (its own pause at the end, or the end of what ran after it): the
 * person missed "Still in the meeting". Otherwise it starts now.
 */
export function meetingTrackStart(meetingEnd: string, events: TimerEvent[], running: boolean, now: Date): string {
  const end = new Date(meetingEnd).getTime();
  const t = now.getTime();
  if (running || t <= end || t - end > 60 * 60_000) return now.toISOString();
  const last = events.filter((e) => ['start', 'pause', 'resume', 'stop'].includes(e.type)).map((e) => e.ts).sort().at(-1);
  return last && new Date(last).getTime() > end ? last : new Date(end).toISOString();
}

/** Manual entries with corrections applied (delete, note). */
export function manualEntries(events: TimerEvent[]) {
  const adjusts = events.filter((e): e is AdjustEvent => e.type === 'adjust');
  return events.flatMap((e) => {
    if (e.type !== 'manual') return [];
    const id = `manual:${e.ts}`;
    let note = e.note;
    let issue = e.issue;
    let minutes = e.minutes;
    let deleted = false;
    for (const a of adjusts) {
      if (a.id !== id) continue;
      if (a.deleted) deleted = true;
      if (a.note !== undefined) note = a.note;
      if (a.task?.issue) issue = a.task.issue;
      if (a.minutes) minutes = a.minutes;
    }
    return deleted ? [] : [{ id, ts: e.ts, issue, minutes, note }];
  });
}

export const secondsOf = (iv: Pick<Interval, 'from' | 'to'>) =>
  Math.max(0, Math.round((new Date(iv.to).getTime() - new Date(iv.from).getTime()) / 1000));

export const minutesOf = (iv: Pick<Interval, 'from' | 'to'>) => Math.round(secondsOf(iv) / 60);

/** Seconds of [from, to) that fall inside the discarded ranges. */
export function cutSeconds(iv: Pick<Interval, 'from' | 'to'>, discards: { from: string; to: string }[]) {
  return discards.reduce((a, d) => a + secondsOf({ from: iv.from > d.from ? iv.from : d.from, to: iv.to < d.to ? iv.to : d.to }), 0);
}

/** Attendance per meeting from the person's clicks, the latest one winning: Not attending ↔ Attending ↔ Log full. */
function meetingStates(events: TimerEvent[]) {
  const off = new Set<string>();
  const full = new Set<string>();
  for (const e of [...events].sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.type === 'not-attending') off.add(e.meetingId), full.delete(e.meetingId);
    else if (e.type === 'attending') off.delete(e.meetingId);
    else if (e.type === 'meeting-full') e.on ? (full.add(e.meetingId), off.delete(e.meetingId)) : full.delete(e.meetingId);
  }
  return { off, full };
}

/** Meetings marked "not attending" (a later "attending" or "Log full" undoes it). */
export const notAttendingSet = (events: TimerEvent[]): Set<string> => meetingStates(events).off;

/** The person's latest duration and note per focus unit (later edits win). */
export function unitEdits(events: TimerEvent[]): Record<string, { minutes?: number; note?: string }> {
  const out: Record<string, { minutes?: number; note?: string }> = {};
  for (const e of [...events].sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.type !== 'unitEdit') continue;
    const cur = (out[e.key] ??= {});
    if (e.minutes !== undefined) cur.minutes = e.minutes;
    if (e.note !== undefined) cur.note = e.note || undefined;
  }
  return out;
}

/** Meetings the person logged in full (a later "off" or "Not attending" undoes it). */
export const fullMeetingSet = (events: TimerEvent[]): Set<string> => meetingStates(events).full;
