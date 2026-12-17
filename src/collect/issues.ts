/**
 * INTEGRATION — GitLab REST: candidate issues for the day close when a GitLab token is set (day/close.ts). Without a
 * token the day close loads them through the agent's issue MCP server instead (collect/remote.ts → collectIssues()).
 * Also used by setup (setup/setup.ts) and the project issue cache (tracker/projectIssues.ts). See tracker/model.ts.
 */
import { toTaskIssue } from '../tracker/model';
import { Issue } from '../types';

async function get(base: string, token: string, p: string): Promise<any> {
  const r = await fetch(`${base}/api/v4${p}`, { headers: { 'PRIVATE-TOKEN': token } });
  if (!r.ok) throw new Error(`GitLab ${r.status} on ${p.split('?')[0]}`);
  return r.json();
}

/**
 * Candidate issues for the split straight from the GitLab API (a few seconds, no Claude):
 * open issues of the configured projects (all assignees), my assigned issues and the fallback issues.
 * Reports how many requests failed, so a GitLab outage is not mistaken for "no tasks".
 */
export async function candidateIssuesChecked(
  base: string,
  token: string,
  projects: string[],
  fallbackRefs: string[],
): Promise<{ issues: Issue[]; failed: number; total: number }> {
  let failed = 0;
  let total = 0;
  const req = (p: string) => {
    total++;
    return get(base, token, p).catch(() => {
      failed++;
      return [];
    });
  };
  const pages = (proj: string) => Promise.all([1, 2, 3].map((page) => req(`/projects/${encodeURIComponent(proj)}/issues?state=opened&per_page=100&page=${page}`)));
  const lists = await Promise.all([
    ...projects.map((p) => pages(p).then((x) => x.flat())),
    req('/issues?scope=assigned_to_me&state=opened&per_page=100'),
    ...fallbackRefs.map((ref) => {
      const [proj, iid] = ref.split('#');
      return req(`/projects/${encodeURIComponent(proj)}/issues/${iid}`).then((x) => (Array.isArray(x) ? x : [x]));
    }),
  ]);
  const byId = new Map<number, Issue>();
  for (const r of lists.flat()) {
    const i = toTaskIssue(r);
    byId.set(i.id, { id: i.id, iid: i.iid, project: i.project, title: i.title, assignees: i.assignees, webUrl: i.webUrl, epic: i.epic });
  }
  return { issues: [...byId.values()], failed, total };
}

export async function candidateIssues(base: string, token: string, projects: string[], fallbackRefs: string[]): Promise<Issue[]> {
  return (await candidateIssuesChecked(base, token, projects, fallbackRefs)).issues;
}
