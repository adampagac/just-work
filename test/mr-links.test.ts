import { describe, expect, it } from 'vitest';
import { MergeRequest, TaskIssue } from '../src/tracker/model';
import { mrKey, resolveLink } from '../src/tracker/mrLinks';
import { pickerSections } from '../src/tracker/projectIssues';
import { Issue } from '../src/types';

const issue = (iid: number, title = `t-${iid} — Task`, project = 'g/p'): Issue => ({ id: iid * 10, iid, project, title });
const mr = (id: number, o: Partial<MergeRequest> = {}): MergeRequest => ({
  id,
  iid: id,
  project: 'g/x',
  projectId: 7,
  updatedAt: `u${id}`,
  title: `MR ${id}`,
  role: 'author',
  branch: 'b',
  webUrl: '',
  ...o,
});

describe('picker sections', () => {
  it('shows my tasks first and other project tasks once, without repeating recent ones', () => {
    const s = pickerSections([issue(1), issue(2)], [issue(2), issue(3), issue(4)], ['g/p#4']);
    expect(s.mine.map((i) => i.iid)).toEqual([1, 2]);
    expect(s.others.map((i) => i.iid)).toEqual([3]);
  });
});

describe('a link made during a refresh survives it', () => {
  it('lays the chosen links over the MRs the refresh is about to write', async () => {
    const { withChosenLinks } = await import('../src/tracker/poller');
    const m = (id: number, issue?: Issue): any => ({ id, iid: id, project: 'g/p', projectId: 7, title: '', role: 'author', branch: '', webUrl: '', issue });
    const chosen: Issue = { id: 99, iid: 9, project: 'g/q', title: 'Picked' };
    const out = withChosenLinks([m(1), m(2, { id: 5, iid: 5, project: 'g/p', title: 'Auto' })], { [mrKey(m(1))]: chosen });
    expect(out[0]).toMatchObject({ issue: chosen, chosen: true });
    expect(out[1].issue?.iid).toBe(5);
    expect(out[1].chosen).toBeUndefined();
  });
});
