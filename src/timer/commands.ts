import { taskLabel } from '../integrations/taskUrl';
import * as vscode from 'vscode';
import { readIssues, readMeetings, rememberTask } from '../cache';
import { taskColorId } from '../ui/taskColor';
import { DURATION_PRESETS } from '../ui/durationInput';
import { recentTasks } from './recentCounts';
import { ClaudeOptions } from '../claude';
import { loadProjectIssues, pickerSections, PROJECT_ISSUES_MAX_AGE, projectIssuesAge, readProjectIssues } from '../tracker/projectIssues';
import { localDate, localHM, parseDuration, hm } from '../time';
import { issueRef, Issue } from '../types';
import { TaskRef, UNASSIGNED } from './state';
import { TimerStore } from './store';

export interface TimerDeps {
  root: string;
  store: TimerStore;
  claude: () => ClaudeOptions;
  projects: () => string[];
  fallbackRefs: () => string[];
  /** Issue-tracker API access for the "any task" list; undefined without a token. */
  tracker: () => Promise<{ base: string; token: string } | undefined>;
}

const now = () => new Date().toISOString();
export const issueTask = (i: Issue): TaskRef => ({ ref: issueRef(i), title: i.title, issue: i });

/** Reloads the open issues of my projects from the issue tracker (about a second, no agent call). */
export async function refreshIssues(d: TimerDeps): Promise<Issue[]> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Just work: loading open tasks from the issue tracker…' }, async () =>
    loadProjectIssues(d.root, await d.tracker(), d.projects(), d.fallbackRefs(), true),
  );
}

/** Project issues for the picker: the cache, refreshed first when older than 10 min — but never waiting more than ~1.5 s. */
async function projectIssuesForPicker(d: TimerDeps): Promise<Issue[]> {
  if (projectIssuesAge(d.root) < PROJECT_ISSUES_MAX_AGE) return readProjectIssues(d.root);
  const load = d.tracker().then((g) => loadProjectIssues(d.root, g, d.projects(), d.fallbackRefs(), true));
  const timeout = new Promise<Issue[]>((r) => setTimeout(() => r(readProjectIssues(d.root)), 1500));
  return Promise.race([load, timeout]);
}

type Pick = vscode.QuickPickItem & { task?: TaskRef };

/**
 * Duration without typing: pick a preset, or type any value (1:20, 1.5, 45m) and press Enter.
 * Resolves to the duration as text parseDuration accepts, undefined on Esc.
 */
export function pickDuration(title: string): Promise<string | undefined> {
  const presets = DURATION_PRESETS.map((m) => ({ label: hm(m), description: m < 60 ? `${m} min` : `${m / 60} h` }));
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick<vscode.QuickPickItem>();
    qp.title = title;
    qp.placeholder = 'Pick a duration, or type one (1:20, 1.5, 45m) and press Enter';
    qp.items = presets;
    qp.activeItems = [presets[1]];
    qp.onDidChangeValue((v) => {
      const sec = parseDuration(v);
      qp.items = sec ? [{ label: hm(Math.round(sec / 60)), description: `typed: ${v}`, alwaysShow: true }, ...presets] : presets;
    });
    let done = false;
    qp.onDidAccept(() => {
      done = true;
      resolve(qp.selectedItems[0]?.label ?? (parseDuration(qp.value) ? qp.value : undefined));
      qp.hide();
    });
    qp.onDidHide(() => {
      if (!done) resolve(undefined);
      qp.dispose();
    });
    qp.show();
  });
}

/** The task's colour as a filled dot (same colour as in the sidebar and the review). */
const dot = (issue?: Issue) => {
  const id = taskColorId(issue);
  return id ? new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(id)) : undefined;
};

/** "Start now, choose the task later", recent tasks (most often started first), today's meetings, my tasks, then every other open task of my projects (logging time on others' tasks is fine). */
export async function pickTask(d: TimerDeps, opts: { meetings: boolean; title: string; startNow?: boolean }): Promise<TaskRef | undefined> {
  const issues = readIssues(d.root);
  const items: Pick[] = [];
  if (opts.startNow) items.push({ label: '$(play) Start now, choose the task later', description: 'set it with ✎ or leave it to Close the day', task: UNASSIGNED });
  const recent = recentTasks(d.root);
  if (recent.length) {
    items.push({ label: 'Recent', kind: vscode.QuickPickItemKind.Separator });
    for (const { task: t, times } of recent)
      items.push({
        label: t.title,
        description: [t.issue ? taskLabel(t.issue) : t.ref, times ? `${times}×` : ''].filter(Boolean).join(' · '),
        iconPath: dot(t.issue),
        task: t,
      });
  }
  if (opts.meetings) {
    const meetings = (readMeetings(d.root, localDate()) ?? []).filter((m) => !m.personal);
    if (meetings.length) {
      items.push({ label: "Today's meetings", kind: vscode.QuickPickItemKind.Separator });
      for (const m of meetings)
        items.push({ label: m.summary, description: `${localHM(new Date(m.start))}–${localHM(new Date(m.end))}`, task: { ref: `meeting:${m.id}`, title: m.summary, meetingId: m.id } });
    }
  }
  const sections = pickerSections(issues, await projectIssuesForPicker(d), recent.map((r) => r.task.ref));
  if (sections.mine.length) {
    items.push({ label: 'My tasks', kind: vscode.QuickPickItemKind.Separator });
    for (const i of sections.mine) items.push({ label: i.title, description: taskLabel(i), iconPath: dot(i), task: issueTask(i) });
  }
  if (sections.others.length) {
    items.push({ label: 'Other open tasks in my projects', kind: vscode.QuickPickItemKind.Separator });
    for (const i of sections.others) items.push({ label: i.title, description: `${taskLabel(i)}${i.assignees?.length ? ` · ${i.assignees.join(', ')}` : ''}`, iconPath: dot(i), task: issueTask(i) });
  }
  const choice = await vscode.window.showQuickPick(items, { title: opts.title, matchOnDescription: true, placeHolder: 'What are you working on? Type a title, t-450 or #521' });
  if (!choice) return undefined;
  return choice.task;
}

export function startTask(d: TimerDeps, task: TaskRef, source: 'manual' | 'auto') {
  const ok = d.store.dispatch({ type: 'start', at: now(), task, source });
  if (ok) rememberTask(d.root, task);
  return ok;
}

export function registerTimerCommands(ctx: vscode.ExtensionContext, d: TimerDeps) {
  const reg = (id: string, fn: (...a: any[]) => any) => ctx.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg('worklog.start', async () => {
    const s = d.store.get();
    const t = await pickTask(d, {
      meetings: true,
      title: s.status === 'idle' ? 'Start timer on…' : 'Switch timer to…',
      startNow: !(s.status === 'running' && s.task?.ref === UNASSIGNED.ref),
    });
    if (t) startTask(d, t, 'manual');
  });
  reg('worklog.switchTask', () => vscode.commands.executeCommand('worklog.start'));
  // Start without choosing: the task can be set later on the running entry (✎) or left to Close day.
  reg('worklog.startNow', () => {
    const s = d.store.get();
    if (s.status === 'paused') return d.store.dispatch({ type: 'resume', at: now() });
    if (s.status === 'idle') startTask(d, UNASSIGNED, 'manual');
  });
  reg('worklog.pause', () => d.store.dispatch({ type: 'pause', at: now(), manual: true }));
  reg('worklog.resume', () => d.store.dispatch({ type: 'resume', at: now() }));
  reg('worklog.stop', () => d.store.dispatch({ type: 'stop', at: now() }));
  reg('worklog.refreshIssues', () => refreshIssues(d));

  reg('worklog.addManual', async () => {
    // Enter time: just the duration (and a note); the task is set later with ✎ or left to Close day.
    const dur = await pickDuration('Enter time today');
    if (!dur) return;
    const note = (await vscode.window.showInputBox({ prompt: 'What was it (optional — helps Close day choose the task)' })) ?? '';
    const minutes = Math.max(1, Math.round(parseDuration(dur)! / 60));
    d.store.log(localDate(), { ts: now(), type: 'manual', minutes, note });
    vscode.window.showInformationMessage(`Just work: ${hm(minutes)} entered for today — set the task with ✎ in Time entries, or leave it to Close day.`);
  });

  reg('worklog.addPrep', async (meetingId?: string) => {
    const meetings = (readMeetings(d.root, localDate()) ?? []).filter((m) => !m.personal);
    if (!meetings.length) return void vscode.window.showInformationMessage('Just work: no meetings cached for today yet.');
    const given = meetings.find((x) => x.id === meetingId);
    const m = given
      ? { m: given }
      : await vscode.window.showQuickPick(
          meetings.map((x) => ({ label: x.summary, description: `${localHM(new Date(x.start))}–${localHM(new Date(x.end))}`, m: x })),
          { title: 'Preparation outside VS Code — for which meeting?' },
        );
    if (!m) return;
    const min = await vscode.window.showQuickPick(['15', '30', '45', '60'], { title: `Minutes of preparation outside VS Code for "${m.m.summary}"` });
    if (!min) return;
    d.store.log(localDate(), { ts: now(), type: 'prep', meetingId: m.m.id, meetingTitle: m.m.summary, minutes: Number(min) });
    vscode.window.showInformationMessage(`Just work: ${min} min preparation added to "${m.m.summary}".`);
  });

  reg('worklog.menu', async () => {
    const s = d.store.get();
    const items: (vscode.QuickPickItem & { cmd: string })[] = [];
    if (s.status === 'running') items.push({ label: '$(debug-pause) Pause', cmd: 'worklog.pause' });
    if (s.status === 'paused') items.push({ label: '$(play) Resume', description: s.task?.title, cmd: 'worklog.resume' });
    items.push({ label: s.status === 'idle' ? '$(play) Start timer…' : '$(arrow-swap) Switch task…', cmd: 'worklog.start' });
    items.push({ label: '$(add) Add manual entry…', cmd: 'worklog.addManual' });
    items.push({ label: '$(add) Add meeting prep (outside VS Code)…', cmd: 'worklog.addPrep' });
    items.push({ label: '$(graph-line) Show timeline', cmd: 'worklog.showTimeline' });
    items.push({ label: '$(check) Close the day', cmd: 'worklog.closeDay' });
    if (s.status !== 'idle') items.push({ label: '$(debug-stop) Stop', cmd: 'worklog.stop' });
    const c = await vscode.window.showQuickPick(items, { title: 'Just work' });
    if (c) vscode.commands.executeCommand(c.cmd);
  });
}
