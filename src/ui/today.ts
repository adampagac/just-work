import { cancelledPreps, prepId } from '../day/close';
import { localDate } from '../time';
import { cutSeconds, intervals, manualEntries, secondsOf } from '../timer/log';
import { TaskRef } from '../timer/state';
import { TimerStore } from '../timer/store';
import { pushedManualIds, pushedMinutes, readRounds, sealKind } from '../day/rounds';

export interface EntryRow {
  id: string;
  from: string;
  to: string;
  task: TaskRef;
  note?: string;
  seconds: number; // after cut-outs
  cutSeconds: number;
  running: boolean;
  /** Started before the last push: only the part after the seal is shown and editable. */
  crossing?: boolean;
}

export interface TodayModel {
  /** Seconds of everything except the running entry; the view adds the running part live. */
  closedSeconds: number;
  running?: EntryRow;
  entries: EntryRow[];
  manual: { id: string; ts: string; title: string; minutes: number; note: string; issue?: import('../types').Issue }[];
  preps: { ts: string; title: string; minutes: number }[];
  byTask: { title: string; seconds: number }[];
  /** The pushed part of the day: read-only, shown as one row. */
  sealed?: { at: string; minutes: number; kind: 'pushed' | 'local' | 'mixed' };
}

export function todayModel(store: TimerStore, now = new Date()): TodayModel {
  const date = localDate(now);
  const events = store.dayEvents(date);
  const rounds = readRounds(store.root, date);
  const seal = rounds.at(-1)?.cutoff;
  const pushedIds = pushedManualIds(rounds);
  const after = (ts: string) => !seal || ts > seal;
  const discards = events.flatMap((e) => (e.type === 'discard' ? [{ from: e.from, to: e.to }] : []));
  // Sealed (pushed) time is not listed; an entry crossing the seal shows only its part after it.
  const entries: EntryRow[] = intervals(events, now.toISOString()).flatMap((iv) => {
    if (seal && iv.to <= seal) return [];
    const crossing = !!seal && iv.from < seal;
    const shown = crossing ? { from: seal!, to: iv.to } : iv;
    const cut = cutSeconds(shown, discards);
    return [{ id: iv.id, from: shown.from, to: iv.to, task: iv.task, note: iv.note, seconds: Math.max(0, secondsOf(shown) - cut), cutSeconds: cut, running: iv.running, crossing }];
  });
  const manual = manualEntries(events).filter((m) => after(m.ts) && !pushedIds.has(m.id)).map((m) => ({ id: m.id, ts: m.ts, title: m.issue?.title ?? 'Entered time · task not chosen', minutes: m.minutes, note: m.note, issue: m.issue }));
  const cancelled = cancelledPreps(events);
  const preps = events.flatMap((e) => (e.type === 'prep' && after(e.ts) && !pushedIds.has(prepId(e.ts)) && !cancelled.has(prepId(e.ts)) ? [{ ts: e.ts, title: `Prep: ${e.meetingTitle}`, minutes: e.minutes }] : []));
  const running = entries.find((e) => e.running);
  const by = new Map<string, number>();
  for (const e of entries) by.set(e.task.title, (by.get(e.task.title) ?? 0) + e.seconds);
  for (const m of manual) by.set(m.title, (by.get(m.title) ?? 0) + m.minutes * 60);
  for (const p of preps) by.set(p.title, (by.get(p.title) ?? 0) + p.minutes * 60);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  return {
    closedSeconds: total - (running?.seconds ?? 0),
    running,
    entries,
    manual,
    preps,
    byTask: [...by.entries()].filter(([, s]) => s > 0).map(([title, seconds]) => ({ title, seconds })).sort((a, b) => b.seconds - a.seconds),
    ...(seal ? { sealed: { at: seal, minutes: pushedMinutes(rounds), kind: sealKind(rounds) } } : {}),
  };
}

export const hms = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
};
