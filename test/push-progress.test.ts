import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { markCommented, readRounds, recordRound } from '../src/day/rounds';
import { Issue } from '../src/types';

let release: (v: { added: number; failed: { issueId: number; reason: string }[] }) => void = () => undefined;
vi.mock('../src/push/timesheet', () => ({ pushDay: () => new Promise((r) => (release = r)) }));
vi.mock('../src/push/notes', async (orig) => ({
  ...(await orig<typeof import('../src/push/notes')>()),
  postNotes: async () => {
    throw new Error('claude -p timed out');
  },
}));
import { ReviewPanel } from '../src/review/panel';

const issue: Issue = { id: 7, iid: 7, project: 'g/p', title: 'T7', assignees: [] };

describe('Approve day and push', () => {
  it('shows a working screen while pushing, and a failed GitLab comment still records the push', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-push-'));
    const panel = { webview: { html: '', onDidReceiveMessage: () => undefined } };
    (vscode.window as any).createWebviewPanel = () => panel;
    vi.spyOn(vscode.window, 'showInformationMessage').mockResolvedValue('Push' as any);
    const p: any = {
      date: '2026-10-28', createdAt: '2026-10-28T22:59:59.000Z', mode: 'layers', account: '', flags: [], heartbeats: [], prompts: [], meetings: [],
      issues: [issue], fallbacks: [], selfEmail: '', timer: { intervals: [], discards: [] }, preps: [], slots: [], costUsd: 0,
      entries: [{ key: 'auto-0', issue, minutes: 60, confidence: 'high', reason: '', summary: 'Did T7.', kind: 'work' }],
    };
    const onSealed = vi.fn();
    const review: any = new ReviewPanel(p, { claude: {}, personalPathPatterns: [], idleMinutes: 5 } as any, root, async () => 'key', async () => p, () => undefined, onSealed);
    const done = review.onMessage({ type: 'approve', notes: true });
    await vi.waitFor(() => expect(panel.webview.html).toMatch(/Pushing 1:00 of \w{3},? 28 Oct(ober)?( 2026)? to Everhour…/));
    release({ added: 1, failed: [] });
    await done;
    expect(panel.webview.html).toContain('pushed');
    expect(readRounds(root, '2026-10-28')).toHaveLength(1);
    // Sealed right after Everhour: the Just work panel is told at once (it redrew late).
    expect(onSealed).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(readRounds(root, '2026-10-28')[0].commented).toEqual([]); // the comment failed: nothing claimed
  });

  it('notes posted comments on the sealed round, and only on that round', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-mark-'));
    recordRound(root, '2026-10-28', { at: 'a1', cutoff: 'a1', minutesByIssue: { '7': 60 }, commented: [], manualIds: [] });
    recordRound(root, '2026-10-28', { at: 'a2', cutoff: 'a2', minutesByIssue: { '8': 30 }, commented: [], manualIds: [] });
    markCommented(root, '2026-10-28', 'a2', ['g/p#8']);
    const r = readRounds(root, '2026-10-28');
    expect(r.map((x) => x.commented)).toEqual([[], ['g/p#8']]);
    expect(r[1].minutesByIssue).toEqual({ '8': 30 });
  });
});
