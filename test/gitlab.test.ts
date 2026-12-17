import { describe, expect, it } from 'vitest';
import { linkMr, summarize, TaskIssue } from '../src/tracker/model';
import { Issue } from '../src/types';

const issue = (iid: number, priority: string, epic?: string, state = 2): TaskIssue => ({
  id: iid,
  iid,
  project: 'g/p',
  title: `t-${iid} — Task ${iid}`,
  priority,
  iteration: { state, start: '2026-10-18', due: '2026-10-24' },
  epic: epic ? { iid: 1, title: epic } : undefined,
  summary: '',
  webUrl: '',
});

describe('summarize', () => {
  it('takes the first real sentence, skipping headings and empty template lines', () => {
    expect(summarize('### Goal\n\nOne map of the core platform functions.\n\n### Detail\n\nx')).toBe('One map of the core platform functions.');
    expect(summarize('### Goal\n\n\n### Acceptance criteria\n\n- [ ]\n\n### Detail\n\n**Description:** Text here')).toBe('Description: Text here');
    expect(summarize('')).toBe('');
    expect(summarize('a'.repeat(300)).length).toBe(140);
  });
});

describe('linkMr', () => {
  const known: Issue[] = [
    { id: 10, iid: 552, project: 'g/p', title: 't-478 — Check the download' },
    { id: 11, iid: 12, project: 'g/p', title: 'Other' },
  ];
  const mr = (o: Partial<{ title: string; branch: string; description: string }>) => ({ project: 'g/p', title: 'x', branch: 'b', description: '', ...o });
  it('prefers the closing issue from the API', () => {
    expect(linkMr(mr({}), known, [known[1]])?.id).toBe(11);
  });
  it('reads "Closes #N", a t-number, or a numbered branch', () => {
    expect(linkMr(mr({ description: 'Closes #552' }), known)?.id).toBe(10);
    expect(linkMr(mr({ branch: 'feature/t-478-export' }), known)?.id).toBe(10);
    expect(linkMr(mr({ branch: '12-fix' }), known)?.id).toBe(11);
    expect(linkMr(mr({ description: 'Follows up on t-478.' }), known)?.id).toBe(10);
    expect(linkMr(mr({ branch: 'main' }), known)).toBeUndefined();
  });
});

describe('issue link', () => {
  it("uses GitLab's own address, else builds the current work-item address", async () => {
    const { issueUrl } = await import('../src/tracker/url');
    const p = 'acme/projects/portal/docs';
    expect(issueUrl({ id: 1, iid: 541, project: p, title: 'x', webUrl: `https://gitlab.com/${p}/-/work_items/541` })).toBe(`https://gitlab.com/${p}/-/work_items/541`);
    expect(issueUrl({ id: 1, iid: 541, project: p, title: 'x' }, 'https://gitlab.com/')).toBe(`https://gitlab.com/${p}/-/work_items/541`);
  });
});
