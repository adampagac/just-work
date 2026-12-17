import { readIssues } from '../cache';
import { TASK_URL_AT_START, urlKind } from '../integrations/taskUrl';
import { readProjectIssues } from '../tracker/projectIssues';
import { MergeRequest } from '../tracker/model';
import { readSnapshot } from '../tracker/poller';
import { localDate } from '../time';
import { assignments } from '../timer/log';
import { TaskRef } from '../timer/state';
import { TimerStore } from '../timer/store';
import { Issue, issueRef } from '../types';

/**
 * Convention with other tools that start agent sessions (e.g. a task extension), with no integration between
 * them: a session whose FIRST prompt STARTS with an issue or merge-request URL counts to that task (URL shape:
 * integrations/taskUrl.ts).
 * An MR URL counts to the task the MR is linked to. Only a URL at the very start counts, so a prompt that merely
 * mentions an issue later in its text is never assigned.
 */

export function taskFromPrompt(text: string, issues: Issue[], mrs: Pick<MergeRequest, 'project' | 'iid' | 'issue'>[]): TaskRef | undefined {
  const m = text.match(TASK_URL_AT_START);
  if (!m) return undefined;
  const { project, kind = '', n } = m.groups ?? {};
  if (!project || !n) return undefined;
  const iid = Number(n);
  const issue = urlKind(kind) === 'merge'
    ? mrs.find((x) => x.project === project && x.iid === iid)?.issue
    : issues.find((x) => x.project === project && x.iid === iid);
  return issue ? { ref: issueRef(issue), title: issue.title, issue } : undefined;
}

/**
 * Called for every live prompt. Acts only on the session's first typed prompt as recorded in its transcript
 * (`first`, see promptWatch), so a resumed session or a first prompt this window missed never assigns from a later
 * prompt. Never overrides an assignment that already exists (a sidebar click, a ✎ choice); the day review keeps the
 * final word. Several windows may each assign the same task: harmless.
 */
export function assignFromFirstPrompt(root: string, store: TimerStore, p: { session: string; text: string; ts: string; first?: boolean }): TaskRef | undefined {
  if (!p.first) return undefined;
  const day = localDate(new Date(p.ts));
  const key = `session:${p.session}`;
  if (assignments(store.dayEvents(day))[key]) return undefined;
  const snap = readSnapshot(root);
  const issues = [...(snap?.issues ?? []), ...(snap?.fallbacks ?? []), ...readIssues(root), ...readProjectIssues(root)];
  const task = taskFromPrompt(p.text, issues, snap?.mrs ?? []);
  if (task) store.log(day, { ts: p.ts, type: 'assign', key, task });
  return task;
}
