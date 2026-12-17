// README screenshots: renders the real panel and review code on neutral demo data, then photographs the HTML in
// headless Chrome with VS Code's Dark Modern colours. Run: npm run screenshots (needs Google Chrome; macOS path below,
// elsewhere set CHROME). Output: media/screenshots/*.png.
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { it } from 'vitest';
import * as vscode from 'vscode';
import { ReviewPanel } from '../src/review/panel';
import { appendJsonl, dayDir, writeJson } from '../src/store';
import { localDate } from '../src/time';
import { TimerStore } from '../src/timer/store';
import { setLocaleForTests } from '../src/ui/locale';
import { SidebarProvider } from '../src/ui/sidebar';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = path.resolve(__dirname, '../media/screenshots');

// VS Code "Dark Modern" theme colours for the variables the webviews use.
const THEME: Record<string, string> = {
  'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  'font-size': '13px',
  'editor-font-family': 'Menlo, Monaco, monospace',
  foreground: '#cccccc',
  descriptionForeground: '#9d9d9d',
  'editor-background': '#1f1f1f',
  'panel-border': '#2b2b2b',
  'progressBar-background': '#0078d4',
  'editorWarning-foreground': '#cca700',
  'textLink-foreground': '#4daafc',
  'textLink-activeForeground': '#4daafc',
  'textBlockQuote-background': '#2b2b2b',
  'list-activeSelectionBackground': '#04395e',
  'list-activeSelectionForeground': '#ffffff',
  'list-inactiveSelectionBackground': '#37373d',
  'list-hoverBackground': '#2a2d2e',
  'input-background': '#313131',
  'input-foreground': '#cccccc',
  'input-border': '#3c3c3c',
  'dropdown-background': '#313131',
  'dropdown-foreground': '#cccccc',
  'dropdown-border': '#3c3c3c',
  'button-background': '#0078d4',
  'button-foreground': '#ffffff',
  'button-border': '#ffffff12',
  'button-secondaryBackground': '#313131',
  'button-secondaryForeground': '#cccccc',
  'testing-iconPassed': '#73c991',
  focusBorder: '#0078d4',
};

/** Makes a webview's HTML viewable in a browser: theme variables, VS Code's body defaults, a stub for its API. */
function page(html: string, background: string, padding: string): string {
  const vars = Object.entries(THEME).map(([k, v]) => `--vscode-${k}:${v};`).join('');
  const head = `<style>:root{${vars}}body{background:${background};color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);margin:0;padding:${padding}}</style>
<script>window.acquireVsCodeApi=()=>({postMessage(){},getState(){},setState(){}});
addEventListener('DOMContentLoaded',()=>document.querySelectorAll('details').forEach((d)=>(d.open=true)));</script>`;
  return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '').replace('<head>', `<head>${head}`);
}

function shoot(name: string, html: string, width: number, height: number) {
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(os.tmpdir(), `justwork-${name}.html`);
  fs.writeFileSync(file, html);
  // A fresh profile per run, independent of the Chrome you have open.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'justwork-chrome-'));
  const out = path.join(OUT, `${name}.png`);
  const started = Date.now();
  try {
    execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, `--screenshot=${path.join(OUT, `${name}.png`)}`, `file://${file}`,
  ], { stdio: 'ignore' });
  } catch (e) {
    // Chrome often writes the screenshot and then fails its own shutdown ("Teardown watchdog expired", exit 2).
    if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < started) throw e;
  }
}

const at = (h: number, m: number, d = new Date()) => {
  const x = new Date(d);
  x.setHours(h, m, 0, 0);
  return x.toISOString();
};

const epicA = { iid: 1, title: 'Checkout' };
const epicB = { iid: 2, title: 'Onboarding' };
const iter = { state: 2, start: '2026-12-07', due: '2026-12-18' };
const task = (id: number, title: string, epic?: { iid: number; title: string }, priority = 'medium', summary = '') => ({
  id, iid: id, project: 'acme/shop', title, priority, iteration: iter, epic, summary, assignees: ['me'],
  webUrl: `https://gitlab.example/acme/shop/-/issues/${id}`,
});
const TASKS = [
  task(112, 't-112 — Card payment retries', epicA, 'high', 'Retry a declined card once before showing the error.'),
  task(118, 't-118 — Address form validation', epicA, 'medium', 'Postcode and country checked before the order is placed.'),
  task(121, 't-121 — Welcome e-mail copy', epicB, 'medium', 'Three short paragraphs, one call to action.'),
  task(125, 't-125 — Invite a teammate', epicB, 'low', 'Invite by e-mail from the settings page.'),
];
const GENERAL = { ...task(4, 'Team meetings and coordination'), iteration: undefined, epic: undefined };

it('panel', async () => {
  setLocaleForTests('en-GB');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'justwork-panel-'));
  const now = new Date();
  writeJson(path.join(root, 'tasks.json'), {
    at: now.toISOString(), mrsAt: now.toISOString(), issues: TASKS, fallbacks: [GENERAL],
    mrs: [{ id: 31, iid: 31, project: 'acme/shop', title: 'Retry declined cards once', role: 'author', branch: 't-112-retry', webUrl: 'u', issue: TASKS[0] }],
  });
  const today = localDate(now);
  writeJson(path.join(root, `meetings-${today}.json`), [
    { id: 'm1', start: at(9, 30), end: at(9, 45), summary: 'Daily stand-up', attendees: ['a@acme.example', 'b@acme.example'], personal: false, attended: true },
    { id: 'm2', start: at(14, 0), end: at(15, 0), summary: 'Sprint review', attendees: ['a@acme.example', 'b@acme.example'], personal: false },
  ]);
  const store = new TimerStore(root);
  const t = (i: number) => ({ ref: `acme/shop#${TASKS[i].iid}`, title: TASKS[i].title, issue: TASKS[i] });
  // A finished timer entry 08:50–09:25 (written like the timer writes it; store.log takes only non-timer events).
  appendJsonl(path.join(dayDir(root, today), 'timer.jsonl'), { ts: at(8, 50), type: 'start', task: t(1), source: 'manual' });
  appendJsonl(path.join(dayDir(root, today), 'timer.jsonl'), { ts: at(9, 25), type: 'stop' });
  store.log(today, { ts: at(11, 40), type: 'manual', minutes: 30, note: 'call with the payment provider', issue: TASKS[0] as any });
  store.dispatch({ type: 'start', at: new Date(now.getTime() - 25 * 60_000).toISOString(), task: t(0), source: 'manual' });

  const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => ['acme/shop'], fallbackRefs: () => ['acme/shop#4'] } as any;
  const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
  const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
  sidebar.resolveWebviewView(view);
  await sidebar.render();
  store.dispose();
  shoot('panel', page(view.webview.html, '#181818', '0'), 500, 375); // headless Chrome's narrowest viewport is 500
});

it('review', () => {
  setLocaleForTests('en-GB');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'justwork-review-'));
  const panel = { webview: { html: '', onDidReceiveMessage: () => undefined } };
  (vscode.window as any).createWebviewPanel = () => panel;
  const date = localDate(new Date(Date.now() - 86_400_000)); // shows as "Yesterday"
  const day = new Date(`${date}T12:00:00`);
  const mt = { id: 'm1', start: at(9, 30, day), end: at(9, 45, day), summary: 'Daily stand-up', attendees: ['a', 'b'], personal: false, attended: true };
  const e = (key: string, i: any, minutes: number, summary: string, kind: any = 'work', confidence: any = 'high', extra = {}) =>
    ({ key, issue: i, minutes, confidence, reason: '', summary, kind, ...extra });
  const p: any = {
    date, createdAt: `${date}T21:30:00.000Z`, savedAt: `${date}T21:31:00.000Z`, mode: 'layers', account: '', flags: [], heartbeats: [], prompts: [], meetings: [mt],
    issues: [...TASKS, GENERAL], fallbacks: [], selfEmail: '', timer: { intervals: [], discards: [] }, preps: [], slots: [], costUsd: 0.14,
    entries: [
      e('a0', TASKS[0], 168, 'Retry logic for declined cards with tests; review comments addressed.'),
      e('a1', TASKS[1], 95, 'Postcode rules per country; error messages next to the fields.'),
      e('a2', GENERAL, 15, 'Daily stand-up.', 'meeting', 'high', { meetingId: 'm1' }),
      e('a3', TASKS[2], 40, 'First draft of the welcome e-mail.', 'work', 'medium'),
      e('a4', TASKS[0], 30, 'Call with the payment provider about retry limits.', 'manual'),
      e('a5', TASKS[3], 12, 'Looked at the invite flow in the settings page.', 'work', 'low'),
    ],
  };
  new ReviewPanel(p, { claude: {}, personalPathPatterns: [], idleMinutes: 5 } as any, root, async () => 'key', async () => p);
  shoot('review', page(panel.webview.html, '#1f1f1f', '0 20px'), 1100, 900);
});
