import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendJsonl, dayDir, writeJson } from '../src/store';
import { localDate } from '../src/time';
import { TimerStore } from '../src/timer/store';
import { needsYou } from '../src/ui/needs';
import { SidebarProvider, statusText } from '../src/ui/sidebar';

// Release 2 (1.6.0): one Today list (newest first, times on every row), a needs-you count shared by badge and status bar.
const at = (h: number, m = 0) => new Date(2026, 10, 6, h, m).toISOString();
const A = { ref: 'g/p#1', title: 'Map the checkout flow', issue: { id: 1, iid: 1, project: 'g/p', title: 'Map the checkout flow' } as any };
const B = { ref: 'g/p#2', title: 'Review the use cases', issue: { id: 2, iid: 2, project: 'g/p', title: 'Review the use cases' } as any };

afterEach(() => vi.useRealTimers());

describe('needs you', () => {
  it('counts unclosed days, a missing token and a calendar never loaded today; not a calendar that loaded before', () => {
    const n = needsYou({ pending: [{ date: '2026-11-04', minutes: 45 }], tokenMissing: true, calendarProblem: { error: 'x' }, meetingsLoaded: false });
    expect(n).toEqual({ count: 3, reasons: ['Wed 4 Nov not closed', 'Issue-tracker token missing', "today's calendar could not be loaded"] });
    expect(needsYou({ pending: [], tokenMissing: false, calendarProblem: { error: 'x' }, meetingsLoaded: true }).count).toBe(0);
  });

  it('shows in the status bar text', () => {
    const tt: any = { totalMinutes: 373, now: { label: 'Map the checkout flow' } };
    expect(statusText({ status: 'running', pausedManually: false } as any, tt, { count: 2, reasons: [] })).toBe('$(watch) 6:13 · Map the checkout flow · $(warning) 2');
    expect(statusText({ status: 'running', pausedManually: false } as any, tt)).toBe('$(watch) 6:13 · Map the checkout flow');
  });
});

describe('one Today list', () => {
  async function render(extra?: (root: string, store: TimerStore) => void) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 6, 15, 0));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-r2-'));
    const date = localDate();
    writeJson(path.join(root, `meetings-${date}.json`), [
      { id: 'm1', start: at(13), end: at(14), summary: 'Weekly sync', attendees: ['a@x.example', 'b@x.example'], personal: false, attended: true },
      { id: 'm2', start: at(16), end: at(17), summary: 'Steering', attendees: ['a@x.example'], personal: false, attended: true },
    ]);
    const store = new TimerStore(root);
    store.dispatch({ type: 'start', at: at(9), task: A, source: 'manual' });
    store.dispatch({ type: 'stop', at: at(10) });
    store.dispatch({ type: 'start', at: at(10, 45), task: B, source: 'manual' });
    store.dispatch({ type: 'stop', at: at(11, 30) });
    store.log(date, { ts: at(12, 0), type: 'manual', minutes: 30, note: 'call with the client' });
    // a Claude session in focus 14:10–14:40
    const fx = path.join(dayDir(root, date), 'focus.jsonl');
    appendJsonl(fx, { ts: at(14, 10), type: 'focus', key: 'session:s1', title: 'ux stream', cwd: '/w/shop' });
    appendJsonl(fx, { ts: at(14, 40), type: 'focus', key: null });
    extra?.(root, store);
    const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => [], fallbackRefs: () => [] } as any;
    const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
    const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
    sidebar.resolveWebviewView(view);
    await sidebar.render();
    store.dispose();
    const html: string = view.webview.html;
    return { html, list: html.slice(html.indexOf('data-sec="today"'), html.indexOf('data-sec="tasks"')), view, sidebar };
  }

  it('newest first (by end, a coming meeting on top), in one open section; old sections gone', async () => {
    const { html, list } = await render();
    expect(html).toContain('<details data-sec="today" data-default-open>');
    for (const gone of ['data-sec="meetings"', 'data-sec="entries"', 'data-sec="sessions"']) expect(html).not.toContain(gone);
    const order = ['Steering', 'ux stream', 'Weekly sync', 'call with the client', 'Review the use cases', 'Map the checkout flow'].map((t) => list.indexOf(t));
    expect(order.every((x) => x > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('every row has its times; the header says when the day started', async () => {
    const { html, list } = await render();
    for (const t of ['09:00–10:00', '10:45–11:30', 'entered 12:00', '13:00–14:00', '14:10–14:40', '16:00–17:00']) expect(list).toContain(t);
    expect(html).toContain('TODAY · started 09:00 · total work time');
  });

  it('a meeting shows ▶ Start only while it is coming or running; its other actions sit under ✎', async () => {
    const { list } = await render();
    const w = list.indexOf('Weekly sync');
    const weekly = list.slice(list.lastIndexOf('<div class="entry mt', w), list.indexOf('</div>\n</div>', w) + 12);
    expect(weekly).toContain('data-meeting="m1"');
    expect(weekly).not.toMatch(/class="sm" data-meeting="m1"/);
    expect(weekly).toMatch(/<div class="ef mf" hidden>[\s\S]*data-mact="full"/);
    expect(list).toMatch(/class="sm" data-meeting="m2" data-mact="track"/);
  });

  it('a tracked meeting is one row: tracked time on it, the entry edit form under ✎ (it was listed twice)', async () => {
    const { list } = await render((root, store) => {
      store.dispatch({ type: 'start', at: at(13, 0), task: { ref: 'meeting:m1', title: 'Weekly sync', meetingId: 'm1' }, source: 'meeting' });
      store.dispatch({ type: 'stop', at: at(13, 50) });
    });
    expect(list.match(/<span class="nm">Weekly sync/g)).toHaveLength(1); // one row (the name also sits in the form's task list)
    const w = list.indexOf('Weekly sync');
    const row = list.slice(list.lastIndexOf('<div class="entry mt', w), list.indexOf('<div class="entry', w));
    expect(row).toContain('tracked 13:00–13:50');
    expect(row).toMatch(/<span class="d"[^>]*title="Tracked">0:50</);
    expect(row).toMatch(/<div class="ef mf" hidden>[\s\S]*<form class="subf" data-id="[^"]+" data-act="save">/);
  });

  it('the activity-bar badge carries the needs-you count, also while the panel is hidden', async () => {
    const { view } = await render((root) => {
      const d = path.join(root, 'days', '2026-11-05');
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, 'timer.jsonl'), [
        { ts: new Date(2026, 10, 5, 9).toISOString(), type: 'start', task: A, source: 'manual' },
        { ts: new Date(2026, 10, 5, 10).toISOString(), type: 'stop' },
      ].map((e) => JSON.stringify(e)).join('\n') + '\n');
    });
    expect(view.badge).toEqual({ value: 1, tooltip: 'Just work needs you: Thu 5 Nov not closed' });
  });
});
