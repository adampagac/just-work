import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { proposeDay } from '../src/day/close';
import { Issue } from '../src/types';

// Claude's GitLab tool without a token answers "no issues"; the split can be up or down.
const claude = vi.hoisted(() => ({ splitDown: false }));
vi.mock('../src/claude', async (orig) => ({
  ...(await orig<typeof import('../src/claude')>()),
  runClaude: async (prompt: string) => {
    if (prompt.includes('mcp__gitlab-rest')) return { text: '{"issues": []}' };
    if (claude.splitDown) throw new Error('claude -p failed: API Error: Connection refused');
    return { text: '[]' };
  },
}));

const D = '2026-10-29';
const issue: Issue = { id: 1, iid: 2, project: 'g/p', title: 'Meetings', assignees: [] };
function day(savedIssues: Issue[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-notasks-'));
  const dir = path.join(root, 'days', D);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'focus.jsonl'), JSON.stringify({ ts: `${D}T08:00:00Z`, type: 'focus', key: 'session:s1', title: 'x', cwd: '/x' }) + '\n' + JSON.stringify({ ts: `${D}T09:00:00Z`, type: 'focus', key: null }) + '\n');
  fs.writeFileSync(path.join(dir, 'timer.jsonl'), '');
  fs.writeFileSync(path.join(root, `meetings-${D}.json`), '[]');
  fs.writeFileSync(path.join(root, `calendar-meta-${D}.json`), JSON.stringify({ account: 'normal', selfEmail: 'a@b' }));
  fs.writeFileSync(path.join(root, 'project-issues.json'), JSON.stringify({ at: `${D}T07:00:00Z`, issues: savedIssues }));
  const cfg: any = {
    date: D, timeZone: 'Europe/Berlin', storageRoot: root, claudeProjectsDir: path.join(root, 'none'), projects: ['g/p'],
    fallbacks: [{ ref: 'g/p#2', purpose: 'meetings' }], personalPathPatterns: [], personalCalendarPatterns: [], idleMinutes: 5, promptMinutes: 3,
    expectedAccount: 'normal', claude: { claudePath: 'claude', cwd: '/' },
  };
  return cfg;
}

describe('no tasks from GitLab (zero entries)', () => {
  it('uses the saved task list and says so, instead of splitting against nothing', async () => {
    claude.splitDown = false;
    const p = await proposeDay(day([issue]));
    expect(p.issues).toHaveLength(1);
    expect(p.flags.join(' ')).toMatch(/GitLab returned no tasks — the saved task list \(1\) was used/);
  });

  it('refuses with a clear error when there is no saved list either', async () => {
    await expect(proposeDay(day([]))).rejects.toThrow(/Set a GitLab token/);
  });

  it('marks a failed split, so a background split is not kept', async () => {
    claude.splitDown = true;
    const p = await proposeDay(day([issue]));
    expect(p.splitFailed).toBe(true);
  });
});
