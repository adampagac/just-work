import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl, dayDir, readJson, readJsonl } from '../store';
import { localDate, minuteOfDay } from '../time';
import { Entry, issueRef } from '../types';
import { rounded } from './rounding';

/**
 * One push of (a part of) a day. Pushes are final and only ever add time; a day can have several rounds.
 * Everything tracked before `cutoff` is sealed: it was in this or an earlier round and is never counted again.
 */
export interface PushRound {
  at: string;
  cutoff: string;
  minutesByIssue: Record<string, number>;
  /** Issues (path#iid) that got a progress comment in this round. */
  commented: string[];
  /** Entered time (`manual:<ts>`) and preps (`prep:<ts>`) this round reviewed, crossed out or not: never offered again. */
  manualIds: string[];
  /** Closed without pushing: sealed here, nothing sent to the timesheet or the issue tracker. */
  local?: boolean;
}

const roundsFile = (root: string, date: string) => path.join(dayDir(root, date), 'pushes.jsonl');

/** Before 0.8.0 a day had one push in `pushed.json`; it counts as round 1 with its push time as cutoff. */
function legacyRound(dir: string, legacy: { at: string; notes?: unknown }): PushRound {
  let commented: string[] = [];
  try {
    const t = typeof legacy.notes === 'string' ? legacy.notes : JSON.stringify(legacy.notes ?? '');
    const m = t.match(/\[[\s\S]*\]/);
    if (m) commented = JSON.parse(m[0]).filter((x: any) => x?.ok).map((x: any) => issueRef(x));
  } catch {
    // the notes answer is free text when it failed; nothing was commented then
  }
  const prop = readJson<{ entries?: Entry[] }>(path.join(dir, 'proposal-round-1.json')) ?? readJson<{ entries?: Entry[] }>(path.join(dir, 'proposal.json'));
  const minutesByIssue: Record<string, number> = {};
  const manualIds: string[] = [];
  if (prop?.entries) {
    const r = rounded(prop.entries);
    for (const e of prop.entries) {
      const m = r.get(e.key) ?? 0;
      if (m <= 0) continue;
      minutesByIssue[String(e.issue.id)] = (minutesByIssue[String(e.issue.id)] ?? 0) + m;
      if (e.key.startsWith('manual:')) manualIds.push(e.key);
    }
  }
  return { at: legacy.at, cutoff: legacy.at, minutesByIssue, commented, manualIds };
}

/** All push rounds of a day, oldest first. */
export function readRounds(root: string, date: string): PushRound[] {
  const dir = dayDir(root, date);
  const rounds = readJsonl<Partial<PushRound> & { at: string; cutoff: string }>(dir, 'pushes').map(
    (r): PushRound => ({ ...r, minutesByIssue: r.minutesByIssue ?? {}, commented: r.commented ?? [], manualIds: r.manualIds ?? [] }),
  );
  const legacy = readJson<{ at: string; notes?: unknown }>(path.join(dir, 'pushed.json'));
  if (legacy?.at && !rounds.some((r) => r.at === legacy.at)) rounds.push(legacyRound(dir, legacy));
  return rounds.sort((a, b) => a.at.localeCompare(b.at));
}

export const sealedUntil = (root: string, date: string): string | undefined => readRounds(root, date).at(-1)?.cutoff;

/** Minutes sealed by all rounds (pushed or closed locally). */
export const pushedMinutes = (rounds: PushRound[]) => rounds.reduce((a, r) => a + Object.values(r.minutesByIssue).reduce((x, y) => x + y, 0), 0);

/** How the sealed part ended: every round pushed, every round closed locally, or both. */
export const sealKind = (rounds: PushRound[]): 'pushed' | 'local' | 'mixed' =>
  rounds.every((r) => !r.local) ? 'pushed' : rounds.every((r) => r.local) ? 'local' : 'mixed';

export const pushedManualIds = (rounds: PushRound[]) => new Set(rounds.flatMap((r) => r.manualIds));

export const commentedRefs = (rounds: PushRound[]) => new Set(rounds.flatMap((r) => r.commented));

/** Minute of `date` from which time is open: 0 = nothing sealed, 1440 = the whole day sealed. */
export function sealMinute(date: string, cutoff?: string): number {
  if (!cutoff) return 0;
  const d = localDate(new Date(cutoff));
  if (d < date) return 0;
  if (d > date) return 24 * 60;
  return minuteOfDay(new Date(cutoff));
}

/** Records a round and files its review as proposal-round-N.json, so reopening never shows a pushed review. */
export function recordRound(root: string, date: string, round: PushRound) {
  appendJsonl(roundsFile(root, date), round);
  const dir = dayDir(root, date);
  const n = readRounds(root, date).length;
  const open = path.join(dir, 'proposal.json');
  if (fs.existsSync(open)) fs.renameSync(open, path.join(dir, `proposal-round-${n}.json`));
}

/** Notes the progress comments of a round once they are posted (the round is sealed before, right after the timesheet push). */
export function markCommented(root: string, date: string, at: string, refs: string[]) {
  if (!refs.length) return;
  const file = roundsFile(root, date);
  if (!fs.existsSync(file)) return;
  const text = fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => {
      try {
        const r = JSON.parse(line);
        return r?.at === at ? JSON.stringify({ ...r, commented: [...new Set([...(r.commented ?? []), ...refs])] }) : line;
      } catch {
        return line;
      }
    })
    .join('\n');
  fs.writeFileSync(file, text);
}

/** A review from before 0.8.0 that was pushed (no `since`, a pushed.json beside it) is filed as round 1. */
export function retireLegacyProposal(root: string, date: string) {
  const dir = dayDir(root, date);
  const open = path.join(dir, 'proposal.json');
  const round1 = path.join(dir, 'proposal-round-1.json');
  if (!fs.existsSync(path.join(dir, 'pushed.json')) || !fs.existsSync(open) || fs.existsSync(round1)) return;
  if (readJson<{ since?: string }>(open)?.since) return;
  fs.renameSync(open, round1);
}

/** Issues whose time in this round deserves a comment, minus the ones already commented today. */
export const notYetCommented = (refs: string[], rounds: PushRound[]) => {
  const done = commentedRefs(rounds);
  return refs.filter((r) => !done.has(r));
};

export const refOf = (e: Pick<Entry, 'issue'>) => issueRef(e.issue);
