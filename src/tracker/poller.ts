/** INTEGRATION — GitLab REST: my open tasks for the panel. See tracker/model.ts. */
import * as fs from 'fs';
import * as path from 'path';
import { writeIssues } from '../cache';
import { readJson, writeJson } from '../store';
import { learnEpics } from '../ui/taskColor';
import { Issue } from '../types';
import { linkMr, MergeRequest, TaskIssue, TaskSnapshot, toTaskIssue } from './model';
import { mrKey, readOverrides, resolveLink } from './mrLinks';

export const snapshotFile = (root: string) => path.join(root, 'tasks.json');
export const readSnapshot = (root: string) => readJson<TaskSnapshot>(snapshotFile(root));
export const writeSnapshot = (root: string, s: TaskSnapshot) => writeJson(snapshotFile(root), s);

/**
 * MR → task links chosen while this refresh ran: read again right before writing, so a refresh that started earlier
 * does not write its older copy over a link the person just made.
 */
export const withChosenLinks = (mrs: MergeRequest[], overrides: Record<string, Issue>) =>
  mrs.map((m) => {
    const o = overrides[mrKey(m)];
    return o ? { ...m, issue: o, chosen: true } : m;
  });

/** Linked-issue lookups per MR, kept until the MR changes (one extra request per changed MR, not per minute). */
const mrLinks = new Map<string, { updated: string; issues: Issue[] }>();

async function get(base: string, token: string, p: string): Promise<any> {
  const r = await fetch(`${base}/api/v4${p}`, { headers: { 'PRIVATE-TOKEN': token } });
  if (!r.ok) throw new Error(`GitLab ${r.status} on ${p.split('?')[0]}`);
  return r.json();
}

/**
 * One light refresh: assigned open issues (1 request), fallback issues (only when missing),
 * MRs assigned to me, reviewed by me or created by me (3 requests), plus the closing-issue lookup for MRs that changed.
 */
export async function poll(root: string, base: string, token: string, fallbackRefs: string[], what: 'tasks' | 'mrs' | 'all' = 'all'): Promise<TaskSnapshot> {
  const prev = readSnapshot(root);
  const doTasks = what !== 'mrs' || !prev;
  const doMrs = what !== 'tasks' || !prev;
  const issues: TaskIssue[] = doTasks ? (await get(base, token, '/issues?scope=assigned_to_me&state=opened&per_page=100&order_by=relative_position&sort=asc')).map(toTaskIssue) : prev!.issues;

  let fallbacks = prev?.fallbacks ?? [];
  if (fallbacks.length !== fallbackRefs.length) {
    fallbacks = [];
    for (const ref of fallbackRefs) {
      const [proj, iid] = ref.split('#');
      try {
        fallbacks.push(toTaskIssue(await get(base, token, `/projects/${encodeURIComponent(proj)}/issues/${iid}`)));
      } catch {
        // a wrong ref in settings must not stop the refresh
      }
    }
  }

  const me = (prev as any)?.me ?? (await get(base, token, '/user')).username;
  const [assigned, reviewing, authored] = !doMrs ? [[], [], []] : await Promise.all([
    get(base, token, '/merge_requests?scope=assigned_to_me&state=opened&per_page=50'),
    get(base, token, `/merge_requests?scope=all&reviewer_username=${encodeURIComponent(me)}&state=opened&per_page=50`),
    get(base, token, '/merge_requests?scope=created_by_me&state=opened&per_page=50'),
  ]);
  const known: Issue[] = [...issues, ...fallbacks];
  const overrides = readOverrides(root);
  const mrs: MergeRequest[] = [];
  const seen = new Set<number>();
  for (const [list, role] of [[assigned, 'assignee'], [reviewing, 'reviewer'], [authored, 'author']] as const) {
    for (const m of list) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const project = String(m.references?.full ?? '').replace(/!\d+$/, '');
      const key = `${m.project_id}!${m.iid}`;
      let cached = mrLinks.get(key);
      if (!cached || cached.updated !== m.updated_at) {
        let closes: Issue[] = [];
        try {
          closes = (await get(base, token, `/projects/${m.project_id}/merge_requests/${m.iid}/closes_issues`)).map(toTaskIssue);
        } catch {
          // not traceable through the API; fall back to text links
        }
        const t = `${m.source_branch} ${m.title} ${m.description ?? ''}`.match(/(?:^|[^a-z])t-(\d+)/i);
        if (!closes.length && t && !known.some((i) => i.title.startsWith(`t-${t[1]} `))) {
          // A task number of an issue that is not mine: title search in the projects my issues live in
          // (the instance-wide search answers 500 after ~16 s). Cached until the MR changes.
          for (const proj of [...new Set(known.map((i) => i.project))]) {
            try {
              const found = await get(base, token, `/projects/${encodeURIComponent(proj)}/issues?state=opened&in=title&search=${encodeURIComponent(`t-${t[1]}`)}&per_page=5`);
              const hit = found.find((x: any) => String(x.title).startsWith(`t-${t[1]} `));
              if (hit) {
                closes = [toTaskIssue(hit)];
                break;
              }
            } catch {
              // this project is not searchable; try the next
            }
          }
        }
        cached = { updated: m.updated_at, issues: closes };
        mrLinks.set(key, cached);
      }
      const link = resolveLink(
        mrKey({ projectId: m.project_id, project, iid: m.iid }),
        overrides,
        linkMr({ project, title: m.title, branch: m.source_branch, description: m.description ?? '' }, known, cached.issues),
      );
      mrs.push({
        id: m.id,
        iid: m.iid,
        project,
        projectId: m.project_id,
        updatedAt: m.updated_at,
        description: String(m.description ?? '').slice(0, 400),
        title: m.title,
        role,
        branch: m.source_branch,
        webUrl: m.web_url,
        issue: link.issue,
        chosen: link.chosen,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const snap: TaskSnapshot & { me: string } = {
    at: doTasks ? nowIso : prev!.at,
    mrsAt: doMrs ? nowIso : prev!.mrsAt ?? prev!.at,
    issues, // GitLab's manual order
    fallbacks,
    mrs: withChosenLinks(doMrs ? mrs : (readSnapshot(root) ?? prev!).mrs, readOverrides(root)),
    me,
  };
  writeJson(snapshotFile(root), snap);
  learnEpics(root, [...issues, ...fallbacks]);
  const pickable = new Map<number, Issue>();
  for (const i of [...issues, ...fallbacks, ...snap.mrs.flatMap((m) => (m.issue ? [m.issue] : []))]) pickable.set(i.id, i);
  writeIssues(root, [...pickable.values()]);
  return snap;
}

/** Which parts are older than `ms` (another window may have refreshed them already). */
export function staleParts(root: string, ms: number): { tasks: boolean; mrs: boolean } {
  const s = readSnapshot(root);
  const old = (iso?: string) => !iso || Date.now() - new Date(iso).getTime() > ms;
  return { tasks: old(s?.at), mrs: old(s?.mrsAt ?? s?.at) };
}

/** True when another window refreshed less than `ms` ago, so this one skips. */
export function freshEnough(root: string, ms: number): boolean {
  try {
    return Date.now() - fs.statSync(snapshotFile(root)).mtimeMs < ms;
  } catch {
    return false;
  }
}
