import * as path from 'path';
import { ClaudeOptions } from '../claude';
import { readDay, Write } from '../collect/transcripts';
import { updateIndex, writersFor } from '../collect/writeIndex';
import { localDate } from '../time';
import { readCalendarMeta, readIssues, readMeetings, withoutFocusBlocks, writeCalendarMeta, writeMeetings } from '../cache';
import { candidateIssuesChecked } from '../collect/issues';
import { callIntervals } from '../calls/detect';
import { readProjectIssues } from '../tracker/projectIssues';
import { readPrecedents } from '../sync';
import { accountNickname, collectCalendar, collectIssues, RemoteData } from '../collect/remote';
import { dayDir, readJsonl } from '../store';
import { FocusEvent, focusIntervals } from '../focus/log';
import { assignments, fullMeetingSet, intervals, manualEntries, notAttendingSet, TimerEvent, unitEdits } from '../timer/log';
import { TaskRef } from '../timer/state';
import { consolidate, HandInterval, Overlap, Unit } from './consolidate';
import { Entry, Fallback, Heartbeat, Issue, Meeting, Precedent, Prompt, Slot, issueRef } from '../types';
import { buildSlots, TimerSignal } from './slots';
import { splitDay, splitUnits, unitsWithoutClaude } from './split';
import { pushedManualIds, pushedMinutes, readRounds, sealMinute } from './rounds';

export interface CloseConfig {
  date: string;
  timeZone: string;
  storageRoot?: string; // undefined = transcripts-only replay
  claudeProjectsDir: string;
  projects: string[];
  fallbacks: Fallback[];
  personalPathPatterns: string[];
  personalCalendarPatterns: string[];
  /** Calendars read for meetings (ids or names), primary first. */
  calendars?: string[];
  idleMinutes: number;
  /** Writing time a typed prompt stands for (worklog.promptMinutes, default 3). */
  promptMinutes?: number;
  expectedAccount: string;
  claude: ClaudeOptions;
  /** Issue-tracker API access for the candidate issues (no agent call). Without it, issues come through the agent. */
  tracker?: { base: string; token: string };
  /** Progress for the person while Close day runs. */
  onStep?: (step: string) => void;
}

export interface Prep {
  /** `prep:<ts>` of its day-log event; a push records it so the prep is not counted again. */
  id?: string;
  meetingId: string;
  meetingTitle: string;
  minutes: number;
}

export interface DayProposal {
  date: string;
  /** When this proposal was made: the end of its open window and the cutoff of its push. */
  createdAt?: string;
  /** Set for a second (or later) close of a day: only time after this moment is in the proposal. */
  since?: string;
  /** Minutes already pushed for this day in earlier rounds. */
  alreadyPushed?: number;
  /** The Claude split failed: the entries are the fallback, not a split (a background split is then not kept). */
  splitFailed?: boolean;
  /** Problems while collecting (calendar, GitLab, Claude) shown on top of the review. */
  warnings?: string[];
  /** Teams / browser calls detected that day. */
  calls?: { from: string; to: string }[];
  /** Meetings logged in full. */
  fullMeetings?: string[];
  /** Entered time without a task (Enter time): assigned by the split from its note. */
  openManual?: { id: string; minutes: number; note: string }[];
  mode: 'focus' | 'transcripts' | 'layers';
  account: string;
  flags: string[];
  heartbeats: Heartbeat[];
  prompts: Prompt[];
  /** Files Claude sessions wrote that day; kept so a re-split merges review time the same way. */
  writes?: Write[];
  meetings: Meeting[];
  issues: Issue[];
  fallbacks: Fallback[];
  selfEmail: string;
  timer: TimerSignal;
  preps: Prep[];
  slots: Slot[];
  entries: Entry[];
  costUsd: number;
  /** Layers path (days recorded with the focus layer): raw inputs kept so a re-split can run again. */
  focus?: FocusEvent[];
  hand?: HandInterval[];
  assigns?: Record<string, TaskRef>;
  unitEdits?: Record<string, { minutes?: number; note?: string }>;
  units?: Unit[];
  overlaps?: Overlap[];
}

/**
 * Timer intervals, discarded idle time, manual entries, preps and not-attended meetings from the day's timer log.
 * With `since` (a later round of a pushed day), entered time and preps count only when entered after it and not
 * already pushed — "I forgot something" works even for earlier hours.
 */
/** Id of a prep entry: its day-log timestamp, like `manual:<ts>` for entered time. */
export const prepId = (ts: string) => `prep:${ts}`;

/** Preps taken back with "−15 prep"; the log is append-only, so a cancel event hides the prep everywhere it is read. */
export const cancelledPreps = (events: TimerEvent[]) => new Set(events.flatMap((e) => (e.type === 'prep-cancel' ? [e.id] : [])));

export function readTimerDay(events: TimerEvent[], date: string, opts: { end?: string; since?: string; pushedManual?: Set<string> } = {}) {
  const dayEnd = new Date(`${date}T23:59:59`);
  const end = opts.end ?? new Date(Math.min(Date.now(), dayEnd.getTime())).toISOString();
  const after = (ts: string) => !opts.since || ts > opts.since;
  const signal: TimerSignal = {
    intervals: intervals(events, end).map((iv) => ({ from: iv.from, to: iv.to, ref: iv.task.ref, source: iv.source, note: iv.note })),
    discards: [],
  };
  const all = manualEntries(events).filter((m) => after(m.ts) && !opts.pushedManual?.has(m.id));
  const openManual = all.filter((m) => !m.issue).map((m) => ({ id: m.id, minutes: m.minutes, note: m.note }));
  const manual: Entry[] = all.flatMap((m) => (m.issue ? [m] : [])).map((m) => ({
    key: m.id,
    issue: m.issue!,
    minutes: m.minutes,
    confidence: 'high' as const,
    kind: 'manual' as const,
    reason: 'manual entry',
    summary: m.note || 'Manual entry',
  }));
  const preps: Prep[] = [];
  const notAttending = notAttendingSet(events);
  const cancelled = cancelledPreps(events);
  events.forEach((e) => {
    if (e.type === 'discard') signal.discards.push({ from: e.from, to: e.to });
    else if (e.type === 'prep' && after(e.ts) && !opts.pushedManual?.has(prepId(e.ts)) && !cancelled.has(prepId(e.ts)))
      preps.push({ id: prepId(e.ts), meetingId: e.meetingId, meetingTitle: e.meetingTitle, minutes: e.minutes });
  });
  const hand: HandInterval[] = intervals(events, end).map((iv) => ({ from: iv.from, to: iv.to, task: iv.task, source: iv.source, note: iv.note }));
  return { signal, manual, openManual, preps, notAttending, fullMeetings: [...fullMeetingSet(events)], calls: callIntervals(events, end), hand, assigns: assignments(events), unitEdits: unitEdits(events) };
}

/**
 * Calendar from the day's cache and issues from the GitLab API, in parallel: about a second.
 * Claude (with the person's MCP servers) only fills what is missing: no cached calendar, or no GitLab token.
 */
async function collectFast(cfg: CloseConfig): Promise<RemoteData & { warnings: string[] }> {
  const fallbackRefs = cfg.fallbacks.map((f) => f.ref);
  const root = cfg.storageRoot;
  const warnings: string[] = [];
  const saved = () => {
    const byId = new Map<number, Issue>();
    if (root) for (const i of [...readProjectIssues(root), ...readIssues(root)]) byId.set(i.id, i);
    return [...byId.values()];
  };
  const short = (e: any) => String(e?.message ?? e).slice(0, 120);

  // Issues: GitLab API (token) or Claude's GitLab MCP; when either fails, the saved task list.
  const issuesP: Promise<Issue[]> = cfg.tracker
    ? candidateIssuesChecked(cfg.tracker.base, cfg.tracker.token, cfg.projects, fallbackRefs).then((r) => {
        if (r.total && r.failed === r.total) {
          const s = saved();
          if (!s.length) throw new Error('GitLab is unreachable and there is no saved task list yet — try Close day again later.');
          warnings.push('GitLab unreachable — the saved task list was used; tasks created since may be missing.');
          return s;
        }
        if (r.failed) warnings.push(`${r.failed} of ${r.total} GitLab requests failed — the task list may be incomplete.`);
        return r.issues;
      })
    : collectIssues(cfg.projects, fallbackRefs, cfg.claude).catch((e) => {
        const s = saved();
        if (!s.length) throw new Error(`No GitLab token, and loading tasks through Claude failed (${short(e)}). Set a GitLab token.`);
        warnings.push('No GitLab token and the Claude lookup failed — the saved task list was used.');
        return s;
      });

  // Calendar: the day's cache, else Claude's calendar MCP; without either the day closes without meetings.
  const cachedMeetings = root ? readMeetings(root, cfg.date) : undefined;
  const meta = root ? readCalendarMeta(root, cfg.date) : undefined;
  const calP =
    cachedMeetings && meta
      ? Promise.resolve({ account: meta.account, selfEmail: meta.selfEmail, meetings: cachedMeetings, costUsd: 0 })
      : collectCalendar(cfg.date, cfg.timeZone, cfg.personalCalendarPatterns, cfg.claude, cfg.calendars).then(
          (r) => {
            if (root) {
              writeMeetings(root, cfg.date, r.meetings);
              writeCalendarMeta(root, cfg.date, { account: r.account, selfEmail: r.selfEmail });
            }
            return { ...r, costUsd: 0.02 };
          },
          (e) => {
            warnings.push(`Calendar unavailable (${short(e)}) — meetings are not in this review; add them with Enter time if needed.`);
            return { account: '', selfEmail: meta?.selfEmail ?? '', meetings: cachedMeetings ?? [], costUsd: 0 };
          },
        );
  let [issues, calendar] = await Promise.all([issuesP, calP]);
  // No tasks at all is never a real answer (there are always fallback issues): GitLab or its token is missing
  // (e.g. VS Code started from the Dock without the token variable). Without tasks nothing can be assigned.
  if (!issues.length) {
    issues = saved();
    if (!issues.length) throw new Error('GitLab returned no tasks and there is no saved task list. Set a GitLab token (Just work: Set GitLab token) and close the day again.');
    warnings.push(`GitLab returned no tasks — the saved task list (${issues.length}) was used. Is a GitLab token set? (Just work: Set GitLab token)`);
  }
  return { account: calendar.account, selfEmail: calendar.selfEmail, meetings: withoutFocusBlocks(calendar.meetings, calendar.selfEmail), issues, costUsd: calendar.costUsd, warnings };
}

/**
 * Today's writes plus, for the files opened today, their writers from the history index (any day) — with the session's
 * name, first prompt and the person's assignment of it on its own day. Stored in the proposal, so a re-split gives the
 * same result even if the index grows meanwhile.
 */
async function withHistory(cfg: CloseConfig, heartbeats: Heartbeat[], today: Write[]): Promise<Write[]> {
  try {
    cfg.onStep?.('Linking reviewed files to the sessions that wrote them…');
    const idx = await updateIndex(cfg.storageRoot!, cfg.claudeProjectsDir, cfg.personalPathPatterns);
    const opened = heartbeats.filter((h) => h.focused && h.file).map((h) => h.file!);
    const assignsOf = new Map<string, Record<string, TaskRef>>();
    const taskOf = (w: Write): TaskRef | undefined => {
      const d = localDate(new Date(w.ts));
      if (d === cfg.date) return undefined;
      if (!assignsOf.has(d)) assignsOf.set(d, assignments(readJsonl<TimerEvent>(dayDir(cfg.storageRoot!, d), 'timer')));
      return assignsOf.get(d)![`session:${w.session}`];
    };
    const all = new Map<string, Write>();
    for (const w of [...writersFor(idx, opened), ...today]) all.set(`${w.session}|${w.ts}|${w.file}`, w);
    return [...all.values()].map((w) => ({ ...w, ...(taskOf(w) ? { task: taskOf(w) } : {}) }));
  } catch {
    return today; // the index is an aid: without it, today's writes still merge
  }
}

export async function proposeDay(cfg: CloseConfig): Promise<DayProposal> {
  const dir = cfg.storageRoot ? dayDir(cfg.storageRoot, cfg.date) : '';
  const dayEnd = new Date(`${cfg.date}T23:59:59`);
  const createdAt = new Date(Math.min(Date.now(), dayEnd.getTime())).toISOString();
  const rounds = cfg.storageRoot ? readRounds(cfg.storageRoot, cfg.date) : [];
  const since = rounds.at(-1)?.cutoff;
  const heartbeats = cfg.storageRoot ? readJsonl<Heartbeat>(dir, 'heartbeats-') : [];
  const timer = readTimerDay(cfg.storageRoot ? readJsonl<TimerEvent>(dir, 'timer') : [], cfg.date, {
    end: createdAt,
    since,
    pushedManual: pushedManualIds(rounds),
  });
  const focus = cfg.storageRoot ? readJsonl<FocusEvent>(dir, 'focus') : [];
  if (since && !focus.length)
    throw new Error(`${cfg.date} was pushed and was recorded before session tracking — the rest of that day cannot be closed here; add it in Everhour.`);
  const day = readDay(cfg.claudeProjectsDir, cfg.date);
  const prompts = day.prompts;
  const writes = cfg.storageRoot ? await withHistory(cfg, heartbeats, day.writes) : day.writes;
  cfg.onStep?.('Loading calendar and tasks…');
  const remote = await collectFast(cfg);
  // Day caches written before 1.4.6 may hold a calendar name: only a real nickname can contradict the setting.
  remote.account = accountNickname(remote.account);
  if (cfg.expectedAccount && remote.account && remote.account !== cfg.expectedAccount) {
    throw new Error(
      `Claude saw calendar account "${remote.account}", expected "${cfg.expectedAccount}". Check worklog.claudeCwd: MCP servers depend on the folder Claude runs in.`,
    );
  }
  const full = new Set(timer.fullMeetings);
  const meetings = remote.meetings.map((m) => (timer.notAttending.has(m.id) && !full.has(m.id) ? { ...m, attended: false } : m));
  const p: DayProposal = {
    date: cfg.date,
    createdAt,
    ...(since ? { since, alreadyPushed: pushedMinutes(rounds) } : {}),
    mode: 'transcripts',
    account: remote.account,
    flags: [],
    heartbeats,
    prompts,
    writes,
    meetings,
    issues: remote.issues,
    fallbacks: cfg.fallbacks,
    selfEmail: remote.selfEmail,
    timer: timer.signal,
    preps: timer.preps,
    openManual: timer.openManual,
    warnings: remote.warnings,
    fullMeetings: timer.fullMeetings,
    calls: timer.calls,
    slots: [],
    entries: timer.manual,
    costUsd: remote.costUsd ?? 0,
    ...(focus.length ? { focus, hand: timer.hand, assigns: timer.assigns, unitEdits: timer.unitEdits } : {}),
  };
  cfg.onStep?.('Claude is splitting the day (about 30 s)…');
  return resplit(p, cfg);
}

/** Prep goes to the issue the split chose for that meeting; without a meeting entry, to the first fallback (low). */
export function attachPreps(preps: Prep[], entries: Entry[], issues: Issue[], fallbacks: Fallback[]): Entry[] {
  const fallback = issues.find((i) => issueRef(i) === fallbacks[0]?.ref);
  return preps.flatMap((pr, i) => {
    const meeting = entries.find((e) => e.kind === 'meeting' && e.meetingId === pr.meetingId);
    const issue = meeting?.issue ?? fallback;
    if (!issue) return [];
    return [
      {
        key: pr.id ?? `prep-${i}`,
        issue,
        minutes: pr.minutes,
        confidence: meeting ? meeting.confidence : 'low',
        kind: 'prep' as const,
        meetingId: pr.meetingId,
        reason: `prep for "${pr.meetingTitle}"`,
        summary: `Preparation for ${pr.meetingTitle}.`,
      },
    ];
  });
}

/** Rebuilds slots and the split, e.g. after the person marks a meeting as not attended. Keeps manual entries. */
export async function resplit(
  p: DayProposal,
  cfg: Pick<CloseConfig, 'personalPathPatterns' | 'idleMinutes' | 'promptMinutes' | 'claude' | 'storageRoot'>,
): Promise<DayProposal> {
  if (p.focus) return resplitLayers(p, cfg);
  if (p.since) throw new Error(`${p.date} was pushed and was recorded before session tracking — add the rest in Everhour.`);
  const built = buildSlots({
    heartbeats: p.heartbeats,
    prompts: p.prompts,
    meetings: p.meetings,
    personalPathPatterns: cfg.personalPathPatterns,
    idleMinutes: cfg.idleMinutes,
    timer: p.timer,
  });
  let splitWarning: string | undefined;
  let splitFailed = false;
  const split = await splitDay(
    {
      date: p.date,
      slots: built.slots,
      meetings: p.meetings,
      issues: p.issues,
      fallbacks: p.fallbacks,
      precedents: cfg.storageRoot ? loadPrecedents(cfg.storageRoot) : [],
      selfEmail: p.selfEmail,
    },
    cfg.claude,
  ).catch((e) => {
    splitWarning = `Claude unavailable (${String(e?.message ?? e).slice(0, 100)}) — the measured time is one low entry: set its task with ✎.`;
    splitFailed = true;
    const fb = p.issues.find((i) => issueRef(i) === p.fallbacks[0]?.ref) ?? p.issues[0];
    const minutes = built.slots.reduce((a, x) => a + x.minutes, 0);
    const entries: Entry[] =
      fb && minutes ? [{ key: 'nc-day', issue: fb, minutes, confidence: 'low', kind: 'work', reason: 'Claude unavailable — choose the task with ✎', summary: 'Work' }] : [];
    return { entries, costUsd: 0 };
  });
  const fallback = p.issues.find((i) => issueRef(i) === p.fallbacks[0]?.ref);
  const openAsEntries: Entry[] = fallback
    ? (p.openManual ?? []).map((m) => ({ key: m.id, issue: fallback, minutes: m.minutes, confidence: 'low' as const, kind: 'manual' as const, reason: 'entered time without a task', summary: m.note || 'Entered time' }))
    : [];
  const manual = [...p.entries.filter((e) => e.kind === 'manual'), ...openAsEntries.filter((o) => !p.entries.some((e) => e.key === o.key))];
  return {
    ...p,
    mode: built.mode,
    flags: [...(p.warnings ?? []), ...(splitWarning ? [splitWarning] : []), ...built.flags],
    splitFailed,
    slots: built.slots,
    entries: [...split.entries, ...attachPreps(p.preps, split.entries, p.issues, p.fallbacks), ...manual],
    costUsd: p.costUsd + (split.costUsd ?? 0),
  };
}

/** Layers path: per-minute consolidation (hand > focus > presence; meetings where free, overlaps recorded), then units split. */
async function resplitLayers(p: DayProposal, cfg: Pick<CloseConfig, 'personalPathPatterns' | 'idleMinutes' | 'promptMinutes' | 'claude' | 'storageRoot'>): Promise<DayProposal> {
  const dayEnd = new Date(`${p.date}T23:59:59`);
  const end = p.createdAt ?? new Date(Math.min(Date.now(), dayEnd.getTime())).toISOString();
  const c = consolidate({
    hand: p.hand ?? [],
    discards: p.timer.discards,
    focus: focusIntervals(p.focus ?? [], end),
    heartbeats: p.heartbeats,
    meetings: p.meetings,
    prompts: p.prompts,
    writes: p.writes,
    assigns: p.assigns ?? {},
    unitEdits: p.unitEdits ?? {},
    personalPathPatterns: cfg.personalPathPatterns,
    idleMinutes: cfg.idleMinutes,
    promptMinutes: cfg.promptMinutes,
    fullMeetings: p.fullMeetings,
    calls: p.calls,
    // Open window: after the last push (if any) up to this proposal's creation, so rounds never overlap.
    sinceMinute: sealMinute(p.date, p.since),
    untilMinute: p.createdAt ? sealMinute(p.date, p.createdAt) || 24 * 60 : undefined,
  });
  const openUnits = (p.openManual ?? []).map((m) => ({
    key: m.id,
    kind: 'hand' as const,
    title: 'Entered time',
    minutes: m.minutes,
    notes: m.note ? [m.note] : [],
    prompts: [],
    files: [],
    hints: [],
  }));
  c.units.push(...openUnits);
  let splitWarning: string | undefined;
  let splitFailed = false;
  const split = await splitUnits(
    {
      date: p.date,
      units: c.units,
      overlaps: c.overlaps,
      meetings: p.meetings,
      issues: p.issues,
      fallbacks: p.fallbacks,
      precedents: cfg.storageRoot ? loadPrecedents(cfg.storageRoot) : [],
      selfEmail: p.selfEmail,
    },
    cfg.claude,
  ).catch((e) => {
    splitWarning = `Claude unavailable (${String(e?.message ?? e).slice(0, 100)}) — nothing was assigned automatically: set the task with ✎ on each low entry.`;
    splitFailed = true;
    return { entries: unitsWithoutClaude(c.units, p.issues, p.fallbacks), costUsd: 0 };
  });
  const manual = p.entries.filter((e) => e.kind === 'manual');
  return {
    ...p,
    mode: 'layers',
    flags: [...(p.warnings ?? []), ...(splitWarning ? [splitWarning] : []), ...c.flags],
    splitFailed,
    slots: [],
    units: c.units,
    overlaps: c.overlaps,
    entries: [...split.entries, ...attachPreps(p.preps, split.entries, p.issues, p.fallbacks), ...manual],
    costUsd: p.costUsd + (split.costUsd ?? 0),
  };
}

export { rounded } from './rounding';

export const precedentsFile = (storageRoot: string) => path.join(storageRoot, 'precedents.jsonl');

/** The most recent corrections, newest last; enough for the split to see the person's patterns (synced, see sync.ts). */
export function loadPrecedents(storageRoot: string, max = 40): Precedent[] {
  return readPrecedents(storageRoot, max);
}
