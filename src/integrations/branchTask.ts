/**
 * INTEGRATION — which task a git branch names (reference: GitLab remotes, `t-123` task numbers, an issue number in
 * the branch). Used by auto/triggers.ts to suggest the task when you switch branches. Another tracker: change both
 * functions here (e.g. a Jira key ABC-123 in the branch name), keep their signatures.
 */
import { Issue } from '../types';

/** GitLab project path from a remote URL (ssh or https). */
export function projectFromRemote(url: string): string | undefined {
  const m = url.match(/^(?:ssh:\/\/)?git@[^:/]+[:/](.+?)(?:\.git)?$/) ?? url.match(/^https?:\/\/[^/]+\/(.+?)(?:\.git)?$/);
  return m?.[1];
}

/** Issue named by a branch: "t-478-…" by task number in the title, else a 2–5 digit number as iid in that project. */
export function issueFromBranch(branch: string, project: string | undefined, issues: Issue[]): Issue | undefined {
  const t = branch.match(/(?:^|[^a-z])t-(\d+)/i);
  if (t) {
    const hit = issues.find((i) => i.title.startsWith(`t-${t[1]} `) || i.title.startsWith(`t-${t[1]}—`));
    if (hit) return hit;
  }
  const n = branch.match(/(?:^|\D)(\d{2,5})(?:\D|$)/);
  if (!n) return undefined;
  const iid = Number(n[1]);
  const same = issues.filter((i) => i.iid === iid);
  return same.find((i) => i.project === project) ?? (same.length === 1 ? same[0] : undefined);
}
