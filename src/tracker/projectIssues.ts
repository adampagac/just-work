/** INTEGRATION — GitLab REST: open issues of the configured projects. See tracker/model.ts. */
import * as fs from 'fs';
import * as path from 'path';
import { candidateIssues } from '../collect/issues';
import { readJson, writeJson } from '../store';
import { Issue, issueRef } from '../types';
import { learnEpics } from '../ui/taskColor';

const file = (root: string) => path.join(root, 'project-issues.json');
export const PROJECT_ISSUES_MAX_AGE = 10 * 60_000;

/** Open issues of my projects (all assignees), cached; the picker and the MR suggestions use them. */
export const readProjectIssues = (root: string): Issue[] => readJson<{ at: string; issues: Issue[] }>(file(root))?.issues ?? [];

export function projectIssuesAge(root: string): number {
  try {
    return Date.now() - fs.statSync(file(root)).mtimeMs;
  } catch {
    return Infinity;
  }
}

/** Refreshes the cache when older than `maxAge` (or forced); on any GitLab failure the cache stays as it was. */
export async function loadProjectIssues(
  root: string,
  gitlab: { base: string; token: string } | undefined,
  projects: string[],
  fallbackRefs: string[],
  force = false,
  maxAge = PROJECT_ISSUES_MAX_AGE,
): Promise<Issue[]> {
  if (!gitlab || (!force && projectIssuesAge(root) < maxAge)) return readProjectIssues(root);
  try {
    const issues = await candidateIssues(gitlab.base, gitlab.token, projects, fallbackRefs);
    if (issues.length) writeJson(file(root), { at: new Date().toISOString(), issues }), learnEpics(root, issues);
    return issues.length ? issues : readProjectIssues(root);
  } catch {
    return readProjectIssues(root);
  }
}

/** Picker sections: my tasks first, then the other open tasks of my projects, without repeating one. */
export function pickerSections(mine: Issue[], project: Issue[], exclude: string[] = []): { mine: Issue[]; others: Issue[] } {
  const seen = new Set(exclude);
  const take = (list: Issue[]) =>
    list.filter((i) => {
      const r = issueRef(i);
      if (seen.has(r)) return false;
      seen.add(r);
      return true;
    });
  const m = take(mine);
  return { mine: m, others: take(project) };
}
