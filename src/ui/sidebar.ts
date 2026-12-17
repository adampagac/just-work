import { taskNumber } from '../integrations/taskUrl';
import * as vscode from 'vscode';
import { cspNonce } from './nonce';
import { issueUrl } from '../tracker/url';
import { dayLabel, PendingDay, pendingDays } from '../day/pending';
import { readSnapshot } from '../tracker/poller';
import { FocusEvent, focusIntervals } from '../focus/log';
import { dayDir, readJsonl } from '../store';
import { localDate, localHM, parseDuration, hm } from '../time';
import { assignments, fullMeetingSet, meetingTrackStart, notAttendingSet, unitEdits } from '../timer/log';
import { meetingsLoadedAt, readCalendarProblem, readMeetings } from '../cache';
import { issueTask, startTask, TimerDeps } from '../timer/commands';
import { TaskRef, TimerState, UNASSIGNED } from '../timer/state';
import { TimerStore } from '../timer/store';
import { Issue } from '../types';
import { hms, todayModel } from './today';
import { todayTotals, TodayTotals } from './dayTotal';
import { Unit } from '../day/consolidate';
import { searchKey, TASK_SEARCH_JS } from './taskSearch';
import { readProjectIssues } from '../tracker/projectIssues';
import { epicTitle, syncColors, taskCssColor } from './taskColor';
import { DURATION_CSS, DURATION_JS, durationField } from './durationInput';
import { dayName } from './locale';

/**
 * The task's colour strip at the left edge: its epic's colour, grey without an epic. Hovering it shows the epic's name
 * (epics are no longer headings, the colour is the only epic signal).
 */
export const stripe = (issue?: Parameters<typeof taskCssColor>[0], esc: (s: unknown) => string = String) => {
  if (!issue) return '<span class="stp" style="--c:var(--vscode-panel-border)"></span>';
  const t = epicTitle(issue);
  return `<span class="stp${t ? '' : ' ne'}" style="--c:${taskCssColor(issue)}"><span>${esc(t ?? 'No epic')}</span></span>`;
};
import { needsYou, NeedsYou, NO_NEEDS } from './needs';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const COMMANDS = new Set([
  'worklog.start',
  'worklog.startNow',
  'worklog.pause',
  'worklog.resume',
  'worklog.stop',
  'worklog.addManual',
  'worklog.addPrep',
  'worklog.showTimeline',
  'worklog.help',
  'worklog.closeDay',
  'worklog.setTrackerToken',
]);

const ago = (iso?: string) => {
  if (!iso) return 'never';
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  return s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

/** "HH:MM" on the day of `dayIso` → ISO, or undefined when empty/invalid. */
function atTime(dayIso: string, hhmm: string): string | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
  if (!m) return undefined;
  const d = new Date(dayIso);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return d.toISOString();
}

/** Marks calendar-event entries (meetings and their preparation) in the time entries list. */
const EVENT_ICON =
  '<svg class="ev" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" role="img" aria-label="Meeting"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>';

/** Timer task for work on an unlinked merge request (no issue: the split assigns it). */
export const mrTaskRef = (mr: { project: string; iid: number }) => `mr:${mr.project}!${mr.iid}`;

/** The Just work view: timer, my tasks (epic colour, drag to reorder), my merge requests, today's editable time entries. */
export class SidebarProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private editing = false;
  private pending = false;

  constructor(
    private store: TimerStore,
    private deps: TimerDeps,
    private hasToken: () => Thenable<boolean>,
    private refreshers: { meetings: () => Promise<void> },
  ) {}

  private refreshing = new Set<string>();
  private pendingCache?: { at: number; days: PendingDay[] };

  /** Unclosed earlier days, recomputed at most once a minute (reads only local files). */
  private openDays(): PendingDay[] {
    if (this.pendingCache && Date.now() - this.pendingCache.at < 60_000) return this.pendingCache.days;
    const wc = vscode.workspace.getConfiguration('worklog');
    const days = pendingDays(this.deps.root, wc.get<string[]>('personalPathPatterns', []), wc.get<number>('idleMinutes', 5));
    this.pendingCache = { at: Date.now(), days };
    return days;
  }

  /** Forget the cached list (after a close or skip). */
  invalidatePending() {
    this.pendingCache = undefined;
  }

  private needs: NeedsYou = NO_NEEDS;
  /** Called when what needs the person changes (the status bar follows). */
  onNeeds?: () => void;
  currentNeeds = () => this.needs;

  /** Recounts what needs the person and shows it on the activity-bar icon, also while the panel is hidden. */
  private async updateNeeds() {
    const date = localDate();
    const n = needsYou({
      pending: this.openDays(),
      tokenMissing: !(await this.hasToken()),
      calendarProblem: readCalendarProblem(this.deps.root, date),
      meetingsLoaded: readMeetings(this.deps.root, date) !== undefined,
    });
    if (this.view) this.view.badge = n.count ? { value: n.count, tooltip: `Just work needs you: ${n.reasons.join(' · ')}` } : undefined;
    if (JSON.stringify(n) === JSON.stringify(this.needs)) return;
    this.needs = n;
    this.onNeeds?.();
  }

  private async refresh(what: 'meetings') {
    if (this.refreshing.has(what)) return;
    this.refreshing.add(what);
    this.render();
    try {
      await this.refreshers[what]();
    } finally {
      this.refreshing.delete(what);
      this.render();
    }
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = { enableScripts: true };
    view.webview.onDidReceiveMessage((m) => this.onMessage(m));
    view.onDidChangeVisibility(() => this.render());
    this.render();
  }

  private taskOptions(): { key: string; task: TaskRef }[] {
    const snap = readSnapshot(this.deps.root);
    // Mine first, then every issue of the configured projects: work on others' issues is common (findable by search).
    const issues = [...(snap?.issues ?? []), ...(snap?.fallbacks ?? []), ...(snap?.mrs.flatMap((m) => (m.issue ? [m.issue] : [])) ?? []), ...readProjectIssues(this.deps.root)];
    const seen = new Set<number>();
    const out = [{ key: 'unassigned', task: UNASSIGNED }];
    for (const i of issues) if (!seen.has(i.id)) seen.add(i.id), out.push({ key: String(i.id), task: issueTask(i) });
    return out;
  }

  private async onMessage(m: any) {
    if (m.editing !== undefined) {
      this.editing = Boolean(m.editing);
      if (!this.editing && this.pending) this.render();
      return;
    }
    if (m.cmd && COMMANDS.has(m.cmd))
      return vscode.commands.executeCommand(m.cmd).then(undefined, (e: any) => vscode.window.showErrorMessage(`Just work: ${m.cmd} failed — ${e?.message ?? e}`));
    if (m.refresh === 'meetings') return this.refresh(m.refresh);
    if (m.closeDay) return vscode.commands.executeCommand('worklog.closeDay', String(m.closeDay));
    if (m.skipDay) return vscode.commands.executeCommand('worklog.skipDay', String(m.skipDay));
    if (m.meeting) {
      const mt = (readMeetings(this.deps.root, localDate()) ?? []).find((x) => x.id === m.meeting);
      if (!mt) return;
      const ts = new Date().toISOString();
      const off = notAttendingSet(this.store.dayEvents(localDate())).has(mt.id);
      if (m.act === 'prep') return vscode.commands.executeCommand('worklog.addPrep', mt.id);
      if (m.act === 'toggle') return this.store.log(localDate(), { ts, type: off ? 'attending' : 'not-attending', meetingId: mt.id });
      if (m.act === 'full') {
        const on = !fullMeetingSet(this.store.dayEvents(localDate())).has(mt.id);
        if (on && off) this.store.log(localDate(), { ts, type: 'attending', meetingId: mt.id });
        return this.store.log(localDate(), { ts, type: 'meeting-full', meetingId: mt.id, on });
      }
      if (m.act === 'track') {
        if (off) this.store.log(localDate(), { ts, type: 'attending', meetingId: mt.id });
        const at = meetingTrackStart(mt.end, this.store.dayEvents(localDate()), this.store.get().status === 'running', new Date(ts));
        this.store.dispatch({ type: 'start', at, task: { ref: `meeting:${mt.id}`, title: mt.summary, meetingId: mt.id }, source: 'meeting' });
        if (at !== ts) vscode.window.showInformationMessage(`Just work: "${mt.summary}" continues from ${localHM(new Date(at))}.`);
      }
      return;
    }
    if (m.open) return vscode.env.openExternal(vscode.Uri.parse(m.open));
    const now = new Date().toISOString();
    const log = (e: any) => this.store.log(localDate(), { ts: now, ...e });

    if (m.act === 'note') {
      log({ type: 'adjust', id: m.id, note: String(m.note ?? '').slice(0, 300) });
    } else if (m.act === 'save') {
      const e = todayModel(this.store).entries.find((x) => x.id === m.id);
      if (!e) return;
      const dur = parseDuration(m.duration);
      if (dur === undefined) return void vscode.window.showWarningMessage('Just work: duration as 1:30 or 1.5');
      const task = this.taskOptions().find((o) => o.key === m.task)?.task;
      // Harvest semantics: the duration is what counts. A finished entry keeps its start and moves its end;
      // the running entry moves its start and keeps running.
      const gross = (dur + e.cutSeconds) * 1000;
      const change = dur !== Math.round(e.seconds / 60) * 60;
      if (change && e.running && e.crossing) {
        // Started before the last push: the pushed part stays as it is; cut the open part's start instead.
        if (dur * 1000 > e.seconds * 1000) return void vscode.window.showInformationMessage('Just work: this entry continues pushed time — it can only be shortened. Add the rest with Enter time.');
        log({ type: 'discard', from: e.from, to: new Date(new Date(e.from).getTime() + (e.seconds - dur) * 1000).toISOString() });
      }
      const times = !change || (e.running && e.crossing)
        ? {}
        : e.running
          ? { from: new Date(Date.now() - gross).toISOString() }
          : { to: new Date(Math.min(new Date(e.from).getTime() + gross, Date.now())).toISOString() };
      log({
        type: 'adjust',
        id: e.id,
        ...times,
        note: String(m.note ?? '').slice(0, 300),
        ...(task && task.ref !== e.task.ref ? { task } : {}),
      });
      if (e.running && task && task.ref !== e.task.ref) startTask(this.deps, task, 'manual');
    } else if (m.act === 'delete') {
      const e = todayModel(this.store).entries.find((x) => x.id === m.id);
      if (!e) return; // sealed (pushed) entries are not listed and cannot be deleted
      if (e.running) this.store.dispatch({ type: 'stop', at: now });
      // An entry crossing the seal loses only its open part; the pushed part stays in the record.
      if (e.crossing) log({ type: 'discard', from: e.from, to: e.running ? now : e.to });
      else log({ type: 'adjust', id: e.id, deleted: true });
    } else if (m.act === 'unitSave') {
      const key = String(m.key);
      const wc = vscode.workspace.getConfiguration('worklog');
      const u = todayTotals(this.deps.root, wc.get<string[]>('personalPathPatterns', []), wc.get<number>('idleMinutes', 5), new Date(), wc.get<number>('promptMinutes', 3)).consolidated.units.find((x) => x.key === key);
      if (!u) return;
      const dur = parseDuration(m.duration);
      if (dur === undefined) return void vscode.window.showWarningMessage('Just work: duration as 1:30 or 1.5');
      const minutes = Math.round(dur / 60);
      if (minutes > u.minutes) vscode.window.showInformationMessage('Just work: a session cannot get more time than was recorded — add a manual entry for the rest.');
      const prev = assignments(this.store.dayEvents(localDate()))[key];
      const task = this.taskOptions().find((o) => o.key === m.task)?.task;
      if ((task?.ref ?? '') !== (prev?.ref ?? '')) log({ type: 'assign', key, ...(task && task.ref !== UNASSIGNED.ref ? { task } : {}) });
      log({ type: 'unitEdit', key, ...(minutes < u.minutes ? { minutes } : {}), note: String(m.note ?? '').slice(0, 300) });
    } else if (m.act === 'assign') {
      const task = this.taskOptions().find((o) => o.key === m.task)?.task;
      log({ type: 'assign', key: String(m.key), ...(task && task.ref !== UNASSIGNED.ref ? { task } : {}) });
    } else if ((m.act === 'manualDelete' || m.act === 'manualSave') && !todayModel(this.store).manual.some((x) => x.id === m.id)) {
      return; // pushed entered time is sealed
    } else if (m.act === 'manualDelete') {
      log({ type: 'adjust', id: m.id, deleted: true });
    } else if (m.act === 'manualSave') {
      const dur = parseDuration(m.duration);
      if (dur === undefined) return void vscode.window.showWarningMessage('Just work: duration as 1:30 or 1.5');
      const task = this.taskOptions().find((o) => o.key === m.task)?.task;
      log({ type: 'adjust', id: m.id, minutes: Math.max(1, Math.round(dur / 60)), note: String(m.note ?? '').slice(0, 300), ...(task?.issue ? { task } : {}) });
    }
  }

  private busy?: { title: string; step: string; since: number };

  /** While Close day calculates, the view shows only its progress; undefined returns to the normal view. */
  setBusy(title: string | undefined, step = '') {
    this.busy = title ? { title, step, since: this.busy?.since ?? Date.now() } : undefined;
    this.editing = false;
    this.render();
  }

  private renderBusy() {
    const b = this.busy!;
    const nonce = cspNonce();
    this.view!.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:24px 12px;text-align:center}
.sp{width:28px;height:28px;margin:8px auto 16px;border:3px solid var(--vscode-panel-border);border-top-color:var(--vscode-progressBar-background);border-radius:50%;animation:r 0.9s linear infinite}
@keyframes r{to{transform:rotate(360deg)}}
.bar{height:3px;background:var(--vscode-panel-border);border-radius:2px;overflow:hidden;margin:16px 0 8px}
.bar i{display:block;height:100%;width:35%;background:var(--vscode-progressBar-background);animation:m 1.4s ease-in-out infinite}
@keyframes m{0%{margin-left:-35%}100%{margin-left:100%}}
h3{margin:0 0 6px}.st{opacity:.85}.el{opacity:.6;font-size:12px;font-variant-numeric:tabular-nums}
</style></head><body>
<div class="sp" role="img" aria-label="Working"></div>
<h3>${esc(b.title)}</h3>
<div class="st">${esc(b.step)}</div>
<div class="bar"><i></i></div>
<div class="el" id="el">0 s</div>
<script nonce="${nonce}">
const since = ${b.since};
const el = document.getElementById('el');
setInterval(() => { el.textContent = Math.round((Date.now() - since) / 1000) + ' s'; }, 500);
</script></body></html>`;
  }

  async render() {
    syncColors(this.deps.root); // epic colours another window learned
    await this.updateNeeds();
    if (!this.view?.visible) return;
    if (this.busy) return this.renderBusy();
    if (this.editing) {
      this.pending = true;
      return;
    }
    this.pending = false;
    const s = this.store.get();
    const day = todayModel(this.store);
    const wc = vscode.workspace.getConfiguration('worklog');
    const tt = todayTotals(this.deps.root, wc.get<string[]>('personalPathPatterns', []), wc.get<number>('idleMinutes', 5), new Date(), wc.get<number>('promptMinutes', 3));
    const current = s.status !== 'idle' ? s.task?.ref : undefined;
    /** "#541 ↗": opens the issue in GitLab without starting the timer. */
    const link = (i: Issue & { webUrl?: string }) => `<a class="lnk" data-open="${esc(issueUrl(i))}" title="Open in GitLab">${taskNumber(i)}&#8202;↗</a>`;
    const noTask = s.status === 'idle' || !s.task || s.task.ref === UNASSIGNED.ref;

    const sm = (cmd: string, label: string, primary = false) => `<button class="sm ${primary ? 'primary' : ''}" data-cmd="${cmd}">${label}</button>`;
    const entryControls =
      s.status === 'running'
        ? sm('worklog.pause', '⏸ Pause') + sm('worklog.stop', '⏹ Stop') + sm('worklog.start', noTask ? 'Pick task' : '⇄ Switch task')
        : s.status === 'paused'
          ? sm('worklog.resume', '▶ Resume') + sm('worklog.stop', '⏹ Stop') + sm('worklog.start', '⇄ Switch task')
          : sm('worklog.startNow', '▶ Start timer');
    // Timer, Enter time and Close the day are equal actions: one row, same size, none highlighted.
    const entryActions = entryControls + sm('worklog.addManual', '+ Enter time') + sm('worklog.closeDay', 'Close the day');
    const run = day.running;
    // What is counting now, in the header: the timer's task with its own time, else the focused session.
    const nowLine =
      s.status === 'running'
        ? `<span class="dot run"></span> ${esc(s.task?.title ?? '')}${s.source === 'auto' ? ' (auto)' : s.source === 'meeting' ? ' (meeting)' : ''}${run ? ` · <span id="liveEntry3">${hms(run.seconds).slice(0, -3)}</span>` : ''}`
        : s.status === 'paused'
          ? `<span class="dot pause"></span> paused · ${esc(s.task?.title ?? '')}`
          : tt.now
            ? `<span class="dot run"></span> ${esc(tt.now.label)}${tt.now.task ? ` → ${esc(tt.now.task)}` : ''}`
            : '<span class="dot"></span> not counting';
    const expectedMin = Math.max(0, Math.round(wc.get<number>('expectedHours', 8) * 60));
    const doneMin = tt.totalMinutes + tt.pushedMinutes;

    const calProblem = readCalendarProblem(this.deps.root, localDate());
    const off = notAttendingSet(this.store.dayEvents(localDate()));
    const full = fullMeetingSet(this.store.dayEvents(localDate()));
    const nowMs = Date.now();
    const dayEvents = this.store.dayEvents(localDate());
    // Today list rows: newest first by when they ended (a running one ends now), then by start.
    type Item = { start: number; end: number; html: string };
    const rb = (what: string) =>
      `<button class="icon rf" data-refresh="${what}" title="Refresh now">${this.refreshing.has(what) ? '…' : '↻'}</button>`;

    const every = Math.max(1, vscode.workspace.getConfiguration('worklog').get<number>('refreshMinutes', 10));
    /** "updated 3 min ago · next in 7 min" — each section on its own 10-minute clock. */
    const clock = (iso?: string) => {
      if (!iso) return 'not loaded yet';
      const mins = (Date.now() - new Date(iso).getTime()) / 60_000;
      const next = Math.ceil(every - mins);
      return `updated ${esc(ago(iso))} · ${next > 0 ? `next in ${next} min` : 'refreshing soon'}`;
    };
    const options = this.taskOptions();
    const select = (cur: TaskRef) =>
      `<select name="task" data-search>${options
        .map((o) => `<option value="${esc(o.key)}" data-q="${esc(searchKey(o.task.issue))}" ${o.task.ref === cur.ref ? 'selected' : ''}>${esc(o.task.title.slice(0, 70))}</option>`)
        .join('')}${options.some((o) => o.task.ref === cur.ref) ? '' : `<option value="" selected>${esc(cur.title.slice(0, 70))}</option>`}</select>`;
    type RowData = { id: string; act: string; when: string; seconds: number; live: boolean; task: TaskRef; note?: string };
    // The edit form of a timer entry or entered time: task, notes and a single duration (Harvest-style).
    const entryForm = (r: RowData, cls = 'ef', hidden = true) => `<form class="${cls}" data-id="${esc(r.id)}" data-act="${r.act}"${hidden ? ' hidden' : ''}>
    ${select(r.task)}
    <input name="note" type="text" maxlength="300" value="${esc(r.note ?? '')}" placeholder="Notes (optional)">
    <div class="fr">
      ${durationField('name="duration"', Math.round(r.seconds / 60), { title: 'Duration: − / + or ↑ ↓ (Shift = 1 h); less cuts time off' })}
      <button type="submit" class="primary">Save</button><button type="button" data-cancel>Cancel</button>
      <button type="button" class="del" data-del="${esc(r.id)}" data-delact="${r.act === 'save' ? 'delete' : 'manualDelete'}">Delete</button>
    </div>
  </form>`;
    // Harvest-style entry: one line; ✎ opens the form.
    const row = (r: RowData) => `<div class="entry ${r.live ? 'live' : ''}">${stripe(r.task.issue, esc)}
  <div class="eh">
    <span class="src" title="${r.act === 'save' ? 'Timer' : 'Entered time'}">${r.act === 'save' ? (r.task.ref.startsWith('meeting:') ? EVENT_ICON : '⏱') : '✎'}</span>
    <span class="nm">${esc(r.task.title)}${r.task.issue ? ` ${link(r.task.issue)}` : ''}${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</span>
    <span class="t">${esc(r.when)}</span>
    <span class="d" ${r.live ? 'id="liveEntry2"' : ''}>${hms(r.seconds).slice(0, -3)}</span>
    <button class="icon" data-toggle title="Edit">✎</button>
  </div>
  ${entryForm(r)}
</div>`;
    // Meetings in the Today list: one row per meeting. A tracked meeting folds its timer entries in (it
    // was listed twice): the row shows the tracked time, ✎ holds the meeting actions and each entry's edit form.
    const meetings = (readMeetings(this.deps.root, localDate()) ?? []).filter((mt) => !mt.personal);
    const meetingIds = new Set(meetings.map((mt) => mt.id));
    const meetingItems: Item[] = meetings.map((mt) => {
      const a = new Date(mt.start).getTime();
      const b = new Date(mt.end).getTime();
      const when = nowMs >= b ? 'past' : nowMs >= a ? 'now' : 'next';
      const skipped = off.has(mt.id);
      const on = current === `meeting:${mt.id}`;
      const tracked = day.entries.filter((e) => e.task.meetingId === mt.id);
      const live = tracked.find((e) => e.running);
      const closedSecs = tracked.filter((e) => !e.running).reduce((x, e) => x + e.seconds, 0);
      const span = tracked.length
        ? `${localHM(new Date(tracked[0].from))}–${live ? 'now' : localHM(new Date(tracked.at(-1)!.to))}`
        : '';
      const state = [mt.attendees.length ? `${mt.attendees.length} ppl` : '', on ? '● tracking' : '', span && !on ? `tracked ${span}` : '', skipped ? 'not attending' : '', full.has(mt.id) ? 'logged full' : '']
        .filter(Boolean)
        .join(' · ');
      const ends = tracked.map((e) => (e.running ? nowMs : new Date(e.to).getTime()));
      const starts = tracked.map((e) => new Date(e.from).getTime());
      return {
        start: Math.min(a, ...starts),
        end: Math.max(b, ...ends),
        html: `<div class="entry mt ${when} ${skipped ? 'skip' : ''} ${on ? 'on' : ''} ${live ? 'live' : ''}">${stripe(tracked[0]?.task.issue, esc)}
  <div class="eh">
    <span class="src" title="Calendar meeting">${EVENT_ICON}</span>
    <span class="nm">${esc(mt.summary)}${state ? `<br><small>${state}</small>` : ''}</span>
    <span class="t">${localHM(new Date(mt.start))}–${localHM(new Date(mt.end))}</span>
    ${tracked.length ? `<span class="d" ${live ? `id="liveEntry2" data-base="${closedSecs}"` : ''} title="Tracked">${hms(tracked.reduce((x, e) => x + e.seconds, 0)).slice(0, -3)}</span>` : ''}
    ${when !== 'past' && !on && !skipped ? `<button class="sm" data-meeting="${esc(mt.id)}" data-mact="track" title="Track the meeting live (counts an overrun too)">▶ Start</button>` : ''}
    <button class="icon" data-toggle title="Meeting actions and tracked time">✎</button>
  </div>
  <div class="ef mf" hidden>
    <div class="ma">
      <button data-meeting="${esc(mt.id)}" data-mact="track" title="Track the meeting live (counts an overrun too)">${on ? '● Tracking' : '▶ Start'}</button>
      <button data-meeting="${esc(mt.id)}" data-mact="full" title="Book the whole calendar time to this meeting — for when you forgot to start">${full.has(mt.id) ? '✓ Full' : `Log full · ${hm(Math.round((b - a) / 60_000))}`}</button>
      <button data-meeting="${esc(mt.id)}" data-mact="toggle">${skipped ? 'Attending' : 'Not attending'}</button>
      <button data-meeting="${esc(mt.id)}" data-mact="prep" title="Preparation done away from VS Code">+ Prep</button>
    </div>
    ${tracked
      .map(
        (e) => `<div class="sub"><small>Tracked ${localHM(new Date(e.from))}–${e.running ? 'now' : localHM(new Date(e.to))}</small>${entryForm(
          { id: e.id, act: 'save', when: '', seconds: e.seconds, live: e.running, task: e.task, note: e.note },
          'subf',
          false,
        )}</div>`,
      )
      .join('')}
  </div>
</div>`,
      };
    });
    const sealedRow = day.sealed
      ? `<div class="entry sealed"><div class="eh"><span class="nm">${day.sealed.kind === 'local' ? '✓ Closed (not pushed)' : day.sealed.kind === 'mixed' ? '✓ Closed · partly pushed' : '✓ Pushed to Everhour'}</span><span class="t">${localHM(new Date(day.sealed.at))}</span><span class="d">${hm(day.sealed.minutes)}</span></div></div>`
      : '';
    const entryItems: Item[] = [
      ...day.entries.filter((e) => !(e.task.meetingId && meetingIds.has(e.task.meetingId))).map((e) => ({
        start: new Date(e.from).getTime(),
        end: e.running ? nowMs : new Date(e.to).getTime(),
        html: row({ id: e.id, act: 'save', when: `${localHM(new Date(e.from))}–${e.running ? 'now' : localHM(new Date(e.to))}`, seconds: e.seconds, live: e.running, task: e.task, note: e.note }),
      })),
      ...day.manual.map((m) => ({
        start: new Date(m.ts).getTime(),
        end: new Date(m.ts).getTime(),
        html: row({ id: m.id, act: 'manualSave', when: `entered ${localHM(new Date(m.ts))}`, seconds: m.minutes * 60, live: false, task: { ref: '', title: m.title, issue: m.issue }, note: m.note }),
      })),
      ...day.preps.map((p) => ({
        start: new Date(p.ts).getTime(),
        end: new Date(p.ts).getTime(),
        html: `<div class="entry"><div class="eh"><span class="src" title="Preparation outside VS Code">${EVENT_ICON}</span><span class="nm">${esc(p.title)}</span><span class="t">prep · entered ${localHM(new Date(p.ts))}</span><span class="d">${hms(p.minutes * 60).slice(0, -3)}</span></div></div>`,
      })),
    ];

    // Sessions today: the consolidated focus units (what Close day will count), personal folders excluded.
    const focusEvents = readJsonl<FocusEvent>(dayDir(this.deps.root, localDate()), 'focus');
    const lastPrompt = new Map<string, string>();
    for (const e of focusEvents) if (e.type === 'prompt') lastPrompt.set(e.key, e.text);
    const assigned = assignments(this.store.dayEvents(localDate()));
    const edits = unitEdits(this.store.dayEvents(localDate()));
    // The session just opened has no whole minute yet, so the day count has no unit for it: show it at 0:00 anyway.
    const opened = tt.runningUnit && !tt.consolidated.units.some((u) => u.key === tt.runningUnit) ? runningPlaceholder(tt.runningUnit, focusEvents, vscode.workspace.getConfiguration('worklog').get<string[]>('personalPathPatterns', [])) : [];
    const focusUnits = [...tt.consolidated.units, ...opened]
      .filter((u) => (u.kind === 'session' || u.kind === 'editor') && (u.minutes >= 1 || u.key === tt.runningUnit)) // under a minute is noise
      .sort(bySessionStart(focusEvents));
    // A session's or editor's span: first focus to last focus today (a running one: to now); the duration is what counts.
    const spans = new Map<string, { from: number; to: number; running: boolean }>();
    for (const iv of focusIntervals(focusEvents, new Date(nowMs).toISOString())) {
      const sp = spans.get(iv.key);
      const a = new Date(iv.from).getTime();
      const b = iv.running ? nowMs : new Date(iv.to).getTime();
      if (!sp) spans.set(iv.key, { from: a, to: b, running: iv.running });
      else Object.assign(sp, { from: Math.min(sp.from, a), to: Math.max(sp.to, b), running: sp.running || iv.running });
    }
    const spanOf = (key: string) => spans.get(key) ?? { from: nowMs, to: nowMs, running: key === tt.runningUnit };
    const sessionItems: Item[] = focusUnits.map((u) => ({ start: spanOf(u.key).from, end: spanOf(u.key).to, html: sessionRow(u) }));
    function sessionRow(u: (typeof focusUnits)[number]) {
      {
          const a = assigned[u.key];
          const live = u.key === tt.runningUnit;
          const note = edits[u.key]?.note;
          const prompt = lastPrompt.get(u.key);
          return `<div class="entry ${live ? 'live' : ''}">${stripe(a?.issue, esc)}
  <div class="eh">
    <span class="src" title="Claude session or editor in focus">▣</span>
    <span class="nm"><b>${esc(u.title)}</b>${a ? `<br><small>→ ${esc(a.title)}</small>` : '<br><small>task at Close the day</small>'}${note ? `<br><small>${esc(note)}</small>` : prompt ? `<br><small>› ${esc(prompt)}</small>` : ''}</span>
    <span class="t">${localHM(new Date(spanOf(u.key).from))}–${live ? 'now' : localHM(new Date(spanOf(u.key).to))}</span>
    <span class="d" ${live ? 'id="liveUnit" title="Counting now"' : ''}>${live ? '● ' : ''}${hms(u.minutes * 60).slice(0, -3)}</span>
    <button class="icon" data-toggle title="Edit">✎</button>
  </div>
  <form class="ef" data-key="${esc(u.key)}" data-act="unitSave" hidden>
    <select name="task" data-search><option value="">Task: decided at day close</option>${options
      .filter((o) => o.key !== 'unassigned')
      .map((o) => `<option value="${esc(o.key)}" data-q="${esc(searchKey(o.task.issue))}" ${a && o.task.ref === a.ref ? 'selected' : ''}>${esc(o.task.title.slice(0, 70))}</option>`)
      .join('')}</select>
    <input name="note" type="text" maxlength="300" value="${esc(note ?? '')}" placeholder="Notes (optional)">
    <div class="fr">
      ${durationField('name="duration"', u.minutes, { title: 'Duration: − / + or ↑ ↓ (Shift = 1 h); less cuts time off' })}
      <button type="submit" class="primary">Save</button><button type="button" data-cancel>Cancel</button>
    </div>
  </form>
</div>`;
      }
    }

    const todayList =
      ([...meetingItems, ...entryItems, ...sessionItems]
        .sort((x, y) => y.end - x.end || y.start - x.start)
        .map((x) => x.html)
        .join('') || '<div class="muted">Nothing tracked yet today.</div>') + sealedRow; // the pushed part is the oldest

    // When the working day started: the first timer start, focused session or editor, or attended meeting that began.
    const firstStart = Math.min(
      ...dayEvents.flatMap((e) => (e.type === 'start' ? [new Date(e.ts).getTime()] : [])),
      ...[...spans.values()].map((sp) => sp.from),
      ...(readMeetings(this.deps.root, localDate()) ?? []).filter((mt) => !mt.personal && !off.has(mt.id) && new Date(mt.start).getTime() <= nowMs).map((mt) => new Date(mt.start).getTime()),
    );
    const started = Number.isFinite(firstStart) ? localHM(new Date(firstStart)) : undefined;

    const pend = this.openDays();
    // One row per unclosed day, oldest first, each closable on its own; past 3 days the rest fold away under a count.
    const dayRow = (d: PendingDay) =>
      `<div class="pr1"><span>${esc(dayName(d.date))} not closed${d.since ? ` · rest since ${localHM(new Date(d.since))}` : ''} · ${hm(d.minutes)}</span><span><button class="primary" data-closeday="${d.date}">Close</button><button data-skipday="${d.date}">Not a work day</button></span></div>`;
    const otherNeeds = this.needs.reasons.filter((r) => !r.endsWith(' not closed'));
    const needs = pend.length || otherNeeds.length
      ? `<div class="needs"><b>Needs you${pend.length > 1 ? ` · ${pend.length} days not closed · ${hm(pend.reduce((a, d) => a + d.minutes, 0))}` : ''}</b>${otherNeeds.map((r) => `<div class="pr1"><span>${esc(r[0].toUpperCase() + r.slice(1))}</span></div>`).join('')}${pend.slice(0, 3).map(dayRow).join('')}${
          pend.length > 3 ? `<details class="more"><summary>+${pend.length - 3} more day${pend.length - 3 === 1 ? '' : 's'}</summary>${pend.slice(3).map(dayRow).join('')}</details>` : ''
        }</div>`
      : '';
    const nonce = cspNonce();
    this.view.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body{font-family:var(--vscode-font-family);font-size:var(--vscode-font-size);color:var(--vscode-foreground);padding:8px}
.needs{border-left:3px solid var(--vscode-editorWarning-foreground);background:color-mix(in srgb,var(--vscode-editorWarning-foreground) 10%,transparent);border-radius:3px;padding:6px 8px;margin:8px 0 14px;font-size:12px}
.needs .more{margin:4px 0 0}.needs .more summary{font-size:12px;letter-spacing:0;padding:2px 0;opacity:.85}
.needs .pr1{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;flex-wrap:wrap}.needs button{font-size:11px;padding:2px 8px;margin-left:4px}
.hd{display:flex;align-items:baseline;gap:8px}.of{opacity:.7;font-variant-numeric:tabular-nums}
.prog{height:4px;border-radius:2px;background:var(--vscode-panel-border);overflow:hidden;margin:4px 0 6px}.prog i{display:block;height:100%;background:var(--vscode-progressBar-background)}
.now{margin:2px 0;line-height:1.35;font-variant-numeric:tabular-nums}
.card{position:relative;border:1px solid var(--vscode-panel-border);border-radius:6px;padding:10px;margin-bottom:10px}
.tr{position:absolute;top:6px;right:6px;display:flex;gap:4px;z-index:2} /* above the caption, which spans the card */
.qm{width:20px;height:20px;padding:0;border-radius:10px;font-weight:600;line-height:18px;text-align:center;display:flex;align-items:center;justify-content:center}
.cap{font-size:11px;letter-spacing:1px;opacity:.7;padding-right:56px}.big{font-size:24px;font-weight:600;font-variant-numeric:tabular-nums}.task{margin:6px 0 2px;font-weight:600}.cur{opacity:.8;font-variant-numeric:tabular-nums;margin-bottom:6px}
.dot{display:inline-block;width:8px;height:8px;border-radius:4px;background:var(--vscode-panel-border)}.run{background:#89d185}.pause{background:#cca700}
.btns{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}.acts>button{flex:1 1 0;white-space:nowrap}
button{font:inherit;padding:4px 10px;border-radius:3px;border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);cursor:pointer}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
input,select{font:inherit;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,transparent);border-radius:2px;padding:2px 4px;box-sizing:border-box}
.note{width:100%;margin-top:6px}
details{margin:16px 0}summary{cursor:pointer;opacity:.85;font-size:11px;letter-spacing:1px;padding:4px 0 8px}
.actions{margin:0 0 6px}.actions button{font-size:12px;padding:3px 8px}.assign{width:100%;margin-top:4px;font-size:12px}
.other{margin-top:10px}.other summary{font-size:11px}
.sec{font-weight:600;margin:10px 0 4px;opacity:.9}
.prj{opacity:.7;font-weight:400}
${DURATION_CSS}
.stp{position:absolute;left:0;top:0;bottom:0;width:8px;z-index:3;cursor:default}.stp::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;border-radius:2px;background:var(--c)}
.stp>span{display:none;position:absolute;left:0;top:0;white-space:nowrap;max-width:240px;overflow:hidden;text-overflow:ellipsis;background:var(--c);color:var(--vscode-editor-background);font-size:11px;line-height:18px;padding:0 8px;border-radius:2px;box-shadow:0 1px 4px rgba(0,0,0,.3)}
.stp.ne>span{color:var(--vscode-foreground)}.stp:hover>span{display:block}
.item{position:relative;padding:5px 6px 5px 10px;border-radius:4px;cursor:pointer;margin:2px 0}.item:hover{background:var(--vscode-list-hoverBackground)}
.item.on{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
.ttl{line-height:1.35}.sum{opacity:.7;font-size:12px;margin-top:2px;line-height:1.3}
.pr{font-size:10px;padding:0 5px;border-radius:7px;margin-right:5px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}
.pr.critical,.pr.high{background:#c0392b;color:#fff}.pr.medium{background:#b9770e;color:#fff}
.lnk{font-size:11px;color:var(--vscode-textLink-foreground);text-decoration:none;white-space:nowrap;cursor:pointer}.lnk:hover{text-decoration:underline;color:var(--vscode-textLink-activeForeground)}
.entry{position:relative;border-bottom:1px solid var(--vscode-panel-border);padding:4px 0 4px 10px}.entry.live .t,.entry.live .d{color:#89d185}
.eh{display:flex;gap:8px;align-items:center}.eh .nm{flex-grow:1;min-width:0;line-height:1.3}.eh .nm small{opacity:.7}
.eh .t{flex-shrink:0;opacity:.6;font-size:11px;font-variant-numeric:tabular-nums}.eh .d{flex-shrink:0;font-variant-numeric:tabular-nums;font-weight:600;min-width:38px;text-align:right}
.rf{font-size:12px;vertical-align:middle}
.mt{padding:4px 6px;border-radius:4px;margin:2px 0}.mt.past{opacity:.55}.mt.now{border-left:3px solid #89d185}.mt.on{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
.mt.skip .nm{text-decoration:line-through;opacity:.6}.mh{display:flex;gap:8px;align-items:baseline}.mh .nm{flex-grow:1;min-width:0}.mh .t{opacity:.7;font-size:11px;flex-shrink:0;font-variant-numeric:tabular-nums}
.ma{display:flex;gap:4px;margin-top:3px}.ma button{font-size:11px;padding:2px 8px}
.hc{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 2px;letter-spacing:0}.sm{font-size:11px;padding:2px 8px}
.warn{color:var(--vscode-editorWarning-foreground)}
.pushed{opacity:.7;font-size:12px;margin-top:-2px}.entry.sealed{opacity:.75}.entry.sealed .nm{color:var(--vscode-testing-iconPassed,#89d185)}
.ev{vertical-align:-1px;margin-right:5px;opacity:.85}
.icon{padding:0 6px;background:transparent;border:none;opacity:.6;color:inherit}.icon:hover{opacity:1}
.ef{display:flex;flex-direction:column;gap:6px;padding:6px 0 4px}.ef[hidden]{display:none}.ef select,.ef input{width:100%}.tsearch{box-sizing:border-box}
.ef .fr{display:flex;gap:4px;align-items:center}.ef .dur{width:64px;flex-shrink:0;text-align:right;font-variant-numeric:tabular-nums}.ef .del{margin-left:auto}
.src{flex-shrink:0;width:14px;text-align:center;opacity:.7;font-size:11px}.src .ev{margin:0}
.entry.mt.past{opacity:.6}.entry.mt.next .nm{opacity:.85}.entry.mt.skip .nm{text-decoration:line-through;opacity:.6}.entry.mt.on{background:var(--vscode-list-inactiveSelectionBackground)}
.ef.mf .ma{display:flex;flex-wrap:wrap;gap:4px}.ef .sub{display:flex;flex-direction:column;gap:4px;border-top:1px solid var(--vscode-panel-border);padding-top:6px}.subf{display:flex;flex-direction:column;gap:6px}.subf select,.subf input{width:100%}.subf .fr{display:flex;gap:4px;align-items:center}.subf .dur{width:64px;flex-shrink:0;text-align:right}.subf .del{margin-left:auto}
.muted{opacity:.6;font-size:12px}.block{display:block;width:100%;text-align:left;margin:4px 0}
</style></head><body>
<div class="card">
  <div class="tr"><button class="qm" data-cmd="worklog.showTimeline" title="Today's timeline" aria-label="Timeline"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="M3 20h18M6 16v-5M11 16V6M16 16v-8M21 16v-3"/></svg></button><button class="qm" data-cmd="worklog.help" title="How to use the worklog" aria-label="Help">?</button></div>
  <div class="cap">TODAY${started ? ` · started ${started}` : ''} · total work time</div>
  <div class="hd"><span class="big" id="total" title="Today: sessions, editor, timer and meetings — what Close the day will count">${hms(tt.totalMinutes * 60)}</span>${expectedMin ? `<span class="of">of ${hm(expectedMin)}</span>` : ''}</div>
  ${expectedMin ? `<div class="prog" title="Today including pushed time, of ${hm(expectedMin)} (setting worklog.expectedHours)"><i id="prog" style="width:${Math.min(100, (doneMin / expectedMin) * 100).toFixed(1)}%"></i></div>` : ''}
  ${tt.pushedMinutes || tt.sealedAt ? `<div class="pushed">+${hm(tt.pushedMinutes)} already ${day.sealed && day.sealed.kind !== 'pushed' ? 'closed' : 'pushed'} (${localHM(new Date(tt.sealedAt!))})</div>` : ''}
  <div class="now">${nowLine}</div>
  ${needs}
  <div class="btns acts">${entryActions}</div>
</div>
<details data-sec="today" data-default-open><summary>TODAY · calendar ${calProblem ? `<span class="warn" title="${esc(calProblem.error)}">unavailable</span>` : clock(meetingsLoadedAt(this.deps.root, localDate()))} ${rb('meetings')}</summary>${todayList}</details>
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
const run = ${run ? JSON.stringify({ from: new Date(run.from).getTime(), cut: run.cutSeconds, closed: day.closedSeconds }) : 'null'};
const totalNow = ${JSON.stringify({ day: localDate(), base: tt.totalMinutes * 60, counting: tt.counting, at: Date.now() })};
const unitTick = ${tt.runningUnit ? JSON.stringify({ base: (focusUnits.find((u) => u.key === tt.runningUnit)?.minutes ?? 0) * 60, at: Date.now() }) : 'null'};
const fmt = (s) => { s = Math.max(0, Math.floor(s)); return Math.floor(s/3600) + ':' + String(Math.floor(s%3600/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0'); };
// The day total is counted in whole minutes; the seconds are the view's own. A redraw (focus change, refresh) must not
// restart them from :00: carry on from the last shown value while the newly counted total is still in that minute.
const lastShown = (vs.getState() || {}).total;
let totalBase = totalNow.base;
if (lastShown && lastShown.day === totalNow.day) {
  const shownThen = lastShown.secs + (lastShown.counting ? (totalNow.at - lastShown.at) / 1000 : 0);
  if (shownThen > totalBase && shownThen - totalBase < 60) totalBase = shownThen;
}
const totalAt = totalNow.at;
const goal = ${JSON.stringify({ expected: expectedMin * 60, pushed: tt.pushedMinutes * 60 })};
const showTotal = () => {
  const secs = totalBase + (totalNow.counting ? (Date.now() - totalAt) / 1000 : 0);
  const el = document.getElementById('total');
  if (el) el.textContent = fmt(secs);
  const pg = document.getElementById('prog');
  if (pg && goal.expected) pg.style.width = Math.min(100, ((secs + goal.pushed) / goal.expected) * 100).toFixed(1) + '%';
  vs.setState({ ...(vs.getState() || {}), total: { day: totalNow.day, secs, counting: totalNow.counting, at: Date.now() } });
};
showTotal();
setInterval(() => {
  // The day total is measured in whole minutes: h:mm, moving on with each minute while something counts.
  showTotal();
  const lu = document.getElementById('liveUnit');
  if (unitTick && lu) lu.textContent = '● ' + fmt(unitTick.base + (Date.now() - unitTick.at) / 1000).slice(0, -3);
}, 1000);
if (run) setInterval(() => {
  const e = (Date.now() - run.from) / 1000 - run.cut;
  // Hours and minutes, like the sessions.
  for (const id of ['liveEntry', 'liveEntry2', 'liveEntry3']) { const el = document.getElementById(id); if (el) el.textContent = fmt(e + Number(el.dataset.base || 0)).slice(0, -3); }
}, 1000);
const editing = () => vs.postMessage({ editing: !!document.querySelector('.ef:not([hidden])') || document.activeElement?.id === 'runNote' });
// The view is rebuilt on every timer/focus change; keep what the person opened and where they scrolled.
const st = () => vs.getState() || {};
const opened = st().opened || {};
document.querySelectorAll('details[data-sec]').forEach(d => {
  // Today is open by default, the rest collapsed; what the person opened or closed stays so.
  d.open = d.dataset.sec in opened ? !!opened[d.dataset.sec] : d.hasAttribute('data-default-open');
  d.addEventListener('toggle', () => { const o = { ...(st().opened || {}) }; o[d.dataset.sec] = d.open; vs.setState({ ...st(), opened: o }); });
});
if (st().scroll) window.scrollTo(0, st().scroll);
let scrollTimer;
window.addEventListener('scroll', () => { clearTimeout(scrollTimer); scrollTimer = setTimeout(() => vs.setState({ ...st(), scroll: window.scrollY }), 150); });
document.querySelectorAll('[data-closeday]').forEach(b => b.onclick = () => vs.postMessage({closeDay: b.dataset.closeday}));
document.querySelectorAll('[data-skipday]').forEach(b => b.onclick = () => vs.postMessage({skipDay: b.dataset.skipday}));
document.querySelectorAll('[data-refresh]').forEach(b => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); vs.postMessage({refresh: b.dataset.refresh}); });
document.querySelectorAll('[data-meeting]').forEach(b => b.onclick = () => { const f = b.closest('.ef'); if (f) { f.hidden = true; editing(); } vs.postMessage({meeting: b.dataset.meeting, act: b.dataset.mact}); });
document.querySelectorAll('[data-cmd]').forEach(b => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); vs.postMessage({cmd: b.dataset.cmd}); });
document.querySelectorAll('[data-open]').forEach(a => a.onclick = (e) => { e.stopPropagation(); vs.postMessage({open: a.dataset.open}); });
${DURATION_JS}
// The colour strip never starts anything.
document.querySelectorAll('.stp').forEach(x => x.addEventListener('click', (e) => e.stopPropagation()));
document.querySelectorAll('[data-toggle]').forEach(b => b.onclick = () => { const f = b.closest('.entry').querySelector('.ef'); f.hidden = !f.hidden; if (!f.hidden && f.duration) f.duration.select(); editing(); });
document.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => { b.closest('.ef').hidden = true; editing(); });
document.querySelectorAll('form[data-act]').forEach(f => f.onsubmit = (ev) => {
  ev.preventDefault(); f.closest('.ef').hidden = true; editing();
  vs.postMessage({act: f.dataset.act, id: f.dataset.id, key: f.dataset.key, duration: f.duration.value, note: f.note.value, task: f.task.value});
});
${TASK_SEARCH_JS}
document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { b.closest('.ef').hidden = true; editing(); vs.postMessage({act: b.dataset.delact, id: b.dataset.del}); });
const rn = document.getElementById('runNote');
if (rn) {
  rn.onfocus = editing;
  const save = () => vs.postMessage({act: 'note', id: rn.dataset.id, note: rn.value});
  rn.onkeydown = (e) => { if (e.key === 'Enter') { save(); rn.blur(); } };
  rn.onblur = () => { save(); setTimeout(editing, 0); };
}
</script></body></html>`;
  }
}

/** The running focus unit before its first whole minute (an opened session was missing until a prompt). */
export function runningPlaceholder(key: string, events: FocusEvent[], personalPathPatterns: string[] = []): Unit[] {
  const last = [...events].reverse().find((e) => e.type === 'focus' && e.key === key) as Extract<FocusEvent, { type: 'focus' }> | undefined;
  if (!last || (!key.startsWith('session:') && !key.startsWith('editor:'))) return [];
  if (personalPathPatterns.some((p) => new RegExp(p).test(last.cwd ?? ''))) return []; // personal folders own nothing
  const kind = key.startsWith('session:') ? 'session' : 'editor';
  return [{ key, kind, title: last.title ?? key, minutes: 0, notes: [], prompts: [], files: [], hints: [], cwd: last.cwd }];
}

/** Sessions keep their place when one becomes active: in the order they first got focus today. */
export const bySessionStart = (events: FocusEvent[]) => {
  const first = new Map<string, string>();
  for (const e of events) if (e.key && !first.has(e.key)) first.set(e.key, e.ts);
  const at = (k: string) => first.get(k) ?? '9';
  return (x: { key: string }, y: { key: string }) => at(x.key).localeCompare(at(y.key)) || x.key.localeCompare(y.key);
};

/** Day total and what is counting it: any counter (task, meeting, focused session) keeps it running. */
export function statusText(s: TimerState, tt: TodayTotals, needs: NeedsYou = NO_NEEDS): string {
  const total = hms(tt.totalMinutes * 60).slice(0, -3);
  const flag = needs.count ? ` · $(warning) ${needs.count}` : '';
  if (tt.now) return `$(watch) ${total} · ${(tt.now.label + (tt.now.task ? ` → ${tt.now.task}` : '')).slice(0, 60)}${flag}`;
  return (s.status === 'paused' ? `$(debug-pause) ${total} · paused` : `$(watch) ${total} · not counting`) + flag;
}

/** Compact day total in the status bar, for people who keep the status bar on. */
export function createStatusBar(store: TimerStore, root: string, needs: () => NeedsYou = () => NO_NEEDS): vscode.StatusBarItem & { refresh: () => void } {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  item.command = 'worklog.menu';
  const update = () => {
    const s = store.get();
    const wc = vscode.workspace.getConfiguration('worklog');
    const tt = todayTotals(root, wc.get<string[]>('personalPathPatterns', []), wc.get<number>('idleMinutes', 5), new Date(), wc.get<number>('promptMinutes', 3));
    const n = needs();
    item.text = statusText(s, tt, n);
    item.backgroundColor = n.count || (!tt.counting && s.status === 'paused') ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    item.tooltip = n.count ? `Just work needs you: ${n.reasons.join(' · ')} — click for the menu` : 'Just work — click for the menu';
  };
  update();
  store.on('change', update);
  const t = setInterval(update, 30_000);
  item.show();
  return Object.assign(item, { refresh: update, dispose: ((orig) => () => (clearInterval(t), orig()))(item.dispose.bind(item)) });
}
