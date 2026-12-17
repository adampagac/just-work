import * as vscode from 'vscode';
import { claim, readIssues, readMeetings } from '../cache';
import { localDate } from '../time';
import { issueTask, startTask, TimerDeps } from '../timer/commands';
import { canAutoStart, TaskRef } from '../timer/state';
import { issueFromBranch, projectFromRemote } from '../integrations/branchTask';
import { notify } from '../ui/notify';
import { countdown } from './countdown';
import { readCallState } from '../calls/watch';

const THROTTLE_MS = 30 * 60_000;

interface AutoConfig {
  branch: boolean;
  meeting: boolean;
  seconds: number;
}

const conf = (): AutoConfig => {
  const c = vscode.workspace.getConfiguration('worklog.autoStart');
  return { branch: c.get('branch', true), meeting: c.get('meeting', true), seconds: c.get('countdownSeconds', 10) };
};

export function startTriggers(ctx: vscode.ExtensionContext, d: TimerDeps) {
  const lastFired = new Map<string, number>();
  const throttled = (kind: string) => {
    const t = lastFired.get(kind) ?? 0;
    if (Date.now() - t < THROTTLE_MS) return true;
    lastFired.set(kind, Date.now());
    return false;
  };

  const offer = async (kind: string, key: string, task: TaskRef, why: string) => {
    if (!canAutoStart(d.store.get(), task) || throttled(kind) || !claim(d.root, `${kind}-${key}`)) return;
    if (await countdown(`Just work: ${why} — timer switches to "${task.title}"`, conf().seconds)) startTask(d, task, 'auto');
  };

  // Branch switch in any repository of this window.
  const git = vscode.extensions.getExtension('vscode.git');
  const watchRepo = (repo: any) => {
    let head: string | undefined = repo.state.HEAD?.name;
    ctx.subscriptions.push(
      repo.state.onDidChange(() => {
        const name: string | undefined = repo.state.HEAD?.name;
        if (!name || name === head) return;
        head = name;
        if (!conf().branch) return;
        const remote = repo.state.remotes?.[0]?.fetchUrl ?? '';
        const issue = issueFromBranch(name, projectFromRemote(remote), readIssues(d.root));
        if (issue) offer('branch', `${name}-${Math.floor(Date.now() / THROTTLE_MS)}`, issueTask(issue), `branch ${name}`);
      }),
    );
  };
  Promise.resolve(git?.activate()).then((exp: any) => {
    const api = exp?.getAPI?.(1);
    if (!api) return;
    api.repositories.forEach(watchRepo);
    ctx.subscriptions.push(api.onDidOpenRepository(watchRepo));
  });

  // Meeting start and end, from the morning calendar cache.
  const tick = async () => {
    if (!conf().meeting) return;
    const now = Date.now();
    for (const m of readMeetings(d.root, localDate()) ?? []) {
      if (m.personal) continue;
      const start = new Date(m.start).getTime();
      const end = new Date(m.end).getTime();
      if (now >= start && now < start + 5 * 60_000 && claim(d.root, `meeting-start-${m.id}`)) {
        notify(`Meeting "${m.summary}" started — counted as attended.`);
        const go = await countdown(`Just work: meeting "${m.summary}" — tracking it. Cancel = not attending`, conf().seconds, 'tracking');
        if (go) {
          d.store.dispatch({ type: 'start', at: new Date().toISOString(), task: { ref: `meeting:${m.id}`, title: m.summary, meetingId: m.id, autoStarted: true }, source: 'meeting' });
        } else {
          d.store.log(localDate(), { ts: new Date().toISOString(), type: 'not-attending', meetingId: m.id });
          notify(`"${m.summary}" marked as not attended.`);
        }
      }
      const s = d.store.get();
      // A call still running past the calendar end keeps the meeting going; the call watch stops it when the call ends.
      if (now >= end && s.status === 'running' && s.task?.meetingId === m.id && !readCallState(d.root).on && claim(d.root, `meeting-end-${m.id}`)) {
        // At the calendar end the meeting timer stops by itself (not pauses: a paused meeting stayed in the header);
        // only the person can keep it running.
        const prev = s.previous;
        const pausedAt = new Date(Math.min(now, end + 60_000)).toISOString();
        d.store.dispatch({ type: 'stop', at: pausedAt });
        const c = await vscode.window.showInformationMessage(
          `Just work: "${m.summary}" ended — timer stopped.`,
          'Still in the meeting',
          ...(prev ? [`Resume "${prev.task.title}"`] : []),
        );
        // Either answer counts from the pause, not from the click: the person was in the meeting (or back at work) all along.
        if (c === 'Still in the meeting') d.store.dispatch({ type: 'start', at: pausedAt, task: { ref: `meeting:${m.id}`, title: m.summary, meetingId: m.id }, source: 'meeting' });
        else if (c?.startsWith('Resume') && prev) d.store.dispatch({ type: 'start', at: pausedAt, task: prev.task, source: 'manual' });
      }
    }
  };
  const t = setInterval(() => void tick(), 30_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(t) });
  void tick();
}
