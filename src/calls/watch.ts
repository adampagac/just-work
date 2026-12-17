import * as path from 'path';
import * as vscode from 'vscode';
import { claim, readMeetings } from '../cache';
import { readJson, writeJson } from '../store';
import { localDate, localHM } from '../time';
import { TimerDeps } from '../timer/commands';
import { Source, TaskRef } from '../timer/state';
import { countdown } from '../auto/countdown';
import { pairMeeting, readCalls } from './detect';

/** Shared by all windows: whichever window runs this minute's check continues where the last one stopped. */
export interface CallWatchState {
  on: boolean;
  app?: 'teams' | 'browser' | 'slack';
  since?: string;
  lastSeen?: string;
  firstMissAt?: string;
  misses: number;
  tracking?: { kind: 'meeting'; meetingId: string } | { kind: 'call'; ref: string; title: string; prev?: { task: TaskRef; source: Source } } | { kind: 'none' };
}

const stateFile = (root: string) => path.join(root, 'call-state.json');
export const readCallState = (root: string): CallWatchState => readJson<CallWatchState>(stateFile(root)) ?? { on: false, misses: 0 };
const writeCallState = (root: string, s: CallWatchState) => writeJson(stateFile(root), s);

const label = (app?: string) => (app === 'teams' ? 'Teams call' : app === 'slack' ? 'Slack call' : 'Browser call');

/**
 * Every 60 s, in one window: is a Teams or browser call running (power assertions)? A call is paired with the
 * calendar meeting it belongs to; without one, the person is offered to track it. Two checks without the call end it.
 */
export function startCallWatch(ctx: vscode.ExtensionContext, d: TimerDeps) {
  if (process.platform !== 'darwin') return;
  const enabled = () => vscode.workspace.getConfiguration('worklog').get<boolean>('callDetection', true);

  const check = async () => {
    if (!enabled() || !claim(d.root, `call-check-${Math.floor(Date.now() / 60_000)}`)) return;
    const seen = await readCalls();
    const active = seen.teams || seen.browser || seen.slack;
    const now = new Date();
    const nowIso = now.toISOString();
    const st = readCallState(d.root);

    if (active) {
      st.misses = 0;
      st.firstMissAt = undefined;
      st.lastSeen = nowIso;
      if (!st.on) {
        st.on = true;
        st.app = seen.teams ? 'teams' : seen.slack ? 'slack' : 'browser';
        // The call began when its assertion was taken (noticed late after a reload, or a new detector): not today
        // before midnight, and not before the timer's last change, so the log never contradicts the timer.
        const s = d.store.get();
        const floor = Math.max(new Date(new Date(now).setHours(0, 0, 0, 0)).getTime(), s.since ? new Date(s.since).getTime() : 0); // since = last start, pause or stop
        const since = new Date(Math.max(floor, now.getTime() - (seen.ageSec ?? 0) * 1000));
        st.since = since.toISOString();
        st.tracking = { kind: 'none' };
        d.store.log(localDate(since), { ts: st.since, type: 'call', on: true, app: st.app });
        writeCallState(d.root, st);
        await onCallStart(st, now);
      } else {
        // Back-to-back meetings on one call, or a meeting starting while a call runs: follow the calendar.
        const m = pairMeeting(readMeetings(d.root, localDate(now)) ?? [], now.getTime());
        if (m && !(st.tracking?.kind === 'meeting' && st.tracking.meetingId === m.id)) await startMeeting(st, m.id, m.summary);
      }
      writeCallState(d.root, st);
      return;
    }

    if (!st.on) return;
    st.misses++;
    st.firstMissAt ??= nowIso;
    if (st.misses < 2) return writeCallState(d.root, st);
    // Ended: at the first check that no longer saw it.
    const endIso = st.firstMissAt;
    d.store.log(localDate(new Date(endIso)), { ts: endIso, type: 'call', on: false, app: st.app ?? 'browser' });
    const tracking = st.tracking;
    writeCallState(d.root, { on: false, misses: 0 });
    await onCallEnd(tracking, endIso);
  };

  const startMeeting = async (st: CallWatchState, id: string, summary: string) => {
    const s = d.store.get();
    if (!(s.status === 'running' && s.task?.meetingId === id))
      d.store.dispatch({ type: 'start', at: new Date().toISOString(), task: { ref: `meeting:${id}`, title: summary, meetingId: id }, source: 'meeting' });
    st.tracking = { kind: 'meeting', meetingId: id };
  };

  const onCallStart = async (st: CallWatchState, now: Date) => {
    const m = pairMeeting(readMeetings(d.root, localDate(now)) ?? [], now.getTime());
    if (m) return startMeeting(st, m.id, m.summary);
    // No meeting: offer to track the call itself; it ends with the call.
    if (!claim(d.root, `call-offer-${st.since}`)) return;
    const seconds = vscode.workspace.getConfiguration('worklog.autoStart').get<number>('countdownSeconds', 10);
    const go = await countdown(`Just work: ${label(st.app)} — tracking it. Cancel = don't track`, seconds, 'tracking');
    if (!go) return;
    const s = d.store.get();
    const prev = s.status === 'running' && s.task && s.source ? { task: s.task, source: s.source } : undefined;
    const ref = `call:${st.since}`;
    const title = `${label(st.app)} ${localHM(new Date(st.since!))}`;
    d.store.dispatch({ type: 'start', at: st.since!, task: { ref, title }, source: 'manual' });
    // The caller writes `st` back after this returns; without this it overwrites the tracking with 'none'.
    st.tracking = { kind: 'call', ref, title, prev };
    const cur = readCallState(d.root);
    if (cur.on && cur.since === st.since) writeCallState(d.root, { ...cur, tracking: { kind: 'call', ref, title, prev } });
  };

  const onCallEnd = async (tracking: CallWatchState['tracking'], endIso: string) => {
    const s = d.store.get();
    if (tracking?.kind === 'meeting') {
      const m = (readMeetings(d.root, localDate(new Date(endIso))) ?? []).find((x) => x.id === tracking.meetingId);
      // Ended before the calendar end: the calendar slot stays the meeting's (the end trigger stops it).
      if (!m || endIso < m.end || !(s.status === 'running' && s.task?.meetingId === m.id)) return;
      // Ended means stopped, not paused: a paused meeting stayed in the header until stopped by hand.
      d.store.dispatch({ type: 'stop', at: endIso });
      const prev = s.previous;
      const c = await vscode.window.showInformationMessage(`Just work: "${m.summary}" ended (call ended) — timer stopped.`, ...(prev ? [`Resume "${prev.task.title}"`] : []));
      if (c && prev) d.store.dispatch({ type: 'start', at: new Date().toISOString(), task: prev.task, source: 'manual' });
      return;
    }
    if (tracking?.kind === 'call') {
      if (!(s.status === 'running' && s.task?.ref === tracking.ref)) return;
      d.store.dispatch({ type: 'stop', at: endIso });
      const prev = tracking.prev;
      const c = await vscode.window.showInformationMessage(`Just work: ${tracking.title} ended — timer stopped.`, ...(prev ? [`Resume "${prev.task.title}"`] : []));
      if (c && prev) d.store.dispatch({ type: 'start', at: new Date().toISOString(), task: prev.task, source: prev.source === 'meeting' ? 'manual' : prev.source });
    }
  };

  const t = setInterval(() => void check(), 60_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(t) });
}
