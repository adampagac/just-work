import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { rememberTask } from '../src/cache';
import { ReviewPanel } from '../src/review/panel';
import { appendJsonl, dayDir } from '../src/store';
import { localDate } from '../src/time';
import { recentTasks } from '../src/timer/recentCounts';
import { TaskRef } from '../src/timer/state';
import { TimerStore } from '../src/timer/store';
import { SidebarProvider } from '../src/ui/sidebar';
import { epicTitle, learnEpics, syncColors, TASK_COLORS, taskColorId, taskCssColor } from '../src/ui/taskColor';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-quick-'));
const task = (iid: number, project = 'g/p'): TaskRef => ({ ref: `${project}#${iid}`, title: `Task ${iid}`, issue: { id: iid, iid, project, title: `Task ${iid}` } as any });
const start = (root: string, daysAgo: number, t: TaskRef, source = 'manual', now = new Date()) => {
  const at = new Date(now.getTime() - daysAgo * 86_400_000);
  appendJsonl(path.join(dayDir(root, localDate(at)), 'timer.jsonl'), { ts: at.toISOString(), type: 'start', task: t, source });
};

describe('recent tasks in the picker (release 1: shortcut + recents)', () => {
  it('sorts by how often a task was started in the last 14 days, with the count', () => {
    const root = tmp();
    const a = task(1), b = task(2);
    start(root, 0, a);
    for (const d of [0, 1, 3]) start(root, d, b);
    expect(recentTasks(root).map((r) => [r.task.ref, r.times])).toEqual([
      ['g/p#2', 3],
      ['g/p#1', 1],
    ]);
  });

  it('ignores starts older than 14 days, meetings, calls, MRs and "task later"', () => {
    const root = tmp();
    start(root, 20, task(1));
    start(root, 0, { ref: 'unassigned', title: 'Task not chosen' });
    start(root, 0, { ref: 'call:x', title: 'Call' });
    start(root, 0, { ref: 'mr:g/p!3', title: 'MR' });
    start(root, 0, { ref: 'meeting:m', title: 'Weekly', meetingId: 'm' }, 'meeting');
    expect(recentTasks(root)).toEqual([]);
  });

  it('keeps tasks remembered in recent.json after the counted ones, with count 0', () => {
    const root = tmp();
    rememberTask(root, task(9));
    start(root, 0, task(1));
    expect(recentTasks(root).map((r) => [r.task.ref, r.times])).toEqual([
      ['g/p#1', 1],
      ['g/p#9', 0],
    ]);
  });
});

describe('review push button (release 1)', () => {
  const open = (date: string, running?: string) => {
    const root = tmp();
    const panel = { webview: { html: '', onDidReceiveMessage: () => undefined } };
    (vscode.window as any).createWebviewPanel = () => panel;
    const issue = { id: 7, iid: 7, project: 'g/p', title: 'T7', assignees: [] };
    const p: any = {
      date, createdAt: new Date().toISOString(), mode: 'layers', account: '', flags: [], heartbeats: [], prompts: [], meetings: [],
      issues: [issue], fallbacks: [], selfEmail: '', timer: { intervals: [], discards: [] }, preps: [], slots: [], costUsd: 0,
      entries: [
        { key: 'a', issue, minutes: 52, confidence: 'low', reason: '', summary: 'Work A', kind: 'work' },
        { key: 'b', issue: { ...issue, id: 8, iid: 8, title: 'T8' }, minutes: 30, confidence: 'high', reason: '', summary: 'Entered', kind: 'manual' },
      ],
    };
    const review: any = new ReviewPanel(p, { claude: {}, personalPathPatterns: [], idleMinutes: 5 } as any, root, async () => 'key', async () => p, () => running);
    return { panel, review };
  };

  it('names the amount and the target, counts low confidence, shows rounding and the running timer', () => {
    const { panel } = open(localDate(), 'Wrap-up notes');
    const html = panel.webview.html;
    // 52 measured min round to 0:45; 30 entered min count exactly
    // GitLab gets comments, not time: T7 has work (comment), T8 only entered time (manual counts as work → comment)
    expect(html).toContain('>Push 1:15 to Everhour + 2 GitLab comments</button>');
    expect(html).toContain('data-without="Push 1:15 to Everhour"');
    expect(html).toContain('2 tasks · 1:15 · 1 low confidence · Everhour');
    // Each task says whether it gets a comment; the checkbox counts them; confidence badges carry no colour.
    expect(html.match(/class="cm yes"/g)?.length).toBe(2);
    expect(html).toContain('Post GitLab comments (2 tasks marked 💬 above)');
    expect(html).not.toMatch(/\.low\{background:#/);
    expect(html).toContain('Also: rounding −7 min');
    expect(html).toContain('The timer on "Wrap-up notes" is still running');
  });

  it('crossing an entry out changes the amount; no running note for an earlier day', async () => {
    const { panel, review } = open('2026-11-03', 'Wrap-up notes');
    expect(panel.webview.html).not.toContain('still running');
    await review.onMessage({ type: 'strike', key: 'b' });
    expect(panel.webview.html).toContain('>Push 0:45 to Everhour + 1 GitLab comment</button>');
    expect(panel.webview.html).toContain('1 task · 0:45');
  });
});

describe('needs you with several unclosed days', () => {
  it('one row per day (oldest first, own Close), a count and total in the heading, past 3 days folded under +N more', async () => {
    const root = tmp();
    const t = task(1);
    const dates: string[] = [];
    for (let back = 5; back >= 1; back--) {
      const from = new Date(Date.now() - back * 86_400_000);
      from.setHours(9, 0, 0, 0);
      const date = localDate(from);
      dates.push(date);
      appendJsonl(path.join(dayDir(root, date), 'timer.jsonl'), { ts: from.toISOString(), type: 'start', task: t, source: 'manual' });
      appendJsonl(path.join(dayDir(root, date), 'timer.jsonl'), { ts: new Date(from.getTime() + 3600_000).toISOString(), type: 'stop' });
    }
    const store = new TimerStore(root);
    const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => [], fallbackRefs: () => [] } as any;
    const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
    const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
    sidebar.resolveWebviewView(view);
    await sidebar.render();
    store.dispose();
    const html: string = view.webview.html;
    expect(html).toContain('Needs you · 5 days not closed · 5:00');
    const visible = html.slice(html.indexOf('class="needs"'), html.indexOf('<details class="more">'));
    expect(visible.match(/data-closeday=/g)).toHaveLength(3);
    expect(visible.indexOf(dates[0])).toBeLessThan(visible.indexOf(dates[1]));
    expect(html).toContain('+2 more days</summary>');
    expect(html).toContain(`data-closeday="${dates[4]}"`);
  });
});

describe('task colours = epic colours', () => {
  const i = (project: string, iid: number) => ({ project, iid });
  it('a task in an epic takes the epic colour, kept by Just work; no epic = grey', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-colors-'));
    const A = { iid: 3, title: 'Epic A' }, B = { iid: 4, title: 'Epic B' };
    learnEpics(root, [{ ...i('g/p', 1), epic: A }, { ...i('g/p', 2), epic: A }, { ...i('g/p', 90), epic: B }]);
    // Time entries and reviews carry no epic: the register still finds it.
    expect(TASK_COLORS).toContain(taskColorId(i('g/p', 1)));
    expect(taskColorId(i('g/p', 1))).toBe(taskColorId(i('g/p', 2)));
    expect(taskColorId(i('g/p', 90))).not.toBe(taskColorId(i('g/p', 1)));
    expect(epicTitle(i('g/p', 2))).toBe('Epic A');
    // No epic, or no task: grey, no title.
    expect(taskColorId(i('g/p', 77))).toBeUndefined();
    expect(epicTitle(i('g/p', 77))).toBeUndefined();
    expect(taskCssColor(i('g/p', 77))).toBe('var(--vscode-panel-border)');
    expect(taskCssColor(undefined)).toBe('var(--vscode-panel-border)');
    // Kept on disk: a fresh load (another window, next start) gives the same colours; a new epic gets an unused one.
    const before = taskColorId(i('g/p', 1));
    learnEpics(root, [{ ...i('g/p', 91), epic: { iid: 5, title: 'Epic C' } }]);
    syncColors(root);
    expect(taskColorId(i('g/p', 1))).toBe(before);
    expect(new Set(Object.values(JSON.parse(fs.readFileSync(path.join(root, 'colors.json'), 'utf8')).epics)).size).toBe(3);
  });
});
