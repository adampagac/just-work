import { extractJson, runClaude, ClaudeOptions } from '../claude';
import { Confidence, Entry, Fallback, Issue, issueRef, Meeting, Precedent, Slot } from '../types';
import { Overlap, Unit } from './consolidate';

export interface SplitInput {
  date: string;
  slots: Slot[];
  meetings: Meeting[];
  issues: Issue[];
  fallbacks: Fallback[];
  precedents: Precedent[];
  selfEmail: string;
}

interface RawEntry {
  issue: string;
  minutes: number;
  confidence: Confidence;
  kind: 'work' | 'meeting';
  meeting?: string;
  reason: string;
  summary: string;
}

export function buildSplitPrompt(inp: SplitInput): string {
  const meetings = inp.meetings
    .filter((m) => m.attended && !m.personal)
    .map((m) => ({ id: m.id, start: m.start, end: m.end, summary: m.summary, attendees: m.attendees }));
  const issues = inp.issues.map((i) => ({ ref: issueRef(i), title: i.title, assignees: i.assignees }));
  const total = inp.slots.reduce((a, s) => a + s.minutes, 0);
  return `You split one working day (${inp.date}) across the team's issues for a timesheet. Output ONLY a JSON array, no prose.

The person: ${inp.selfEmail || 'unknown'}.

Slots (15 min each). "minutes" must be assigned; it is the union of meetingMinutes and workMinutes. Sessions list what the person typed into Claude Code in that slot.
${JSON.stringify(inp.slots)}

Attended meetings:
${JSON.stringify(meetings)}

Candidate issues:
${JSON.stringify(issues)}

Fallback issues, each with what belongs on it in the person's own words:
${JSON.stringify(inp.fallbacks)}

Earlier corrections by the person (evidence → issue they chose instead of the proposal). Follow the pattern they show:
${JSON.stringify(inp.precedents)}

Principles:
- Decide what the work is FOR, not what it mentions. An issue that shares words with the work but has a different purpose is a weaker match than a fallback whose stated purpose fits the kind of work.
- A specific issue wins over a fallback only when the issue names the concrete thing being worked on.
- Judge work by the typed prompts, not by session titles (titles go stale). Issues assigned to other people are valid.
- "timerTask" on a slot is what the person's timer ran on. With timerSource "manual" it is their own statement: follow it unless the prompts clearly show other work. With "auto" it was started by a trigger and is only a hint. A "meeting:<id>" timerTask means the meeting; "unassigned" gives no hint.
- "timerNote" is the person's own short note about that time. Treat it as strong evidence of what the work was about, not as a decision: still choose the issue by the principles above.
- Meetings: the attendees' email domains compared with the person's own domain tell internal, external-partner and customer meetings apart; combine that with the meeting topic and the fallback purposes.
- When a slot has both meeting and work minutes, split the overlap between them by judgement.

Output:
- One entry per attended meeting (kind "meeting", "meeting" = its id) and one entry per issue for work (kind "work").
- The minutes of all entries must add up to ${total}.
- "summary": one past-tense sentence, max 15 words, in the language of the issue title. "reason": the evidence, max 12 words.
- confidence = how sure you are that the issue is right (not whether it is a fallback): "high" = explicit issue reference, a meeting clearly about the issue, or an earlier correction with the same pattern; "medium" = the work clearly matches one issue, including a fallback whose stated purpose clearly fits; "low" = only when you are unsure: word similarity only, or a close call between candidates.

Schema: [{"issue": "<path#iid from the candidate or fallback list>", "minutes": int, "kind": "work"|"meeting", "meeting": "<id>"|null, "confidence": "high"|"medium"|"low", "reason": str, "summary": str}]`;
}

/** Validates Claude's split and forces the total to the measured total (the total is what must be right). */
export function normalizeSplit(raw: RawEntry[], inp: SplitInput): Entry[] {
  const byRef = new Map(inp.issues.map((i) => [issueRef(i), i]));
  const fallback = new Set(inp.fallbacks.map((f) => f.ref));
  const total = inp.slots.reduce((a, s) => a + s.minutes, 0);
  const valid = raw.filter((r) => byRef.has(r.issue) && r.minutes > 0);
  const anyUnknown = raw.some((r) => !byRef.has(r.issue));
  const sum = valid.reduce((a, r) => a + r.minutes, 0);
  const scale = sum > 0 ? total / sum : 0;
  return valid.map((r, i) => {
    let confidence: Confidence = fallback.has(r.issue) && r.confidence === 'high' ? 'medium' : r.confidence;
    if (anyUnknown && confidence === 'high') confidence = 'medium';
    return {
      key: `auto-${i}`,
      issue: byRef.get(r.issue)!,
      minutes: r.minutes * scale,
      confidence,
      kind: r.kind,
      meetingId: r.kind === 'meeting' ? (r.meeting ?? undefined) : undefined,
      reason: r.reason,
      summary: r.summary,
    };
  });
}

export async function splitDay(inp: SplitInput, opts: ClaudeOptions): Promise<{ entries: Entry[]; costUsd?: number }> {
  if (inp.slots.length === 0) return { entries: [] };
  const res = await runClaude(buildSplitPrompt(inp), leanSplit(opts));
  return { entries: normalizeSplit(extractJson<RawEntry[]>(res.text), inp), costUsd: res.costUsd };
}

// ── Units path (days with the focus layer) ────────────────────────────────────────────────────────────────────

export interface UnitsSplitInput {
  date: string;
  units: Unit[];
  overlaps: Overlap[];
  meetings: Meeting[];
  issues: Issue[];
  fallbacks: Fallback[];
  precedents: Precedent[];
  selfEmail: string;
}

interface RawUnitEntry extends RawEntry {
  unit: string;
}

/** Fixed = the hand timer and units the person assigned: their minutes (minus meeting overlap) are not Claude's call. */
export const isFixed = (u: Unit) => (u.kind === 'hand' || u.kind === 'session' || u.kind === 'editor') && !!u.task?.issue;

const overlapOf = (key: string, overlaps: Overlap[]) => overlaps.filter((o) => o.unit === key).reduce((a, o) => a + o.minutes, 0);

/** Minutes Claude distributes: every undecided unit, plus the meeting overlap held by fixed units. */
export function decidedMinutes(units: Unit[], overlaps: Overlap[]): number {
  return units.reduce((a, u) => a + (isFixed(u) ? overlapOf(u.key, overlaps) : u.minutes), 0);
}

export function buildUnitsPrompt(inp: UnitsSplitInput): string {
  const meetings = inp.meetings
    .filter((m) => m.attended && !m.personal)
    .map((m) => ({ id: m.id, start: m.start, end: m.end, summary: m.summary, attendees: m.attendees }));
  const issues = inp.issues.map((i) => ({ ref: issueRef(i), title: i.title, assignees: i.assignees }));
  const fixed = inp.units.filter(isFixed).map((u) => ({ unit: u.key, task: u.task?.issue ? issueRef(u.task.issue) : u.task?.ref, title: u.title, notes: u.notes, overlapMinutes: overlapOf(u.key, inp.overlaps) }));
  const open = inp.units
    .filter((u) => !isFixed(u))
    .map((u) => ({ unit: u.key, kind: u.kind, title: u.title, minutes: u.minutes, cwd: u.cwd, prompts: u.prompts, files: u.files, notes: u.notes, meeting: u.meetingId, ...(u.hints?.length ? { timerHints: u.hints } : {}), ...(u.reviews?.length ? { reviews: u.reviews } : {}), ...(u.writer ? { reviewOf: u.writer } : {}) }));
  const total = decidedMinutes(inp.units, inp.overlaps);
  return `You assign one working day (${inp.date}) to the team's issues for a timesheet. Output ONLY a JSON array, no prose.

The person: ${inp.selfEmail || 'unknown'}.

Time was recorded in units. Each minute belongs to exactly one unit; nothing is counted twice.
- "session:<id>" = one Claude Code session in focus; its prompts are what the person typed in it.
- "editor:<folder>" = editing files in that folder; files = what was open.
- A session's files = files it wrote; reviews = minutes the person spent reviewing that output in the editor (already in its minutes): mention the review in its summary.
- A "Review · …" editor unit (reviewOf) = the person reviewed today the output of an earlier session (its name, first prompt and date in reviewOf; timerHints = the task that session had): choose its task from these and its files.
- "meeting:<id>" = an attended calendar meeting, minutes when nothing else was in focus.
- "hand:<task>" = the person's own timer.

Units to assign (each as a whole, to one issue; split a unit only when its prompts clearly cover two different issues):
${JSON.stringify(open)}

Fixed units (the person already decided the task; do not reassign them). Only their "overlapMinutes" — time they ran during a meeting — is yours to split between that task and the meeting:
${JSON.stringify(fixed)}

Meeting overlaps (minutes a unit was in focus while an attended meeting ran; decide how many of them belong to the meeting):
${JSON.stringify(inp.overlaps)}

Attended meetings:
${JSON.stringify(meetings)}

Candidate issues:
${JSON.stringify(issues)}

Fallback issues, each with what belongs on it in the person's own words:
${JSON.stringify(inp.fallbacks)}

Earlier corrections by the person (evidence → issue they chose instead of the proposal). Follow the pattern they show:
${JSON.stringify(inp.precedents)}

Principles:
- Decide what the work is FOR, not what it mentions. An issue that shares words with the work but has a different purpose is a weaker match than a fallback whose stated purpose fits the kind of work.
- A specific issue wins over a fallback only when the issue names the concrete thing being worked on.
- Judge a session by its prompts, never by its title (titles go stale). Issues assigned to other people are valid.
- Notes are the person's own words about that time: strong evidence, not a decision.
- "timerHints" = a timer that started automatically (branch switch, new session, resume) ran on that task during the unit: a weak hint, below the prompts.
- Meetings: the attendees' email domains compared with the person's own domain tell internal, external-partner and customer meetings apart; combine that with the meeting topic and the fallback purposes.

Output:
- One entry per (unit, issue). Meeting time: kind "meeting" with "meeting" = its id; all else kind "work". Overlap minutes you give to a meeting: an entry with that meeting's "unit" ("meeting:<id>").
- The minutes of all entries must add up to ${total}.
- "summary": one past-tense sentence, max 15 words, in the language of the issue title. "reason": the evidence, max 12 words.
- confidence = how sure you are that the issue is right (not whether it is a fallback): "high" = explicit issue reference, a meeting clearly about the issue, or an earlier correction with the same pattern; "medium" = the work clearly matches one issue, including a fallback whose stated purpose clearly fits; "low" = only when you are unsure: word similarity only, or a close call between candidates.

Schema: [{"unit": str, "issue": "<path#iid from the candidate or fallback list>", "minutes": int, "kind": "work"|"meeting", "meeting": "<id>"|null, "confidence": "high"|"medium"|"low", "reason": str, "summary": str}]`;
}

/** Fixed units become entries as they are; Claude's entries are scaled so everything adds up to the measured total. */
/** Code-made summaries (no Claude): the review of the session's output is named, folder only. */
const withReview = (summary: string, u: { reviews?: { folder: string }[]; writer?: { title?: string; date: string } }) =>
  u.writer ? `${summary.replace(/\.?$/, '.')} Review of "${u.writer.title ?? 'session'}" output (${u.writer.date}): ${u.reviews?.map((r) => r.folder).join(', ') ?? ''}.`
  : u.reviews?.length ? `${summary.replace(/\.?$/, '.')} Review: ${u.reviews.map((r) => r.folder).join(', ')}.` : summary;

export function normalizeUnits(raw: RawUnitEntry[], inp: UnitsSplitInput): Entry[] {
  const fixed: Entry[] = inp.units.filter(isFixed).flatMap((u, i) => {
    const minutes = u.minutes - overlapOf(u.key, inp.overlaps);
    if (minutes <= 0 || !u.task?.issue) return [];
    return [
      {
        key: `fixed-${i}`,
        issue: u.task.issue,
        minutes,
        confidence: 'high' as const,
        kind: 'work' as const,
        reason: u.kind === 'hand' ? 'your hand timer' : 'assigned by you',
        summary: withReview(u.notes.join(' ') || `Work on ${u.task.issue.title}.`, u),
      },
    ];
  });
  const byRef = new Map([...inp.issues, ...inp.units.flatMap((u) => (u.task?.issue ? [u.task.issue] : []))].map((i) => [issueRef(i), i]));
  const fallback = new Set(inp.fallbacks.map((f) => f.ref));
  const valid = raw.filter((r) => byRef.has(r.issue) && r.minutes > 0);
  const anyUnknown = raw.some((r) => !byRef.has(r.issue));
  const sum = valid.reduce((a, r) => a + r.minutes, 0);
  const scale = sum > 0 ? decidedMinutes(inp.units, inp.overlaps) / sum : 0;
  const decided: Entry[] = valid.map((r, i) => {
    let confidence: Confidence = fallback.has(r.issue) && r.confidence === 'high' ? 'medium' : r.confidence;
    if (anyUnknown && confidence === 'high') confidence = 'medium';
    return {
      key: `auto-${i}`,
      issue: byRef.get(r.issue)!,
      minutes: r.minutes * scale,
      confidence,
      kind: r.kind,
      meetingId: r.kind === 'meeting' ? (r.meeting ?? undefined) : undefined,
      reason: r.reason,
      summary: r.summary,
    };
  });
  return [...fixed, ...decided];
}

export async function splitUnits(inp: UnitsSplitInput, opts: ClaudeOptions): Promise<{ entries: Entry[]; costUsd?: number }> {
  if (decidedMinutes(inp.units, inp.overlaps) === 0) return { entries: normalizeUnits([], inp) };
  const res = await runClaude(buildUnitsPrompt(inp), leanSplit(opts));
  return { entries: normalizeUnits(extractJson<RawUnitEntry[]>(res.text), inp), costUsd: res.costUsd };
}

/** The split needs no tools: run it lean (see ClaudeOptions.lean); model from worklog.splitModel (default opus). */
export function leanSplit(opts: ClaudeOptions & { splitModel?: string }): ClaudeOptions {
  return {
    ...opts,
    allowedTools: [],
    lean: { model: opts.splitModel ?? 'opus', effort: opts.splitEffort, systemPrompt: 'You split a working day into timesheet entries. Answer only with the JSON requested.' },
  };
}

/**
 * Close day without Claude: what the person already decided (timer with a task, assigned units, entered time with a
 * task) stays as it is; everything else lands on the first fallback issue, low, for the person to set with ✎.
 */
export function unitsWithoutClaude(units: Unit[], issues: Issue[], fallbacks: Fallback[]): Entry[] {
  const fb = issues.find((i) => issueRef(i) === fallbacks[0]?.ref) ?? issues[0];
  return units
    .filter((u) => u.minutes > 0)
    .flatMap((u, i) => {
      const decided = u.task?.issue;
      const issue = decided ?? fb;
      if (!issue) return [];
      return [
        {
          key: `nc-${i}`,
          issue,
          minutes: u.minutes,
          confidence: decided ? ('high' as const) : ('low' as const),
          kind: u.kind === 'meeting' ? ('meeting' as const) : ('work' as const),
          meetingId: u.meetingId,
          reason: decided ? (u.kind === 'hand' ? 'your hand timer' : 'assigned by you') : `Claude unavailable — choose the task with ✎ (${u.title})`,
          summary: withReview(u.notes.join(' ') || u.title, u),
        },
      ];
    });
}
