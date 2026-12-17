import * as vscode from 'vscode';
import { localDate, localHM } from '../time';
import { pickTask, TimerDeps } from './commands';
import { claim } from '../cache';

/**
 * Called when a window regains focus with the time of the last interaction in any window.
 * If the timer kept running through a longer absence, the person decides what that time was.
 */
export async function checkIdle(d: TimerDeps, lastActive: string | undefined, idleMinutes: number) {
  const s = d.store.get();
  if (s.status !== 'running' || !lastActive) return;
  // In a meeting or a call, time away from VS Code is the meeting.
  if (/^(meeting|call):/.test(s.task?.ref ?? '')) return;
  const from = new Date(Math.max(new Date(lastActive).getTime(), new Date(s.since!).getTime()));
  const to = new Date(); // back now: a later answer does not stretch the absence
  const minutes = Math.round((to.getTime() - from.getTime()) / 60_000);
  if (minutes <= idleMinutes) return;
  // One question per absence: focus changes before the next input are the same absence (also in other windows).
  if (!claim(d.root, `away-${from.toISOString()}`)) return;
  const label = `${localHM(from)}–${localHM(to)}`;
  const discard = `Discard ${minutes} min`;
  const c = await vscode.window.showWarningMessage(
    `Just work: you were away ${minutes} min (${label}) while the timer ran on "${s.task?.title}". ${discard} removes only that time, from every counter; Keep counts it.`,
    'Keep',
    discard,
    'Assign to…',
  );
  if (c === 'Keep' || !c) return;
  d.store.log(localDate(from), { ts: to.toISOString(), type: 'discard', from: from.toISOString(), to: to.toISOString() });
  if (c === 'Assign to…') {
    const t = await pickTask(d, { meetings: false, title: `Assign ${minutes} min (${label}) to…` });
    if (t?.issue) d.store.log(localDate(from), { ts: to.toISOString(), type: 'manual', issue: t.issue, minutes: Math.max(15, Math.round(minutes / 15) * 15), note: 'Work away from VS Code' });
  }
}
