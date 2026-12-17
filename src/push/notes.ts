/**
 * INTEGRATION — progress notes to the issue tracker, posted by the agent through its issue MCP server
 * (see integrations/mcp.ts). For another tracker, change the tool and its arguments in the prompt below.
 */
import { runClaude, ClaudeOptions } from '../claude';
import { issueTools } from '../integrations/mcp';
import { Entry, Issue, issueRef } from '../types';

export interface NoteItem {
  project: string;
  iid: number;
  body: string;
}

/** Posts one short progress note per issue through the user's issue MCP server (worklog.mcp.issueServer). */
export async function postNotes(notes: NoteItem[], opts: ClaudeOptions): Promise<string> {
  if (notes.length === 0) return 'no notes';
  const tool = issueTools(opts.mcp).createIssueNote;
  const prompt = `For each item below call ${tool} with project_id = the URL-encoded project path, issue_iid = iid, body = body (verbatim). Then output ONLY a JSON array [{"project": str, "iid": int, "ok": bool, "error": str|null}].
${JSON.stringify(notes)}`;
  const res = await runClaude(prompt, { ...opts, allowedTools: [tool] });
  return res.text;
}

/**
 * Why a task gets no GitLab comment at this push, or undefined when it gets one. The review shows the reason on each task
 * and the push applies the same rule (which tasks are commented was not visible before the push).
 */
export function noCommentReason(issue: Issue, entries: Pick<Entry, 'kind'>[], fallbackRefs: string[], commentedToday: Set<string>): string | undefined {
  if (!entries.length) return 'nothing pushed';
  if (fallbackRefs.includes(issueRef(issue))) return 'catch-all task';
  if (!entries.some((e) => e.kind !== 'meeting' && e.kind !== 'prep')) return 'meetings and prep only';
  if (commentedToday.has(issueRef(issue))) return 'commented at an earlier push today';
  return undefined;
}

/** A progress comment only on a specific issue with real work on it: not on fallback issues, not for meeting/prep time alone. */
export function commentWorthy(issue: Issue, entries: Pick<Entry, 'kind'>[], fallbackRefs: string[]): boolean {
  return noCommentReason(issue, entries, fallbackRefs, new Set()) === undefined;
}
