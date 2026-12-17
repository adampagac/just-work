import { cancelledPreps, prepId } from '../day/close';
import { readMeetings } from '../cache';
import { consolidate, Consolidated } from '../day/consolidate';
import { FocusEvent, focusIntervals } from '../focus/log';
import { dayDir, readJsonl } from '../store';
import { localDate } from '../time';
import { assignments, fullMeetingSet, intervals, manualEntries, notAttendingSet, TimerEvent, unitEdits } from '../timer/log';
import { Heartbeat, Prompt } from '../types';
import { callIntervals } from '../calls/detect';
import { pushedManualIds, pushedMinutes, readRounds, sealMinute } from '../day/rounds';

/** Every open window logs the same prompt; keep one per session and time. */
const dedupePrompts = (ps: Prompt[]) => [...new Map(ps.map((p) => [`${p.session}|${p.ts}`, p])).values()];

/** What the day close will count: measured minutes (no minute twice) plus manual and prep minutes, which add on top. */
export const dayTotalMinutes = (c: Pick<Consolidated, 'totalMinutes'>, manualMinutes: number, prepMinutes: number) =>
  c.totalMinutes + manualMinutes + prepMinutes;

export interface TodayTotals {
  consolidated: Consolidated;
  /** Open time: what the next Close day of this date would count (after the last push). */
  totalMinutes: number;
  /** Minutes already pushed for this date, and up to when (the seal). */
  pushedMinutes: number;
  sealedAt?: string;
  /** Focus unit currently counting, if any. */
  runningUnit?: string;
  /** What is counting right now: a hand-started task, a meeting, or the focused session (with the task it is linked to). */
  now?: { label: string; task?: string };
  /** True when something is counting right now. */
  counting: boolean;
}

/** Today's consolidated view, computed locally from the day's files and the calendar cache (no Claude call). */
export function todayTotals(root: string, personalPathPatterns: string[], idleMinutes: number, now = new Date(), promptMinutes = 3): TodayTotals {
  const date = localDate(now);
  const dir = dayDir(root, date);
  const events = readJsonl<TimerEvent>(dir, 'timer');
  const end = now.toISOString();
  const rounds = readRounds(root, date);
  const sealedAt = rounds.at(-1)?.cutoff;
  const pushedIds = pushedManualIds(rounds);
  const after = (ts: string) => !sealedAt || ts > sealedAt;
  const off = notAttendingSet(events);
  const meetings = (readMeetings(root, date) ?? []).map((m) => (off.has(m.id) ? { ...m, attended: false } : m));
  const focus = focusIntervals(readJsonl<FocusEvent>(dir, 'focus'), end);
  const hand = intervals(events, end);
  const consolidated = consolidate({
    hand: hand.map((iv) => ({ from: iv.from, to: iv.to, task: iv.task, source: iv.source, note: iv.note })),
    discards: events.flatMap((e) => (e.type === 'discard' ? [{ from: e.from, to: e.to }] : [])),
    focus,
    heartbeats: readJsonl<Heartbeat>(dir, 'heartbeats-'),
    meetings: meetings.filter((m) => new Date(m.start) <= now),
    prompts: dedupePrompts(readJsonl<Prompt>(dir, 'prompts')),
    assigns: assignments(events),
    unitEdits: unitEdits(events),
    calls: callIntervals(events, end),
    personalPathPatterns,
    idleMinutes,
    promptMinutes: promptMinutes,
    fullMeetings: [...fullMeetingSet(events)],
    sinceMinute: sealMinute(date, sealedAt),
    // Up to now: a meeting in progress has not happened to its calendar end yet.
    untilMinute: Math.ceil((now.getTime() - new Date(now).setHours(0, 0, 0, 0)) / 60_000),
  });
  const manual = manualEntries(events)
    .filter((m) => after(m.ts) && !pushedIds.has(m.id))
    .reduce((a, m) => a + m.minutes, 0);
  const cancelled = cancelledPreps(events);
  const prep = events.reduce((a, e) => a + (e.type === 'prep' && after(e.ts) && !pushedIds.has(prepId(e.ts)) && !cancelled.has(prepId(e.ts)) ? e.minutes : 0), 0);
  const unit = focus.find((f) => f.running);
  const runningUnit = unit?.key;
  // An automatically started timer owns nothing, so it is not what counts.
  const handNow = hand.find((iv) => iv.running && iv.source !== 'auto');
  const t = now.getTime();
  const meetingNow = meetings.find((m) => m.attended && !m.personal && new Date(m.start).getTime() <= t && t < new Date(m.end).getTime());
  const personal = personalPathPatterns.map((p) => new RegExp(p));
  const linked = unit && assignments(events)[unit.key];
  // A timer without a task fills only minutes no session explains, so the focused session goes before it.
  const session = unit && !personal.some((r) => r.test(unit.cwd)) ? { label: consolidated.units.find((u) => u.key === unit.key)?.title ?? unit.title, ...(linked ? { task: linked.title } : {}) } : undefined;
  const current =
    handNow && handNow.task.ref !== 'unassigned'
      ? { label: handNow.task.title }
      : meetingNow
        ? { label: meetingNow.summary }
        : (session ?? (handNow ? { label: handNow.task.title } : undefined));
  return {
    consolidated,
    totalMinutes: dayTotalMinutes(consolidated, manual, prep),
    pushedMinutes: pushedMinutes(rounds),
    sealedAt,
    runningUnit,
    now: current,
    counting: !!current,
  };
}
