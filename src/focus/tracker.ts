import * as path from 'path';
import * as vscode from 'vscode';
import { LivePrompt, sessionByTitle } from '../collect/promptWatch';
import { appendJsonl, dayDir } from '../store';
import { localDate } from '../time';
import { TimerStore } from '../timer/store';
import { bindPid, bindTitle, cwdMatches, readBindings, sessionForPid } from './bind';
import { isClaudeTerminal, titleFromTerminal } from './log';
import { editorContext, editorKey, editorTitle } from './editorContext';
import { sessionInTerminal } from './sessionPid';

interface Unit {
  key: string;
  title: string;
  cwd: string;
}

/** The folder a file belongs to (else the first folder): the editor unit's name, shared with the heartbeats. */
export const workspaceFolder = (uri?: vscode.Uri) => (uri && vscode.workspace.getWorkspaceFolder(uri)) || vscode.workspace.workspaceFolders?.[0];
export const workspaceName = (uri?: vscode.Uri) => workspaceFolder(uri)?.name ?? vscode.workspace.name ?? 'no folder';

/**
 * Views that are not text editors but are work: a mail extension's thread viewer (a webview tab whose viewType
 * contains `mailPanel.thread`; add the viewType of the mail extension you use)
 * and VS Code's integrated browser. The browser has no tab type in the API (input undefined, like Settings or
 * Welcome), so it is recognised by elimination: an unknown tab whose label is not one of VS Code's own views.
 */
const BUILT_IN_VIEWS = /^(Settings|Welcome|Keyboard Shortcuts|Release Notes|Running Extensions|Process Explorer|Walkthrough|Getting Started|Editor Playground|Extension: |Profiles|Accounts|Language Models|MCP Servers?)/i;
export function activeView(tab: vscode.Tab | undefined = vscode.window.tabGroups.activeTabGroup.activeTab): { name: 'Mail' | 'Browser'; label: string } | undefined {
  if (!tab) return undefined;
  if (tab.input instanceof vscode.TabInputWebview) return tab.input.viewType.includes('mailPanel.thread') ? { name: 'Mail', label: tab.label } : undefined;
  if (tab.input === undefined && !BUILT_IN_VIEWS.test(tab.label)) return { name: 'Browser', label: tab.label };
  return undefined;
}
export const activeViewName = (tab?: vscode.Tab) => activeView(tab)?.name;

const clean = (s: string) => s.replace(/["'<>`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Sites whose name may sit anywhere in a page title (Slack and Teams put it first, most others last). */
const KNOWN_SITES = [
  'GitLab', 'GitHub', 'Jira', 'Confluence', 'Bitbucket', 'Gmail', 'Google Docs', 'Google Sheets', 'Google Slides',
  'Google Drive', 'Google Calendar', 'Google Meet', 'Microsoft Teams', 'Outlook', 'SharePoint', 'OneDrive', 'Slack',
  'Trello', 'Notion', 'Figma', 'Miro', 'Claude', 'ChatGPT', 'YouTube', 'LinkedIn', 'Stack Overflow', 'Everhour',
  'Structurizr', 'Slov-Lex', 'Wikipedia',
];
const SEPARATORS = / [-–—·|:]{1,2} /;

/**
 * Browser time is grouped per site (clicking around one domain is one record; a new one only
 * when the domain changes). The API gives no URL for the integrated browser, only the tab label = page title, so the
 * site comes from the title: a known site name in any segment, else a host if the title is an address, else the
 * title's last segment.
 */
export function siteOf(title: string): string {
  const t = title.trim();
  const host = t.match(/^(?:https?:\/\/)?((?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?)(?:[/?#]|$)/i);
  if (host && !/\s/.test(t)) return host[1].replace(/^www\./i, '').toLowerCase();
  const parts = t.split(SEPARATORS).map((x) => x.trim()).filter(Boolean);
  for (const site of KNOWN_SITES) if (parts.some((x) => x.toLowerCase() === site.toLowerCase())) return site;
  const known = KNOWN_SITES.find((site) => new RegExp(`(^|\\W)${site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\W|$)`, 'i').test(t));
  if (known) return known;
  return clean(parts.length > 1 ? parts[parts.length - 1] : t) || 'page';
}

/** Mail: one unit per thread (subject). Browser: one unit per site. */
export const viewTitle = (v: { name: string; label: string }) => {
  const label = v.name === 'Browser' ? siteOf(v.label) : clean(v.label);
  return label ? `${v.name} · ${label}` : v.name;
};
const viewUnit = (v: { name: string; label: string }): Unit => ({ key: `editor:${viewTitle(v)}`, title: viewTitle(v), cwd: '' });

const workspaceUnit = (uri?: vscode.Uri): Unit => {
  const name = workspaceName(uri);
  const root = workspaceFolder(uri)?.uri.fsPath;
  const ctx = uri?.scheme === 'file' ? editorContext(uri.fsPath, root) : undefined;
  return { key: editorKey(name, ctx), title: editorTitle(name, ctx), cwd: root ?? '' };
};

const terminalCwd = (t: vscode.Terminal): string | undefined => {
  const si = (t as any).shellIntegration?.cwd as vscode.Uri | undefined;
  const opt = (t.creationOptions as vscode.TerminalOptions).cwd;
  return si?.fsPath ?? (typeof opt === 'string' ? opt : opt?.fsPath);
};

/**
 * Focus layer: which Claude session (by transcript id) or editor has the person's attention.
 * Only the focused window writes, and only on change, to the day's `focus.jsonl`.
 */
export function startFocusTracker(
  ctx: vscode.ExtensionContext,
  root: string,
  _store: TimerStore,
  idleMinutes: () => number,
  projectsDir: () => string,
) {
  const changed = new vscode.EventEmitter<void>();
  const firstPrompt = new Map<string, string>();
  const named = new Map<string, string>(); // session → /rename name from its transcript
  let current: Unit | null = null;
  let last: Unit | null = null;
  let lastInteraction = Date.now();

  const file = () => path.join(dayDir(root, localDate()), 'focus.jsonl');
  const write = (u: Unit | null) => {
    if ((u?.key ?? null) === (current?.key ?? null)) return;
    if (u && !vscode.window.state.focused) return;
    appendJsonl(file(), { ts: new Date().toISOString(), type: 'focus', key: u?.key ?? null, ...(u ? { title: u.title, cwd: u.cwd } : {}) });
    current = u;
    if (u) last = u;
    changed.fire();
  };
  const touch = () => (lastInteraction = Date.now());

  const sessionUnit = (session: string, title: string | undefined, cwd: string): Unit => ({
    key: `session:${session}`,
    title: title ?? named.get(session) ?? firstPrompt.get(session) ?? 'Claude session',
    cwd,
  });

  const fromTerminal = async (t: vscode.Terminal | undefined): Promise<Unit | null | undefined> => {
    if (!t) return undefined;
    const pid = await t.processId;
    // Opening the tab starts its session (you read before you type), also before any prompt.
    const running = pid === undefined ? undefined : await sessionInTerminal(pid);
    if (running && pid !== undefined) bindPid(root, pid, running.id);
    if (running?.name) named.set(running.id, running.name);
    if (!running && !isClaudeTerminal(t.name)) return workspaceUnit(); // a plain shell counts as work in the folder
    const title = titleFromTerminal(t.name);
    const b = readBindings(root);
    let session = running?.id ?? sessionForPid(b, pid);
    if (!session && title) {
      session = b.byTitle[title] ?? sessionByTitle(projectsDir(), title);
      if (session) bindTitle(root, title, session);
    }
    // An unnamed session without a prompt yet is unknown: keep the current unit until it gets one.
    return session ? sessionUnit(session, title, terminalCwd(t) ?? '') : undefined;
  };

  const onTerminal = async (t: vscode.Terminal | undefined) => {
    if (!vscode.window.state.focused) return;
    touch();
    const u = await fromTerminal(t);
    if (u !== undefined) write(u);
  };

  // Back to the terminal that was already active (from an editor, or another tab group) changes no active terminal:
  // a terminal tab becoming the active tab counts as opening it.
  const onTabs = () => {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (tab?.input instanceof vscode.TabInputTerminal) return void onTerminal(vscode.window.activeTerminal);
    const view = activeView(tab);
    if (view && vscode.window.state.focused) {
      touch();
      write(viewUnit(view));
    }
  };
  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTerminal((t) => void onTerminal(t)),
    vscode.window.tabGroups.onDidChangeTabs(onTabs),
    vscode.window.tabGroups.onDidChangeTabGroups(onTabs),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (!vscode.window.state.focused || e.textEditor.document.uri.scheme !== 'file') return;
      if (e.kind !== vscode.TextEditorSelectionChangeKind.Keyboard && e.kind !== vscode.TextEditorSelectionChangeKind.Mouse) return;
      touch();
      write(workspaceUnit(e.textEditor.document.uri));
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (!vscode.window.state.focused || !e.contentChanges.length || e.document !== vscode.window.activeTextEditor?.document) return;
      if (!e.document.isDirty) return; // reloaded from disk (Claude edited the open file): not the person editing
      if (!['file', 'untitled'].includes(e.document.uri.scheme)) return;
      touch();
      write(workspaceUnit(e.document.uri));
    }),
    vscode.window.onDidChangeWindowState((s) => {
      if (!s.focused) return write(null);
      if (s.active) touch();
      if (last && Date.now() - lastInteraction <= idleMinutes() * 60_000) write(last);
    }),
    changed,
  );
  const tick = setInterval(() => {
    const s = vscode.window.state;
    if (s.active) touch();
    else if (current && Date.now() - lastInteraction > idleMinutes() * 60_000) write(null);
  }, 30_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(tick) });

  return {
    onChange: changed.event,
    current: () => current,
    /** A prompt typed in any session: in the focused window it binds the active Claude terminal and takes the focus. */
    onPrompt: async (p: LivePrompt) => {
      if (p.title) named.set(p.session, p.title);
      if (!firstPrompt.has(p.session)) firstPrompt.set(p.session, p.text.replace(/\s+/g, ' ').slice(0, 60));
      // Typed elsewhere (phone, another machine) while this window just sits in front: not focus here.
      if (!vscode.window.state.focused || !vscode.window.state.active) return;
      touch();
      const t = vscode.window.activeTerminal;
      let title: string | undefined;
      if (t && isClaudeTerminal(t.name) && cwdMatches(terminalCwd(t), p.cwd)) {
        const pid = await t.processId;
        if (pid !== undefined) bindPid(root, pid, p.session);
        title = titleFromTerminal(t.name);
        if (title) bindTitle(root, title, p.session);
      }
      const u = sessionUnit(p.session, title, p.cwd);
      write(u);
      appendJsonl(file(), { ts: new Date().toISOString(), type: 'prompt', key: u.key, text: p.text.replace(/\s+/g, ' ').slice(0, 140) });
      changed.fire();
    },
  };
}
