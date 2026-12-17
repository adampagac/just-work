/**
 * INTEGRATION BOUNDARY — issue tracker, direct REST part (reference: GitLab API v4 with a personal access token).
 *
 * The task picker and the links talk to GitLab directly for speed (read only): poller.ts (my tasks and merge requests,
 * every worklog.refreshMinutes), projectIssues.ts (open issues of my projects), mrLinks.ts (earlier MR → task links),
 * url.ts and token.ts. The agent-side part (loading candidates for the day split, posting notes)
 * goes through the issue MCP server, see integrations/mcp.ts. For another tracker keep the shapes in this file
 * (TaskIssue, MergeRequest) and the Issue type in ../types.ts, and replace the HTTP calls. See AGENTS.md →
 * "Swap the issue tracker".
 */
import { Issue } from '../types';

/** Default of `worklog.gitlabTokenEnv` (also in package.json): the environment variable read when no token is saved. */
export const DEFAULT_TOKEN_ENV = 'GITLAB_TOKEN';

export interface TaskIssue extends Issue {
  priority: string; // label value after "priority::", "" when none
  iteration?: { state: number; start: string; due: string }; // state 2 = current
  summary: string;
  webUrl: string;
}

export interface MergeRequest {
  id: number;
  iid: number;
  project: string;
  title: string;
  role: 'assignee' | 'reviewer' | 'author';
  branch: string;
  webUrl: string;
  issue?: Issue; // the task the MR came from, when traceable
  projectId?: number;
  updatedAt?: string;
  description?: string; // first 400 chars, for the link suggestion
  /** The person picked this task for the MR (stored override); wins over every other link. */
  chosen?: boolean;
  /** Claude's suggestion for an unlinked MR: shown, never linked automatically. */
  suggestion?: { issue: Issue; reason: string };
}

export interface TaskSnapshot {
  at: string; // tasks refreshed
  mrsAt?: string; // merge requests refreshed
  issues: TaskIssue[];
  fallbacks: TaskIssue[];
  mrs: MergeRequest[];
}

/** First meaningful sentence(s) of an issue description: skips headings, checkboxes and empty template lines. */
export function summarize(description: string, max = 140): string {
  for (const block of (description ?? '').split(/\n\s*\n/)) {
    const text = block
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !/^[-*]\s*\[[ x]?\]\s*$/i.test(l) && !/^\*\*[^*]+\*\*:?$/.test(l))
      .join(' ')
      .replace(/[*_`]/g, '')
      .trim();
    if (text.length > 3) return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
  }
  return '';
}

export function toTaskIssue(r: any): TaskIssue {
  const label = (r.labels ?? []).find((l: string) => l.startsWith('priority::'));
  return {
    id: r.id,
    iid: r.iid,
    project: String(r.references?.full ?? '').replace(/#\d+$/, ''),
    title: r.title,
    assignees: (r.assignees ?? []).map((a: any) => a.username),
    priority: label ? label.slice('priority::'.length) : '',
    iteration: r.iteration ? { state: r.iteration.state, start: r.iteration.start_date, due: r.iteration.due_date } : undefined,
    epic: r.epic ? { id: r.epic.id, iid: r.epic.iid, title: r.epic.title } : undefined,
    summary: summarize(r.description ?? ''),
    webUrl: r.web_url,
  };
}

/**
 * The task an MR came from, without extra requests: "Closes/Fixes/Resolves #N" or a bare "#N" in its description,
 * a "t-NNN" in its branch, title or description, or an issue number starting its branch. `closesIssues` (from the API) wins when given.
 */
export function linkMr(mr: { project: string; title: string; branch: string; description: string }, known: Issue[], closesIssues: Issue[] = []): Issue | undefined {
  if (closesIssues.length) return closesIssues[0];
  const inProject = (iid: number) => known.find((i) => i.project === mr.project && i.iid === iid);
  const closes = mr.description.match(/(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/i) ?? mr.description.match(/(?:^|\s)#(\d+)\b/);
  if (closes && inProject(Number(closes[1]))) return inProject(Number(closes[1]));
  const t = `${mr.branch} ${mr.title} ${mr.description}`.match(/(?:^|[^a-z])t-(\d+)/i);
  if (t) {
    const hit = known.find((i) => i.title.startsWith(`t-${t[1]} `));
    if (hit) return hit;
  }
  const n = mr.branch.match(/^(\d{1,5})-/);
  return n ? inProject(Number(n[1])) : undefined;
}
