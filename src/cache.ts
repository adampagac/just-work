import * as fs from 'fs';
import * as path from 'path';
import { readJson, writeJson } from './store';
import { TaskRef } from './timer/state';
import { Issue, Meeting } from './types';

export const readIssues = (root: string) => readJson<Issue[]>(path.join(root, 'issues.json')) ?? [];
/** An empty list is never written: it would hide the last good one from the fallback. */
export const writeIssues = (root: string, issues: Issue[]) => void (issues.length && writeJson(path.join(root, 'issues.json'), issues));

/** The last calendar load problem of a day (cleared by a successful load). */
export const readCalendarProblem = (root: string, date: string) => readJson<{ at: string; error: string }>(path.join(root, `calendar-problem-${date}.json`));
export function writeCalendarProblem(root: string, date: string, error: string | undefined) {
  const f = path.join(root, `calendar-problem-${date}.json`);
  if (error) writeJson(f, { at: new Date().toISOString(), error });
  else fs.rmSync(f, { force: true });
}

/** When today's meetings were last loaded (file time), or undefined. */
export function meetingsLoadedAt(root: string, date: string): string | undefined {
  try {
    return fs.statSync(path.join(root, `meetings-${date}.json`)).mtime.toISOString();
  } catch {
    return undefined;
  }
}

/**
 * A calendar block with nobody else invited is focus work, not a meeting: it starts no meeting
 * timer, takes no call, counts no meeting time and is not listed as a meeting. Its minutes belong to the work done.
 * Personal events stay as they are (private time, owned by nobody).
 */
export const isFocusBlock = (m: Pick<Meeting, 'attendees' | 'personal'>, selfEmail?: string) =>
  !m.personal && !(m.attendees ?? []).some((a) => a.trim().toLowerCase() !== (selfEmail ?? '').trim().toLowerCase());

/** Meetings only: the cache keeps every calendar event, focus blocks are left out here (one place for every reader). */
export const withoutFocusBlocks = (meetings: Meeting[], selfEmail?: string) => meetings.filter((m) => !isFocusBlock(m, selfEmail));

export const readMeetings = (root: string, date: string) => {
  const all = readJson<Meeting[]>(path.join(root, `meetings-${date}.json`));
  return all && withoutFocusBlocks(all, readCalendarMeta(root, date)?.selfEmail);
};
export const writeMeetings = (root: string, date: string, m: Meeting[]) => writeJson(path.join(root, `meetings-${date}.json`), m);

/** Calendar account and owner e-mail of the cached day (the split uses the e-mail domain to tell meetings apart). */
export const readCalendarMeta = (root: string, date: string) => readJson<{ account: string; selfEmail: string }>(path.join(root, `calendar-meta-${date}.json`));
export const writeCalendarMeta = (root: string, date: string, meta: { account: string; selfEmail: string }) =>
  writeJson(path.join(root, `calendar-meta-${date}.json`), meta);

interface Recent {
  tasks: TaskRef[];
}

export const readRecent = (root: string): Recent => ({ tasks: readJson<Recent>(path.join(root, 'recent.json'))?.tasks ?? [] });

/** Remembers the last issue tasks. No task per folder: a folder says nothing about the task. */
export function rememberTask(root: string, task: TaskRef) {
  if (task.meetingId || task.ref === 'unassigned' || /^(call|mr):/.test(task.ref)) return;
  const r = readRecent(root);
  r.tasks = [task, ...r.tasks.filter((t) => t.ref !== task.ref)].slice(0, 8);
  writeJson(path.join(root, 'recent.json'), r);
}

/** The task last used in the folder that contains `cwd` (longest matching folder wins). */

/** First caller wins: lets several windows agree that only one of them reacts to an event. */
export function claim(root: string, key: string): boolean {
  const dir = path.join(root, 'locks');
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.writeFileSync(path.join(dir, key.replace(/[^\w.-]/g, '_')), new Date().toISOString(), { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

export function cleanLocks(root: string, maxAgeMs = 2 * 86_400_000) {
  const dir = path.join(root, 'locks');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > maxAgeMs) fs.rmSync(p, { force: true });
    } catch {
      // Another window removed it between readdir and stat.
    }
  }
}

/**
 * The periodic calendar reload is due when today has no meetings yet, or the last load is older than the refresh
 * interval and the person was active within the last 30 minutes: no loads through the night and none while
 * away.
 */
export function calendarDue(loadedAt: string | undefined, lastActive: string | undefined, nowMs: number, refreshMs: number): boolean {
  if (!loadedAt) return true;
  if (nowMs - new Date(loadedAt).getTime() <= refreshMs - 10_000) return false;
  return !!lastActive && nowMs - new Date(lastActive).getTime() <= 30 * 60_000;
}

/** Failed calendar loads, kept for diagnosis (a success clears only the day's problem, not this log). */
export const logCalendarError = (root: string, error: string) =>
  fs.appendFileSync(path.join(root, 'calendar-errors.jsonl'), JSON.stringify({ ts: new Date().toISOString(), error }) + '\n');

