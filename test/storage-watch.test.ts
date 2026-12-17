import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { writeJson } from '../src/store';
import { localDate } from '../src/time';
import { TimerStore } from '../src/timer/store';
import { SidebarProvider } from '../src/ui/sidebar';
import { affectsPanel, watchStorage } from '../src/ui/storageWatch';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the panel redraws when what it shows changes on disk', () => {
  it('panel files count; activity noise does not', () => {
    for (const f of ['days/2026-11-10/pushes.jsonl', 'days/2026-11-10/skipped.json', 'tasks.json', 'task-order.json', 'colors.json', 'days/2026-11-11/timer.jsonl', 'meetings-2026-11-11.json', 'call-state.json'])
      expect(affectsPanel(f)).toBe(true);
    for (const f of ['days/2026-11-11/heartbeats-abc123.jsonl', 'days/2026-11-11/focus.jsonl', 'days/2026-11-11/prompts.jsonl', 'locks/call-check-1', 'last-active', 'days/2026-11-11/proposal.json'])
      expect(affectsPanel(f)).toBe(false);
  });

  it('closing a day fires the redraw within a moment; a heartbeat does not', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-watch-'));
    fs.mkdirSync(path.join(root, 'days/2026-11-10'), { recursive: true });
    let n = 0;
    const w = watchStorage(root, () => n++);
    await wait(700); // macOS reports the folders made just before the watch; let that settle
    n = 0;
    fs.appendFileSync(path.join(root, 'days/2026-11-10/heartbeats-x.jsonl'), '{}\n');
    await wait(600);
    expect(n).toBe(0);
    fs.appendFileSync(path.join(root, 'days/2026-11-10/pushes.jsonl'), '{}\n');
    fs.appendFileSync(path.join(root, 'days/2026-11-10/pushes.jsonl'), '{}\n');
    await wait(800);
    w.dispose();
    expect(n).toBe(1); // two writes, one redraw
  });

  it('drawing the panel writes nothing it would react to (no redraw loop)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-noloop-'));
    writeJson(path.join(root, 'tasks.json'), { at: new Date().toISOString(), issues: [{ id: 1, iid: 5, project: 'g/p', title: 'T', priority: '', summary: '', webUrl: '', iteration: { state: 2, start: '', due: '' }, epic: { iid: 1, title: 'E' } }], fallbacks: [], mrs: [] });
    const store = new TimerStore(root);
    store.log(localDate(), { ts: new Date().toISOString(), type: 'manual', minutes: 30, note: 'x' });
    const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => [], fallbackRefs: () => [] } as any;
    const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
    const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
    sidebar.resolveWebviewView(view);
    await sidebar.render();
    await wait(100);
    const changed: string[] = [];
    const w = watchStorage(root, () => undefined);
    const raw = fs.watch(root, { recursive: true }, (_e, f) => f && affectsPanel(String(f)) && changed.push(String(f)));
    await wait(700);
    changed.length = 0;
    await sidebar.render();
    await sidebar.render();
    await wait(500);
    raw.close();
    w.dispose();
    store.dispose();
    expect(view.webview.html).toContain('Entered time'); // it did draw
    expect(changed).toEqual([]);
  });
});
