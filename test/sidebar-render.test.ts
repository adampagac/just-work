import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeJson } from '../src/store';
import { localDate } from '../src/time';
import { TimerStore } from '../src/timer/store';
import { SidebarProvider } from '../src/ui/sidebar';

// Runs the real sidebar rendering (the code behind the panel) on sample data. A crash here empties the panel.
describe('sidebar renders', () => {
  // Midday on a fixed date: entries made "minutes ago" must not fall on yesterday when the suite runs just after midnight.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 20, 12, 0)); });
  afterEach(() => vi.useRealTimers());
  it('with meetings and time entries; tasks and merge requests are not listed in this panel', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-view-'));
    const issue = {
      id: 1,
      iid: 541,
      project: 'g/p',
      title: 't-468 — Map',
      priority: 'high',
      iteration: { state: 2, start: '2026-10-18', due: '2026-10-24' },
      epic: { iid: 5, title: 'Checkout' },
      summary: 'One map',
      webUrl: 'https://gitlab.com/g/p/-/work_items/541',
    };
    writeJson(path.join(root, 'tasks.json'), {
      at: new Date().toISOString(),
      mrsAt: new Date().toISOString(),
      issues: [issue, { ...issue, id: 2, iid: 547, iteration: { state: 1, start: '', due: '' } }],
      fallbacks: [{ ...issue, id: 3, iid: 4, title: 'Project management' }],
      mrs: [{ id: 9, iid: 1, project: 'g/q', title: 'Payment contract', role: 'author', branch: 'b', webUrl: 'u', issue }],
    });
    const now = new Date();
    writeJson(path.join(root, `meetings-${localDate(now)}.json`), [
      { id: 'm', start: new Date(now.getTime() - 3600_000).toISOString(), end: now.toISOString(), summary: 'Weekly', attendees: ['a@x.example'], personal: false, attended: true },
    ]);
    const store = new TimerStore(root);
    store.dispatch({ type: 'start', at: new Date(now.getTime() - 600_000).toISOString(), task: { ref: 'g/p#541', title: issue.title, issue }, source: 'manual' });
    store.log(localDate(now), { ts: now.toISOString(), type: 'manual', minutes: 30, note: 'call' });

    const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => [], fallbackRefs: () => [] } as any;
    const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
    const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
    sidebar.resolveWebviewView(view);
    await sidebar.render();
    store.dispose();

    const html: string = view.webview.html;
    expect(html).toMatch(/TODAY · started \d{2}:\d{2} · total work time/);
    // the day total shows seconds; the view carries them across redraws (see the headless check)
    expect(html).toMatch(/id="total"[^>]*>\d+:\d{2}:\d{2}</);
    expect(html).toContain('work_items/541'); // the running entry links its task
    expect(html).toContain('Weekly');
    expect(html).not.toContain('Payment contract');
    expect(html).not.toContain('data-sec="tasks"');
    expect(html).not.toContain('data-sec="mrs"');
    expect(html).toContain('Entered time');
    // release 1: day target, what is counting, timer actions in the header (not inside a collapsed section), task colours
    expect(html).toContain('of 8:00');
    // Start timer, Enter time and Close the day: one row, equal, none highlighted.
    const acts = html.match(/<div class="btns acts">(.*?)<\/div>/)?.[1] ?? '';
    expect(acts).toMatch(/Start timer|Pause/); // the fixture's timer runs: Pause, Stop, Switch
    expect(acts).toContain('+ Enter time');
    expect(acts).toContain('Close the day');
    expect(acts).not.toContain('primary');
    expect(html).toMatch(/id="prog" style="width:[\d.]+%"/);
    expect(html).toMatch(/class="now"><span class="dot run"><\/span> t-468 — Map · <span id="liveEntry3">/);
    const header = html.slice(html.indexOf('<div class="card">'), html.indexOf('<details'));
    expect(header).toContain('data-cmd="worklog.pause"');
    expect(header).toContain('data-cmd="worklog.addManual"');
    // Colour strip on every entry (epic colour or grey + "No epic").
    expect(html).toMatch(/class="entry live"><span class="stp/);
  });
});
