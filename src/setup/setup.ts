import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as vscode from 'vscode';
import { candidateIssues } from '../collect/issues';
import { TRACKER_KEY, trackerProjects, trackerToken } from '../tracker/token';
import { trackerBase } from '../tracker/url';
import { mcpServers } from '../integrations/mcp';
import { issueRef, Fallback } from '../types';
import { claudeCandidates, mergeFallbacks, preselectProjects, splitList } from './pure';

export const TIMESHEET_KEY = 'worklog.timesheetKey';

const cfg = () => vscode.workspace.getConfiguration('worklog');
const save = (key: string, value: unknown) => cfg().update(key, value, vscode.ConfigurationTarget.Global);
const SKIP = 'Skip';

/** What the login shell resolves for `claude` (absolute paths only). */
function fromLoginShell(): Promise<string[]> {
  const shell = process.env.SHELL || '/bin/zsh';
  return new Promise((resolve) =>
    execFile(shell, ['-lc', 'command -v claude'], { timeout: 8000 }, (_e, out) => resolve(String(out ?? '').split('\n').filter((l) => l.startsWith('/')))),
  );
}

/**
 * Runs a CLI and returns stdout + stderr. A hung process (e.g. `claude mcp list` waiting on a server that never
 * answers) is killed after `timeoutMs`, and the output says so.
 */
export function run(cmd: string, args: string[], cwd: string, timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd, env: process.env, timeout: timeoutMs });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => resolve(`ERROR: ${e.message}`));
    p.on('close', (_code, signal) =>
      resolve(signal ? `${out}\nERROR: ${cmd} ${args.join(' ')} did not finish within ${timeoutMs / 1000} s` : out),
    );
  });
}

/** INTEGRATION — GitLab REST for setup: token check (/user) and the project list. See tracker/model.ts. */
async function gitlab(base: string, token: string, p: string): Promise<any> {
  const r = await fetch(`${base}/api/v4${p}`, { headers: { 'PRIVATE-TOKEN': token } });
  if (!r.ok) throw new Error(`GitLab ${r.status}`);
  return r.json();
}

/** INTEGRATION — timesheet key check (Everhour GET /users/me). See push/timesheet.ts. */
async function everhourMe(key: string): Promise<string | undefined> {
  try {
    const r = await fetch('https://api.everhour.com/users/me', { headers: { 'X-Api-Key': key } });
    if (!r.ok) return undefined;
    const j: any = await r.json();
    return j.name ?? j.email ?? 'signed in';
  } catch {
    return undefined;
  }
}

/** One step's yes/skip question; returns false when the person skips or closes it. */
async function step(n: number, title: string, detail: string, go = 'Continue'): Promise<boolean> {
  const c = await vscode.window.showInformationMessage(`Just work setup ${n}/8 · ${title}`, { modal: true, detail }, go, SKIP);
  return c === go;
}

/** "Just work: Set up" — every step can be skipped; running it again keeps what is already set. */
export async function runSetup(ctx: vscode.ExtensionContext) {
  // 1. Claude Code
  const candidates = claudeCandidates(os.homedir(), await fromLoginShell()).filter((p) => fs.existsSync(p));
  const currentPath = cfg().get<string>('claudePath', 'claude');
  if (!candidates.length) {
    vscode.window.showErrorMessage(
      'Just work: Claude Code was not found. Install it (https://docs.claude.com/claude-code), log in once with `claude`, then run "Just work: Set up" again.',
    );
    return;
  }
  const pathPick = await vscode.window.showQuickPick(
    candidates.map((p) => ({ label: p, description: p === currentPath ? 'current' : '' })),
    { title: 'Just work setup 1/8 · Claude Code binary (Esc = skip)', placeHolder: 'Pick the claude binary Just work should run' },
  );
  if (pathPick) await save('claudePath', pathPick.label);
  const claudePath = pathPick?.label ?? currentPath;

  // 2. Folder whose MCP servers Claude uses
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => ({ label: f.name, description: f.uri.fsPath, path: f.uri.fsPath }));
  const choose = { label: '$(folder) Choose folder…', description: '', path: '' };
  const cwdPick = await vscode.window.showQuickPick([...folders, choose], {
    title: 'Just work setup 2/8 · Folder Claude runs in — its MCP servers (calendar, GitLab) are used (Esc = skip)',
    placeHolder: cfg().get<string>('claudeCwd') || 'not set: the first workspace folder is used',
  });
  let cwd = cfg().get<string>('claudeCwd') || folders[0]?.path || os.homedir();
  if (cwdPick === choose) {
    const dir = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, title: 'Folder Claude runs in' });
    if (dir?.[0]) cwd = dir[0].fsPath;
    if (dir?.[0]) await save('claudeCwd', cwd);
  } else if (cwdPick) {
    cwd = cwdPick.path;
    await save('claudeCwd', cwd);
  }

  // 3. MCP servers (information only)
  const mcp = await run(claudePath, ['mcp', 'list'], cwd);
  const has = (s: string) => mcp.includes(s);
  const srv = mcpServers({ calendar: cfg().get<string>('mcp.calendarServer', ''), issues: cfg().get<string>('mcp.issueServer', '') });
  await vscode.window.showInformationMessage('Just work setup 3/8 · MCP servers', {
    modal: true,
    detail: [
      `${has(srv.calendar) ? '✓' : '✗'} ${srv.calendar} — ${has(srv.calendar) ? 'found' : 'missing: meetings will not load. Add your calendar MCP server for this folder, or set worklog.mcp.calendarServer.'}`,
      `${has(srv.issues) ? '✓' : '✗'} ${srv.issues} — ${has(srv.issues) ? 'found' : 'missing: issue comments at Close the day will fail. Add your issue-tracker MCP server for this folder, or set worklog.mcp.issueServer.'}`,
      mcp.startsWith('ERROR') ? `Claude could not run: ${mcp}` : '',
    ]
      .filter(Boolean)
      .join('\n'),
  });

  // 4. GitLab token
  const base = trackerBase();
  let token = await trackerToken(ctx.secrets);
  let who: string | undefined;
  if (token) who = await gitlab(base, token, '/user').then((u) => u.username, () => undefined);
  if (who) {
    vscode.window.showInformationMessage(`Just work setup 4/8 · GitLab: signed in as ${who}.`);
  } else {
    const v = await vscode.window.showInputBox({
      title: 'Just work setup 4/8 · GitLab token (Esc = skip)',
      prompt: 'Personal access token with read_api scope (GitLab → Preferences → Access tokens); Just work only reads, comments go through your agent',
      password: true,
      ignoreFocusOut: true,
    });
    if (v) {
      who = await gitlab(base, v.trim(), '/user').then((u) => u.username, () => undefined);
      if (who) {
        await ctx.secrets.store(TRACKER_KEY, v.trim());
        token = v.trim();
        vscode.window.showInformationMessage(`Just work: GitLab signed in as ${who}.`);
      } else vscode.window.showWarningMessage('Just work: GitLab did not accept that token — not saved.');
    }
  }

  // 5. Projects
  let projects = trackerProjects();
  if (token && who) {
    const all: any[] = await gitlab(base, token, '/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100').catch(() => []);
    const paths = all.map((p) => String(p.path_with_namespace));
    const pre = preselectProjects(paths, projects);
    const picked = await vscode.window.showQuickPick(
      paths.map((p) => ({ label: p, picked: pre.has(p) })),
      { title: 'Just work setup 5/8 · Projects whose open tasks you log time on (Esc = skip)', canPickMany: true, matchOnDescription: true },
    );
    if (picked) {
      projects = picked.map((p) => p.label);
      await save('gitlabProjects', projects);
    }
  }

  // 6. Fallback tasks
  if (token && who && (await step(6, 'Fallback tasks', 'Fallback tasks catch time that fits no specific task — e.g. customer meetings, internal meetings, project management, tooling. You pick them and say in one sentence what belongs on each; Close the day uses that sentence.'))) {
    const existing = cfg().get<Fallback[]>('fallbackIssues', []);
    const issues = await candidateIssues(base, token, projects, existing.map((f) => f.ref)).catch(() => []);
    const current = new Set(existing.map((f) => f.ref));
    const picked = await vscode.window.showQuickPick(
      issues.map((i) => ({ label: i.title, description: issueRef(i), picked: current.has(issueRef(i)) })),
      { title: 'Fallback tasks — time that fits no specific task lands here (type to filter)', canPickMany: true, matchOnDescription: true },
    );
    if (picked) {
      const purposes: Record<string, string> = {};
      for (const p of picked) {
        const v = await vscode.window.showInputBox({
          title: `What belongs on "${p.label}"?`,
          prompt: 'One sentence, e.g. "Meetings with the customer when no specific task fits"',
          value: existing.find((f) => f.ref === p.description)?.purpose ?? '',
          ignoreFocusOut: true,
        });
        if (v !== undefined) purposes[p.description!] = v;
      }
      await save('fallbackIssues', mergeFallbacks(existing, picked.map((p) => p.description!), purposes));
    }
  }

  // 7. Everhour
  const oldKey = await ctx.secrets.get(TIMESHEET_KEY);
  const oldWho = oldKey ? await everhourMe(oldKey) : undefined;
  const ek = await vscode.window.showInputBox({
    title: `Just work setup 7/8 · Everhour API token${oldWho ? ` (now: ${oldWho} — Esc keeps it)` : ' (Esc = skip)'}`,
    prompt: 'Your own token: Everhour → My Profile → API Token',
    password: true,
    ignoreFocusOut: true,
  });
  if (ek) {
    const name = await everhourMe(ek.trim());
    if (name) {
      await ctx.secrets.store(TIMESHEET_KEY, ek.trim());
      vscode.window.showInformationMessage(`Just work: Everhour signed in as ${name}.`);
    } else vscode.window.showWarningMessage('Just work: Everhour did not accept that token — not saved.');
  }

  // 8. Personal folders
  const personal = await vscode.window.showInputBox({
    title: 'Just work setup 8/8 · Personal folders, never reported (Esc = skip)',
    prompt: 'Comma-separated parts of folder paths, e.g. github/me/personal, /finances',
    value: cfg().get<string[]>('personalPathPatterns', []).join(', '),
    ignoreFocusOut: true,
  });
  if (personal !== undefined) await save('personalPathPatterns', splitList(personal));

  await vscode.commands.executeCommand('worklog.checkSetup');
  const open = await vscode.window.showInformationMessage('Just work setup done. Reload other VS Code windows to use the new settings.', 'Open Just work');
  if (open) vscode.commands.executeCommand('workbench.view.extension.worklog');
}

/** First start without any setup: offer it once. */
export async function offerSetup(ctx: vscode.ExtensionContext) {
  if (ctx.globalState.get<boolean>('worklog.setupOffered')) return;
  const configured = cfg().inspect<string>('claudePath')?.globalValue || (await ctx.secrets.get(TIMESHEET_KEY));
  if (configured) return;
  await ctx.globalState.update('worklog.setupOffered', true);
  const c = await vscode.window.showInformationMessage('Just work is installed. Set it up now? (about 3 minutes)', 'Set up Just work');
  if (c) vscode.commands.executeCommand('worklog.setup');
}
