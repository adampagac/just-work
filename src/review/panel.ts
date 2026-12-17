/**
 * The day review. Core, but its user-facing texts name the reference timesheet (Everhour) and issue tracker (GitLab):
 * a different stack changes those texts here, not the logic. Pushing goes through push/timesheet.ts → pushDay() and
 * push/notes.ts → postNotes().
 */
import { taskNumber } from '../integrations/taskUrl';
import { searchKey, TASK_SEARCH_JS } from '../ui/taskSearch';
import * as path from 'path';
import * as vscode from 'vscode';
import { attachPreps, CloseConfig, DayProposal, prepId, rounded } from '../day/close';
import { addPrecedent } from '../sync';
import { noCommentReason, postNotes } from '../push/notes';
import { pushDay } from '../push/timesheet';
import { appendJsonl, dayDir, writeJson } from '../store';
import { commentedRefs, markCommented, readRounds, recordRound } from '../day/rounds';
import { hm, localDate, localHM, parseDuration } from '../time';
import { taskCssColor } from '../ui/taskColor';
import { DURATION_CSS, DURATION_JS, durationField } from '../ui/durationInput';
import { cspNonce } from '../ui/nonce';
import { renderTimeline, TIMELINE_CSS } from '../ui/timeline';
import { issueUrl } from '../tracker/url';
import { dayLabel, dayName } from '../ui/locale';
import { Entry, issueRef, Precedent } from '../types';

const ORDER = { low: 0, medium: 1, high: 2 } as const;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export class ReviewPanel {
  private panel: vscode.WebviewPanel;
  private dirtyMeetings = false;
  /** While Claude or the push works: what the panel says instead of the review. */
  private busy: string | undefined;
  private closedLocally = false;
  /** After the push this review is sealed: read-only, never saved again. */
  private pushed = false;

  constructor(
    private p: DayProposal,
    private cfg: CloseConfig,
    private storageRoot: string,
    private getKey: () => Thenable<string | undefined>,
    private restart: () => Promise<DayProposal>,
    /** Title of the task the timer runs on, undefined when it is not running. */
    private runningTask: () => string | undefined = () => undefined,
    /** Called as soon as a round is sealed (pushed or closed), so the Just work panel redraws at once, not on its 30 s tick. */
    private onSealed: () => void = () => undefined,
  ) {
    this.panel = vscode.window.createWebviewPanel('worklog.review', `Just work · ${dayName(p.date)}`, vscode.ViewColumn.Active, { enableScripts: true });
    this.panel.webview.onDidReceiveMessage((m) => this.onMessage(m));
    this.save();
    this.render();
  }

  private file = (name: string) => path.join(dayDir(this.storageRoot, this.p.date), name);
  /** The review is kept on disk until the push, so closing the panel loses nothing. */
  private save = () => {
    if (this.pushed) return;
    (this.p as any).savedAt = new Date().toISOString();
    writeJson(this.file('proposal.json'), this.p);
  };

  private async onMessage(m: any) {
    if (m.type === 'open') return void vscode.env.openExternal(vscode.Uri.parse(String(m.url)));
    if (this.pushed) return; // a pushed round is final
    if (m.type === 'strike') {
      const e = this.p.entries.find((x) => x.key === m.key);
      if (e) e.struck = !e.struck;
    } else if (m.type === 'edit') {
      // Harvest-style: task, summary (the text Everhour and GitLab get) and one duration.
      const e = this.p.entries.find((x) => x.key === m.key);
      if (!e) return;
      const to = this.p.issues.find((i) => issueRef(i) === m.ref);
      if (to && to.id !== e.issue.id) {
        const precedent: Precedent = { date: this.p.date, kind: e.kind, evidence: this.evidence(e), from: issueRef(e.issue), to: issueRef(to) };
        addPrecedent(this.storageRoot, precedent);
        e.issue = to;
        e.confidence = 'high';
        e.reason = `reassigned by you (was ${precedent.from})`;
      }
      const summary = String(m.summary ?? '').trim();
      if (summary) e.summary = summary.slice(0, 300);
      const secs = parseDuration(m.duration);
      if (secs === undefined) vscode.window.showWarningMessage('Just work: duration as 1:30 or 1.5 — duration not changed.');
      else {
        const minutes = Math.round(secs / 60);
        if (minutes !== (rounded(this.p.entries).get(e.key) ?? 0)) {
          e.minutes = minutes;
          e.fixed = true;
        }
      }
    } else if (m.type === 'meeting') {
      // Recorded in the day log like the sidebar's "Not attending", so a recalculation keeps it.
      const mt = this.p.meetings.find((x) => x.id === m.id);
      if (mt) {
        mt.attended = !mt.attended;
        appendJsonl(path.join(dayDir(this.storageRoot, this.p.date), 'timer.jsonl'), { ts: new Date().toISOString(), type: mt.attended ? 'attending' : 'not-attending', meetingId: mt.id });
        // Immediately: a meeting you did not attend has no time; Recalculate gives its minutes to other work.
        for (const e of this.p.entries) if (e.kind === 'meeting' && e.meetingId === mt.id) e.struck = !mt.attended;
        this.dirtyMeetings = true;
      }
    } else if (m.type === 'prep') {
      // Written to the day log like the sidebar's + Prep, so a recalculation keeps it.
      const mt = this.p.meetings.find((x) => x.id === m.id);
      const minutes = Number(m.minutes);
      if (!mt || !(minutes > 0)) return;
      const ts = new Date().toISOString();
      const prep = { id: prepId(ts), meetingId: mt.id, meetingTitle: mt.summary, minutes };
      appendJsonl(path.join(dayDir(this.storageRoot, this.p.date), 'timer.jsonl'), { ts, type: 'prep', ...prep });
      this.p.preps.push(prep);
      this.p.entries.push(...attachPreps([prep], this.p.entries, this.p.issues, this.p.fallbacks));
    } else if (m.type === 'unprep') {
      // −15 prep: cancel this meeting's latest prep; a longer one comes back shortened by 15.
      const mt = this.p.meetings.find((x) => x.id === m.id);
      const last = [...this.p.preps].reverse().find((x) => x.meetingId === m.id);
      if (!mt || !last?.id) return;
      const log = path.join(dayDir(this.storageRoot, this.p.date), 'timer.jsonl');
      appendJsonl(log, { ts: new Date().toISOString(), type: 'prep-cancel', id: last.id });
      this.p.preps = this.p.preps.filter((x) => x !== last);
      this.p.entries = this.p.entries.filter((e) => e.key !== last.id);
      if (last.minutes > 15) {
        const ts = new Date(Date.now() + 1).toISOString(); // a distinct id from the cancel event's moment
        const rest = { id: prepId(ts), meetingId: mt.id, meetingTitle: mt.summary, minutes: last.minutes - 15 };
        appendJsonl(log, { ts, type: 'prep', ...rest });
        this.p.preps.push(rest);
        this.p.entries.push(...attachPreps([rest], this.p.entries, this.p.issues, this.p.fallbacks));
      }
    } else if (m.type === 'manual') {
      // Also written to the day log, so it survives a recalculation and shows in Time entries.
      const issue = this.p.issues.find((i) => issueRef(i) === m.ref);
      const secs = parseDuration(m.duration);
      if (!issue || !secs) return void vscode.window.showWarningMessage('Just work: choose a task and a duration like 1:30, 1.5 or 45m.');
      const ts = new Date().toISOString();
      const minutes = Math.max(1, Math.round(secs / 60));
      const note = String(m.note || '').slice(0, 300);
      appendJsonl(path.join(dayDir(this.storageRoot, this.p.date), 'timer.jsonl'), { ts, type: 'manual', issue, minutes, note });
      this.p.entries.push({ key: `manual:${ts}`, issue, minutes, confidence: 'high', kind: 'manual', reason: 'entered by you', summary: note || 'Entered time' });
    } else if (m.type === 'recalc') {
      const ok = await vscode.window.showWarningMessage(
        'Recalculate? Claude reads the day again (about 30 s), including time tracked since this review was made. Meeting attendance, entered time, task reassignments and crossed-out entries are kept; summary and duration edits in this review are discarded.',
        { modal: true },
        'Recalculate',
      );
      if (ok !== 'Recalculate') return;
      this.busy = `Recalculating ${dayLabel(this.p.date)} — Claude is reading the day again…`;
      this.render();
      try {
        const before = this.p.entries;
        this.p = await this.restart();
        this.p.entries = carryStrikes(before, this.p.entries);
        this.dirtyMeetings = false;
      } catch (e: any) {
        vscode.window.showErrorMessage(`Just work: ${e.message}`);
      } finally {
        this.busy = undefined;
      }
    } else if (m.type === 'closeOnly') {
      return this.closeOnly();
    } else if (m.type === 'approve') {
      return this.approve(Boolean(m.notes));
    }
    this.save();
    this.render();
  }

  /** What the split saw for this entry: the meeting with its attendee domains, or the entry's own summary. */
  private evidence(e: Entry): string {
    const mt = e.meetingId ? this.p.meetings.find((x) => x.id === e.meetingId) : undefined;
    if (mt) {
      const domains = [...new Set(mt.attendees.map((a) => a.split('@')[1]).filter(Boolean))].join(', ');
      return `meeting "${mt.summary}" with ${domains || 'no attendees'}`;
    }
    return `${e.kind}: ${e.summary}`;
  }

  /** Ends (this part of) the day without sharing anything: sealed like a push, nothing sent to Everhour or GitLab. */
  private async closeOnly() {
    const r = rounded(this.p.entries);
    const live = this.p.entries.filter((e) => (r.get(e.key) ?? 0) > 0);
    const total = live.reduce((a, e) => a + (r.get(e.key) ?? 0), 0);
    const rounds = readRounds(this.storageRoot, this.p.date);
    const lastCutoff = rounds.at(-1)?.cutoff;
    if (lastCutoff && (!this.p.since || this.p.since < lastCutoff)) {
      return void vscode.window.showWarningMessage(`Just work: ${dayLabel(this.p.date)} was closed after this review was made. Close the day again to review the time since then.`);
    }
    const ok = await vscode.window.showInformationMessage(
      `Close ${dayLabel(this.p.date)} (${hm(total)}) without pushing? Nothing goes to Everhour or GitLab; this part of the day is sealed like after a push.`,
      { modal: true },
      'Close without pushing',
    );
    if (ok !== 'Close without pushing') return;
    const at = new Date().toISOString();
    const minutesByIssue: Record<string, number> = {};
    for (const e of live) minutesByIssue[String(e.issue.id)] = (minutesByIssue[String(e.issue.id)] ?? 0) + (r.get(e.key) ?? 0);
    recordRound(this.storageRoot, this.p.date, {
      at,
      cutoff: [this.p.createdAt ?? (this.p as any).savedAt ?? at, lastCutoff ?? ''].sort().at(-1)!,
      minutesByIssue,
      commented: [],
      manualIds: sealedEntryIds(this.p.entries),
      local: true,
    });
    this.pushed = true;
    this.closedLocally = true;
    this.render();
    this.onSealed();
    vscode.window.showInformationMessage(`Just work: ${dayLabel(this.p.date)} closed — ${hm(total)} kept here, nothing sent.`);
  }

  private async approve(withNotes: boolean) {
    const r = rounded(this.p.entries);
    const live = this.p.entries.filter((e) => (r.get(e.key) ?? 0) > 0);
    const total = live.reduce((a, e) => a + (r.get(e.key) ?? 0), 0);
    const rounds = readRounds(this.storageRoot, this.p.date);
    const lastCutoff = rounds.at(-1)?.cutoff;
    if (lastCutoff && (!this.p.since || this.p.since < lastCutoff)) {
      return void vscode.window.showWarningMessage(
        `Just work: ${dayLabel(this.p.date)} was pushed after this review was made. Close day again to review the time since then.`,
      );
    }
    if (!live.length) return void vscode.window.showInformationMessage('Just work: nothing to push.');
    const ok = await vscode.window.showInformationMessage(
      `Push ${hm(total)} in ${live.length} entries to Everhour${withNotes ? ' and post GitLab comments' : ''}? This is final for this part of ${dayLabel(this.p.date)}.`,
      { modal: true },
      'Push',
    );
    if (ok !== 'Push') return;
    const key = await this.getKey();
    if (!key) return void vscode.window.showErrorMessage('Everhour API key missing. Run "Just work: Set Everhour API key".');

    const byIssue = new Map<number, { e: Entry; minutes: number; summaries: string[]; entries: Entry[] }>();
    for (const e of live) {
      const g = byIssue.get(e.issue.id) ?? { e, minutes: 0, summaries: [], entries: [] };
      g.minutes += r.get(e.key) ?? 0;
      g.summaries.push(e.summary);
      g.entries.push(e);
      byIssue.set(e.issue.id, g);
    }
    const groups = [...byIssue.values()];
    const fallbackRefs = this.p.fallbacks.map((f) => f.ref);
    this.busy = `Pushing ${hm(total)} of ${dayLabel(this.p.date)} to Everhour…`;
    this.render();
    let eh;
    try {
      eh = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Just work: pushing to Everhour…' }, () =>
        pushDay(
          key,
          this.p.date,
          groups.map((g) => ({ issueId: g.e.issue.id, ref: issueRef(g.e.issue), title: g.e.issue.title, minutes: g.minutes, comment: g.summaries.join(' ') })),
        ),
      );
    } catch (e: any) {
      // Only the Everhour user lookup throws, before anything was added: the review comes back as it was.
      this.busy = undefined;
      this.render();
      return void vscode.window.showErrorMessage(`Just work: push failed — ${e?.message ?? e}`);
    }
    // The hours are in Everhour: seal the round now, before the comments (a Claude call), so the panels update at once
    // and a failed comment cannot lose the record of the push (a retry would push twice).
    this.busy = undefined;
    const at = new Date().toISOString();
    const cutoff = [this.p.createdAt ?? (this.p as any).savedAt ?? at, lastCutoff ?? ''].sort().at(-1)!;
    const failed = new Set(eh.failed.map((f) => String(f.issueId)));
    recordRound(this.storageRoot, this.p.date, {
      at,
      cutoff,
      minutesByIssue: Object.fromEntries(groups.filter((g) => !failed.has(String(g.e.issue.id))).map((g) => [String(g.e.issue.id), g.minutes])),
      commented: [],
      manualIds: sealedEntryIds(this.p.entries),
    });
    this.pushed = true;
    this.render();
    this.onSealed();
    // One comment per task per day: tasks commented in an earlier round of this day get none.
    const done = commentedRefs(rounds);
    const commented = groups.filter((g) => !noCommentReason(g.e.issue, g.entries, fallbackRefs, done));
    if (withNotes && commented.length) {
      const date = this.p.date;
      void vscode.window
        .withProgress({ location: vscode.ProgressLocation.Notification, title: `Just work: posting ${commented.length} GitLab comment${commented.length === 1 ? '' : 's'}…` }, () =>
          postNotes(
            commented.map((g) => ({ project: g.e.issue.project, iid: g.e.issue.iid, body: `Just work ${date}: ${g.summaries.join(' ')}` })),
            this.cfg.claude,
          ),
        )
        .then(
          () => markCommented(this.storageRoot, date, at, commented.map((g) => issueRef(g.e.issue))),
          (e: any) => vscode.window.showWarningMessage(`Just work: GitLab comments not posted — ${e?.message ?? e}. The hours are in Everhour.`),
        );
    }
    const e = eh;
    const msg = `Everhour: ${e.added} added${e.failed.length ? `, ${e.failed.length} failed — add those in Everhour by hand` : ''}.`;
    if (e.failed.length) vscode.window.showErrorMessage(`${msg} ${e.failed.map((f) => f.reason).join('; ')}`, { modal: true });
    else vscode.window.showInformationMessage(msg);
  }

  private render() {
    const nonce = cspNonce();
    const head = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:12px 16px;max-width:1100px}
table{border-collapse:collapse;width:100%;margin:6px 0}td,th{padding:6px 8px;vertical-align:top;text-align:left}
tr.iss td{border-top:2px solid var(--vscode-panel-border);font-weight:600;padding-top:10px}tr.en td{border-top:1px solid var(--vscode-panel-border)}
tr.en td:first-child{padding-left:22px}tr.tot td{border-top:2px solid var(--vscode-foreground);font-weight:700;font-size:1.1em}
.struck td:not(:first-child){text-decoration:line-through;opacity:.5}
.c{padding:0 6px;border-radius:8px;font-size:11px;font-weight:400;border:1px solid var(--vscode-descriptionForeground);color:var(--vscode-foreground)}.c.high{background:var(--vscode-descriptionForeground);color:var(--vscode-editor-background)}.c.medium{background:color-mix(in srgb,var(--vscode-descriptionForeground) 35%,transparent)}.c.low{background:transparent;border-style:dashed}
.cm{font-size:12px;font-weight:400;margin-left:8px;color:var(--vscode-descriptionForeground)}.cm.yes{color:var(--vscode-foreground)}body.nocm .cm.yes{text-decoration:line-through;opacity:.6}
small{opacity:.75;font-weight:400}.d{white-space:nowrap;font-variant-numeric:tabular-nums;text-align:right}
button{font:inherit;padding:5px 12px;border-radius:3px;border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);cursor:pointer;margin:2px 4px 2px 0}
button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
input,select{font:inherit;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border,var(--vscode-panel-border));border-radius:3px;padding:5px 7px;box-sizing:border-box}
select{background:var(--vscode-dropdown-background);color:var(--vscode-dropdown-foreground);border-color:var(--vscode-dropdown-border,var(--vscode-panel-border))}
input:focus,select:focus{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
tr.ef[hidden]{display:none}.ef form{display:flex;flex-direction:column;gap:6px;max-width:680px}.ef select,.ef input{width:100%}.fr{display:flex;gap:6px;align-items:center}.dur{width:80px;text-align:right}
.lnk{font-size:12px;font-weight:400;color:var(--vscode-textLink-foreground);text-decoration:none;cursor:pointer}.lnk:hover{text-decoration:underline}
.icon{background:transparent;border:none;color:inherit;opacity:.6;padding:0 6px}.icon:hover{opacity:1}.flags{color:var(--vscode-editorWarning-foreground)}
.box{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:12px;margin:14px 0}.box h3{margin:0 0 8px}
.add{display:grid;grid-template-columns:minmax(0,3fr) auto minmax(0,3fr) auto;gap:6px;align-items:start}.pick{display:flex;flex-direction:column;gap:4px;min-width:0}.pick select,.pick input{width:100%}.prep{color:var(--vscode-descriptionForeground);font-size:12px;margin-left:6px}.mini{font-size:11px;padding:0 6px;margin-left:4px}
.foot{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
.hint{color:var(--vscode-editorWarning-foreground);font-size:12px}
.sumline{margin:-4px 0 8px;opacity:.85;font-variant-numeric:tabular-nums}
.runnote{background:var(--vscode-textBlockQuote-background);border-left:3px solid var(--vscode-progressBar-background);padding:6px 10px;border-radius:3px}
.rnd{margin:4px 0 8px;font-size:12px}.rnd summary{cursor:pointer;opacity:.8}
.sp{width:28px;height:28px;margin:40px auto 12px;border:3px solid var(--vscode-panel-border);border-top-color:var(--vscode-progressBar-background);border-radius:50%;animation:r .9s linear infinite}@keyframes r{to{transform:rotate(360deg)}}
${TIMELINE_CSS}
${DURATION_CSS}
</style></head><body>`;
    if (this.pushed) {
      this.panel.webview.html = this.closedLocally
        ? `${head}<h2>✓ ${esc(dayName(this.p.date))} closed (not pushed)</h2><p>This part of the day is sealed and kept only in Just work. Nothing was sent to Everhour or GitLab. Time tracked later today can be closed again.</p></body></html>`
        : `${head}<h2>✓ ${esc(dayName(this.p.date))} pushed</h2><p>This part of the day is sealed: it is in Everhour and will not be counted again. Corrections go directly into Everhour. Time you track from now on goes to the next Close day of this date.</p></body></html>`;
      return;
    }
    if (this.busy) {
      this.panel.webview.html = `${head}<div class="sp" role="img" aria-label="Working"></div><p style="text-align:center">${esc(this.busy)}</p></body></html>`;
      return;
    }
    const r = rounded(this.p.entries);
    const shown = this.p.entries.filter((e) => e.struck || (r.get(e.key) ?? 0) > 0);
    const hidden = this.p.entries.length - shown.length;
    const total = [...r.values()].reduce((a, b) => a + b, 0);
    const groups = new Map<number, { issue: Entry['issue']; entries: Entry[]; minutes: number }>();
    for (const e of shown) {
      const g = groups.get(e.issue.id) ?? { issue: e.issue, entries: [], minutes: 0 };
      g.entries.push(e);
      g.minutes += r.get(e.key) ?? 0;
      groups.set(e.issue.id, g);
    }
    const option = (selected?: number) =>
      this.p.issues.map((i) => `<option value="${esc(issueRef(i))}" data-q="${esc(searchKey(i))}" ${i.id === selected ? 'selected' : ''}>${esc(i.title)} (${esc(taskNumber(i))} · ${esc(i.project)})</option>`).join('');
    // GitLab gets no time, only one comment per task; each task says whether it gets one and why not (same rule as the push).
    const commentedToday = commentedRefs(readRounds(this.storageRoot, this.p.date));
    const fallbackRefs = this.p.fallbacks.map((f) => f.ref);
    const pushedOf = (g: { entries: Entry[] }) => g.entries.filter((e) => !e.struck && (r.get(e.key) ?? 0) > 0);
    const reasonOf = (g: { issue: Entry['issue']; entries: Entry[] }) => noCommentReason(g.issue, pushedOf(g), fallbackRefs, commentedToday);
    const commentTag = (g: { issue: Entry['issue']; entries: Entry[] }) => {
      const why = reasonOf(g);
      if (why === 'nothing pushed') return '';
      return why
        ? `<span class="cm">no GitLab comment · ${esc(why)}</span>`
        : `<span class="cm yes" title="${esc(`Just work ${this.p.date}: ${pushedOf(g).map((e) => e.summary).join(' ')}`)}">💬 GitLab comment</span>`;
    };
    const rows = [...groups.values()]
      .sort((a, b) => b.minutes - a.minutes)
      .map(
        (g) => `<tr class="iss"><td colspan="3" style="border-left:3px solid ${taskCssColor(g.issue)}">${esc(g.issue.title)} <a class="lnk" data-open="${esc(issueUrl(g.issue, this.cfg.tracker?.base))}" title="Open in GitLab">${taskNumber(g.issue)}&#8202;↗</a> <small>${esc(g.issue.project)}</small>${commentTag(g)}</td><td class="d">${hm(g.minutes)}</td><td></td></tr>` +
          g.entries
            .sort((a, b) => ORDER[a.confidence] - ORDER[b.confidence])
            .map(
              (e) => `<tr class="en ${e.struck ? 'struck' : ''}">
  <td><input type="checkbox" ${e.struck ? '' : 'checked'} data-strike="${esc(e.key)}" title="Uncheck to leave this entry out"></td>
  <td><span class="c ${e.confidence}">${e.confidence}</span></td>
  <td>${esc(e.summary)} <small>· ${e.kind}${e.fixed ? ' · your duration' : ''}</small><br><small>${esc(e.reason)}</small></td>
  <td class="d">${hm(r.get(e.key) ?? 0)}</td>
  <td><button class="icon" data-toggle title="Edit task, summary or duration">✎</button></td>
</tr>
<tr class="ef" hidden><td></td><td colspan="4">
  <form data-key="${esc(e.key)}">
    <select name="ref" data-search>${option(e.issue.id)}</select>
    <input name="summary" maxlength="300" value="${esc(e.summary)}" title="Goes to Everhour and the GitLab comment">
    <div class="fr">${durationField('name="duration"', r.get(e.key) ?? 0)}<button type="submit" class="primary">Save</button><button type="button" data-cancel>Cancel</button></div>
  </form>
</td></tr>`,
            )
            .join(''),
      )
      .join('');
    const meetings = this.p.meetings
      .filter((m) => !m.personal && (!this.p.since || m.end > this.p.since)) // a second close lists only meetings after the push
      .map(
        (m) => {
          const prep = this.p.preps.filter((x) => x.meetingId === m.id).reduce((a, x) => a + x.minutes, 0);
          // Preparation forgotten before the meeting: one click here.
          const add = m.attended
            ? ` <span class="prep">${prep ? `prep ${hm(prep)} ` : ''}<button class="mini" data-prep="${esc(m.id)}" data-min="15">+15 prep</button>${prep ? `<button class="mini" data-unprep="${esc(m.id)}" title="Take back 15 minutes of prep">−15 prep</button>` : ''}</span>`
            : '';
          return `<label><input type="checkbox" ${m.attended ? 'checked' : ''} data-meeting="${esc(m.id)}"> ${esc(new Date(m.start).toTimeString().slice(0, 5))}–${esc(new Date(m.end).toTimeString().slice(0, 5))} ${esc(m.summary)}</label>${add}<br>`;
        },
      )
      .join('');
    const titles = new Map<string, string>([
      ...this.p.issues.map((i) => [issueRef(i), i.title] as [string, string]),
      ...this.p.meetings.map((m) => [`meeting:${m.id}`, m.summary] as [string, string]),
    ]);
    const timeline = renderTimeline({
      meetings: this.p.meetings,
      heartbeats: this.p.heartbeats,
      prompts: this.p.prompts,
      intervals: this.p.timer.intervals.map((iv) => ({ ...iv, title: titles.get(iv.ref) ?? iv.ref })),
      personalPathPatterns: this.cfg.personalPathPatterns,
      idleMinutes: this.cfg.idleMinutes,
    });
    const saved = (this.p as any).savedAt ? localHM(new Date((this.p as any).savedAt)) : 'now';
    // What the push sends, in one line; the running timer and rounding said where they are, not discovered in Everhour.
    const tasks = [...groups.values()].filter((g) => g.minutes > 0).length;
    const low = shown.filter((e) => !e.struck && e.confidence === 'low').length;
    const raw = shown.filter((e) => !e.struck).reduce((a, e) => a + e.minutes, 0);
    const roundDiff = total - raw;
    const running = this.p.date === localDate() ? this.runningTask() : undefined;
    const cut = localHM(new Date(this.p.createdAt ?? Date.now()));
    const comments = [...groups.values()].filter((g) => !reasonOf(g)).length;
    const pushLabel = (withComments: boolean) =>
      `Push ${hm(total)} to Everhour${withComments && comments ? ` + ${comments} GitLab comment${comments === 1 ? '' : 's'}` : ''}`;
    this.panel.webview.html = `${head}
<h2>${this.p.since ? `Addition to ${esc(dayLabel(this.p.date))} · since ${esc(new Date(this.p.since).toTimeString().slice(0, 5))}` : esc(dayName(this.p.date))} · ${hm(total)} to push</h2>
${this.p.since ? `<p><small>Already pushed for this day: ${hm(this.p.alreadyPushed ?? 0)} — sealed; corrections only in Everhour. This review holds only time after the last push and time entered since.</small></p>` : ''}
<p class="sumline">${tasks} task${tasks === 1 ? '' : 's'} · ${hm(total)}${low ? ` · ${low} low confidence` : ''} · Everhour</p>
${running ? `<p class="runnote">⏱ The timer on "${esc(running)}" is still running. This review counts it up to ${cut}; time after that goes to the next Close the day.</p>` : ''}
<p><small>Review saved ${saved}; closing this tab keeps it. Claude cost so far $${this.p.costUsd.toFixed(2)} · calendar account ${esc(this.p.account || '—')}</small></p>
${this.p.flags.map((f) => `<p class="flags">⚠ ${esc(f)}</p>`).join('')}
${timeline}
<h3>Meetings (uncheck = not attended)</h3>${meetings || '<small>none</small>'}
<h3>Work log by task</h3>
<table>${rows}<tr class="tot"><td colspan="3">Total to push</td><td class="d">${hm(total)}</td><td></td></tr></table>
${roundDiff ? `<details class="rnd"><summary>Also: rounding ${roundDiff > 0 ? '+' : '−'}${Math.abs(roundDiff)} min</summary><small>Measured ${hm(raw)}. Measured time is rounded to 15-minute units for the day and shared across tasks; entered time and durations you set count exactly.</small></details>` : ''}
${hidden ? `<p><small>${hidden} entr${hidden === 1 ? 'y' : 'ies'} under 1 minute hidden (they push nothing).</small></p>` : ''}
<div class="box"><h3>Add time</h3>
  <div class="add"><div class="pick"><select id="ref" data-search>${option()}</select></div><div>${durationField('id="dur"', 30, { presets: [15, 30, 60, 120] })}</div><input id="note" placeholder="What was done (optional)"><button id="add">Add</button></div>
</div>
<div class="box foot">
  <div><b>Total ${hm(total)}</b> in ${[...groups.values()].length} tasks${this.dirtyMeetings ? ' <span class="hint">· meeting attendance changed — its entries are crossed out; Recalculate to give overlapping work its minutes back</span>' : ''}<br>
  <label><input type="checkbox" id="notes" checked> Post GitLab comments (${comments} task${comments === 1 ? '' : 's'} marked 💬 above)</label></div>
  <div><button id="recalc" title="Claude reads the day again (about 30 s)">Recalculate</button><button id="closeOnly" title="End the day without sending anything to Everhour or GitLab">Close without pushing</button><button id="approve" class="primary" title="Hours go to Everhour; GitLab gets no time, only one short comment per task (when ticked). A push is final." data-with="${esc(pushLabel(true))}" data-without="${esc(pushLabel(false))}">${esc(pushLabel(true))}</button></div>
</div>
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
document.querySelectorAll('[data-open]').forEach(a => a.onclick = (e) => { e.preventDefault(); vs.postMessage({type:'open', url:a.dataset.open}); });
document.querySelectorAll('[data-strike]').forEach(c => c.onchange = () => vs.postMessage({type:'strike', key:c.dataset.strike}));
document.querySelectorAll('[data-toggle]').forEach(b => b.onclick = () => { const f = b.closest('tr').nextElementSibling; f.hidden = !f.hidden; if (!f.hidden) f.querySelector('[name=duration]').select(); });
document.querySelectorAll('[data-cancel]').forEach(b => b.onclick = () => { b.closest('tr').hidden = true; });
document.querySelectorAll('.ef form').forEach(f => f.onsubmit = (ev) => { ev.preventDefault(); vs.postMessage({type:'edit', key:f.dataset.key, ref:f.ref.value, summary:f.summary.value, duration:f.duration.value}); });
document.querySelectorAll('[data-meeting]').forEach(c => c.onchange = () => vs.postMessage({type:'meeting', id:c.dataset.meeting}));
document.querySelectorAll('[data-prep]').forEach(b => b.onclick = () => vs.postMessage({type:'prep', id:b.dataset.prep, minutes:Number(b.dataset.min)}));
document.querySelectorAll('[data-unprep]').forEach(b => b.onclick = () => vs.postMessage({type:'unprep', id:b.dataset.unprep}));
${TASK_SEARCH_JS}
${DURATION_JS}
document.getElementById('recalc').onclick = () => vs.postMessage({type:'recalc'});
document.getElementById('add').onclick = () => vs.postMessage({type:'manual', ref:document.getElementById('ref').value, duration:document.getElementById('dur').value, note:document.getElementById('note').value});
document.getElementById('closeOnly').onclick = () => vs.postMessage({type:'closeOnly'});
{ const nb = document.getElementById('notes'), ab = document.getElementById('approve'); nb.onchange = () => { ab.textContent = nb.checked ? ab.dataset.with : ab.dataset.without; document.body.classList.toggle('nocm', !nb.checked); }; }
document.getElementById('approve').onclick =() => vs.postMessage({type:'approve', notes:document.getElementById('notes').checked});
</script></body></html>`;
  }
}

/**
 * Entered time and preps this round reviewed, crossed out or not: they are sealed with the round and never offered again
 * (a prep added in the review of an earlier day is logged after that day's cutoff; without its id it came back as open time).
 */
export const sealedEntryIds = (entries: Pick<Entry, 'key'>[]) => entries.filter((x) => /^(manual|prep):/.test(x.key)).map((x) => x.key);

/**
 * Crossed-out entries survive a recalculation: the new entry for the same task (and meeting) is crossed out;
 * one the new split no longer has stays visible, crossed out, counting nothing.
 */
export function carryStrikes(before: Entry[], after: Entry[]): Entry[] {
  const id = (e: Entry) => `${e.kind}|${e.issue.id}|${e.meetingId ?? ''}`;
  const out = after.map((e) => ({ ...e }));
  for (const old of before.filter((e) => e.struck)) {
    const hit = out.find((e) => !e.struck && id(e) === id(old));
    if (hit) hit.struck = true;
    else out.push({ ...old, key: `struck-${old.key}` });
  }
  return out;
}
