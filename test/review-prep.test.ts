import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { ReviewPanel } from '../src/review/panel';
import { Issue } from '../src/types';

const issue: Issue = { id: 7, iid: 7, project: 'g/p', title: 'T7', assignees: [] };
const mt = { id: 'm1', start: '2026-11-03T09:00:00+01:00', end: '2026-11-03T10:00:00+01:00', summary: 'Checkpoint', attendees: ['a', 'b'], personal: false, attended: true };

function open() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-prep-'));
  const panel = { webview: { html: '', onDidReceiveMessage: () => undefined } };
  (vscode.window as any).createWebviewPanel = () => panel;
  const p: any = {
    date: '2026-11-03', createdAt: '2026-11-03T22:59:59.000Z', mode: 'layers', account: '', flags: [], heartbeats: [], prompts: [], meetings: [mt],
    issues: [issue], fallbacks: [], selfEmail: '', timer: { intervals: [], discards: [] }, preps: [], slots: [], costUsd: 0,
    entries: [{ key: 'auto-0', issue, minutes: 60, confidence: 'high', reason: '', summary: 'Checkpoint.', kind: 'meeting', meetingId: 'm1' }],
  };
  const review: any = new ReviewPanel(p, { claude: {}, personalPathPatterns: [], idleMinutes: 5 } as any, root, async () => 'key', async () => p);
  return { root, panel, review, p };
}

describe('review: forgotten prep on a meeting, and the Add time row', () => {
  it('offers +15 / +30 prep on an attended meeting; a click adds a prep entry on the meeting\'s task and logs it', async () => {
    const { root, panel, review, p } = open();
    expect(panel.webview.html).toContain('data-prep="m1" data-min="15"');
    await review.onMessage({ type: 'prep', id: 'm1', minutes: 15 });
    expect(p.entries.filter((e: any) => e.kind === 'prep')).toMatchObject([{ minutes: 15, meetingId: 'm1', issue: { id: 7 } }]);
    expect(panel.webview.html).toContain('prep 0:15');
    const log = fs.readFileSync(path.join(root, 'days', '2026-11-03', 'timer.jsonl'), 'utf8');
    expect(log).toContain('"type":"prep"');
  });

  it('keeps the search box and the task list together in one cell', () => {
    const { panel } = open();
    expect(panel.webview.html).toContain('<div class="add"><div class="pick"><select id="ref" data-search>');
  });
});
