import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { startTriggers } from './auto/triggers';
import { startCallWatch } from './calls/watch';
import { registerSync } from './sync';
import { poll, readSnapshot, staleParts } from './tracker/poller';
import { loadProjectIssues, readProjectIssues } from './tracker/projectIssues';
import { askTrackerToken, tokenEnvName, trackerAccess, trackerProblems, trackerProjects, trackerToken } from './tracker/token';
import { toIssueRef } from './integrations/taskUrl';
import { watchPrompts } from './collect/promptWatch';
import { assignFromFirstPrompt } from './focus/promptTask';
import { updateIndex } from './collect/writeIndex';
import { startFocusTracker } from './focus/tracker';
import { calendarDue, claim, cleanLocks, logCalendarError, readMeetings, writeIssues, writeMeetings, writeCalendarMeta, meetingsLoadedAt, writeCalendarProblem } from './cache';
import { collectCalendar } from './collect/remote';
import { readPrompts } from './collect/transcripts';
import { CloseConfig, DayProposal, proposeDay } from './day/close';
import { pendingDays, skipDay } from './day/pending';
import { dayLabel, dayName } from './ui/locale';
import { readRounds, retireLegacyProposal } from './day/rounds';
import { cleanOldData } from './day/retention';
import { hm, localDate } from './time';
import { startRecorder } from './recorder';
import { ReviewPanel } from './review/panel';
import { openHelp } from './ui/help';
import { TIMESHEET_KEY, offerSetup, run, runSetup } from './setup/setup';
import { dayDir, readJsonl, readJson, appendJsonl, writeJson } from './store';
import { checkIdle } from './timer/idle';
import { registerTimerCommands, TimerDeps } from './timer/commands';
import { intervals, TimerEvent, notAttendingSet } from './timer/log';
import { Action, TimerState } from './timer/state';
import { TimerStore } from './timer/store';
import { Heartbeat } from './types';
import { notify } from './ui/notify';
import { createStatusBar, SidebarProvider } from './ui/sidebar';
import { renderTimeline, TIMELINE_CSS } from './ui/timeline';
import { learnEpics, syncColors } from './ui/taskColor';
import { watchStorage } from './ui/storageWatch';
import { todayTotals } from './ui/dayTotal';

import { mcpServers } from './integrations/mcp';


function config(date: string, storageRoot: string): CloseConfig {
  const c = vscode.workspace.getConfiguration('worklog');
  return {
    date,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    storageRoot,
    claudeProjectsDir: c.get<string>('claudeProjectsDir') || path.join(os.homedir(), '.claude', 'projects'),
    projects: trackerProjects(),
    fallbacks: c.get<{ ref: string; purpose: string }[]>('fallbackIssues', []).map((f) => ({ ...f, ref: toIssueRef(f.ref) })),
    personalPathPatterns: c.get<string[]>('personalPathPatterns', []),
    personalCalendarPatterns: c.get<string[]>('personalCalendarPatterns', ['^Personal']),
    calendars: c.get<string[]>('calendars', ['primary']),
    idleMinutes: c.get<number>('idleMinutes', 5),
    promptMinutes: c.get<number>('promptMinutes', 3),
    expectedAccount: c.get<string>('expectedCalendarAccount', ''),
    claude: {
      claudePath: c.get<string>('claudePath') || 'claude',
      cwd: c.get<string>('claudeCwd') || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || os.homedir(),
      splitModel: c.get<string>('splitModel', 'opus'),
      splitEffort: c.get<string>('splitEffort', 'low'),
      fetchModel: c.get<string>('fetchModel', 'haiku'),
      mcp: { calendar: c.get<string>('mcp.calendarServer', ''), issues: c.get<string>('mcp.issueServer', '') },
    },
  };
}

const mcpList = (claudePath: string, cwd: string) => run(claudePath, ['mcp', 'list'], cwd);

/** Human wording for a timer change made in this window. */
function describe(prev: TimerState, next: TimerState, a: Action): string | undefined {
  const t = next.task?.title ?? '';
  if (a.type === 'start') {
    if (a.source === 'meeting') return `meeting "${t}" — tracking.`;
    if (a.source === 'auto') return next.task?.ref === 'unassigned' ? undefined : `auto-started "${t}".`;
    return prev.status === 'running' ? `switched to "${t}".` : `tracking "${t}".`;
  }
  if (a.type === 'pause') return a.manual ? `paused "${t}".` : `paused "${t}" (stays paused until you resume).`;
  if (a.type === 'resume') return a.source === 'auto' ? `resumed "${t}" — you started working.` : `resumed "${t}".`;
  if (a.type === 'stop') return 'timer stopped.';
}

export function activate(ctx: vscode.ExtensionContext) {
  const root = ctx.globalStorageUri.fsPath;
  // Epic colours: load the register, seed it from the cached tasks (no GitLab call needed for the first colours).
  syncColors(root);
  const cached = readSnapshot(root);
  learnEpics(root, [...(cached?.issues ?? []), ...(cached?.fallbacks ?? []), ...readProjectIssues(root)]);
  // What the person taught the extension (MR links, corrections) follows them to other machines via Settings Sync.
  void registerSync(ctx, root);
  const store = new TimerStore(root);
  ctx.subscriptions.push({ dispose: () => store.dispose() });
  try {
    cleanLocks(root);
  } catch {
    // Housekeeping must never block activation.
  }

  const deps: TimerDeps = {
    root,
    store,
    claude: () => config(localDate(), root).claude,
    projects: () => config(localDate(), root).projects,
    fallbackRefs: () => config(localDate(), root).fallbacks.map((f) => f.ref),
    tracker: () => trackerAccess(ctx.secrets),
  };

  // Changes made outside VS Code (the timer command, e.g. from a Claude chat): one window tells the person.
  store.on('external', (prev: TimerState, next: TimerState) => {
    if (next.origin !== 'cli' || !claim(root, `cli-${next.status}-${next.since ?? ''}`)) return;
    const t = next.task?.title ?? '';
    const msg =
      next.status === 'running'
        ? prev.status === 'paused' && prev.task?.ref === next.task?.ref
          ? `resumed "${t}" (from the timer command).`
          : `tracking "${t}" (from the timer command).`
        : next.status === 'paused'
          ? `paused "${t}" (from the timer command).`
          : 'timer stopped (from the timer command).';
    notify(msg);
  });

  store.on('local', (prev: TimerState, next: TimerState, a: Action) => {
    const msg = describe(prev, next, a);
    if (msg) notify(msg);
  });

  startRecorder(ctx, (lastActive) => void checkIdle(deps, lastActive, config(localDate(), root).idleMinutes));
  registerTimerCommands(ctx, deps);

  // Timer display: sidebar view and/or status bar item.
  // The panel does not list tasks or merge requests (a task extension or the tracker does); Just work keeps loading them
  // for the task picker, Close the day and assigning sessions by the URL their first prompt starts with.
  const sidebar = new SidebarProvider(store, deps, async () => Boolean(await trackerToken(ctx.secrets)), {
    meetings: () => refreshCalendar(),
  });
  ctx.subscriptions.push(vscode.window.registerWebviewViewProvider('worklog.view', sidebar));
  store.on('change', () => sidebar.render());
  const refresh = setInterval(() => sidebar.render(), 30_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(refresh) });
  const location = vscode.workspace.getConfiguration('worklog').get<string>('timerLocation', 'both');
  const statusBar = location !== 'sidebar' ? createStatusBar(store, root, sidebar.currentNeeds) : undefined;
  sidebar.onNeeds = () => statusBar?.refresh();
  if (statusBar) ctx.subscriptions.push(statusBar);
  // Anything the panel shows changed on disk (this window's other parts, or another window): redraw at once.
  ctx.subscriptions.push(watchStorage(root, () => (sidebar.invalidatePending(), sidebar.render(), statusBar?.refresh())));

  // Calendar via Claude (~$0.20 a call): once in the morning (one window does it), then only on ↻.
  let calendarFailures = 0;
  const refreshCalendar = async () => {
    const day = localDate();
    const cfg = config(day, root);
    try {
      const r = await collectCalendar(day, cfg.timeZone, cfg.personalCalendarPatterns, cfg.claude, cfg.calendars);
      writeMeetings(root, day, r.meetings);
      writeCalendarMeta(root, day, { account: r.account, selfEmail: r.selfEmail });
      writeCalendarProblem(root, day, undefined);
      sidebar.render();
      calendarFailures = 0;
    } catch (e: any) {
      // Retried every 10 minutes; the Meetings header shows it all along. One failed load is no news: the person hears about it after 3 in a row.
      writeCalendarProblem(root, day, String(e?.message ?? e).slice(0, 200));
      logCalendarError(root, String(e?.message ?? e).slice(0, 500));
      if (++calendarFailures >= 3 && claim(root, `calendar-warning-${day}`))
        vscode.window.showWarningMessage(`Just work: could not load today's calendar (${e.message}). Tracking works; meetings will be missing until it loads — ↻ in Meetings retries.`);
      sidebar.render();
    }
  };
  const today = localDate();
  if (!readMeetings(root, today) && claim(root, `calendar-${today}`)) void refreshCalendar();

  // Light GitLab refresh every worklog.refreshMinutes (default 10) plus ↻ in the view; one window does it, the others read the file.
  const refreshMs = () => Math.max(1, vscode.workspace.getConfiguration('worklog').get<number>('refreshMinutes', 10)) * 60_000;
  let polling = false;
  /** Refreshes what is older than refreshMinutes (tasks and merge requests each on their own clock), or `what` now. */
  const pollNow = async (force = false, what?: 'tasks' | 'mrs') => {
    if (polling) return;
    const stale = staleParts(root, refreshMs() - 10_000);
    const part = what ?? (stale.tasks && stale.mrs ? 'all' : stale.tasks ? 'tasks' : stale.mrs ? 'mrs' : undefined);
    if (!part || (!force && !stale.tasks && !stale.mrs)) return;
    const access = await trackerAccess(ctx.secrets);
    if (!access) return;
    polling = true;
    try {
      const cfg = config(localDate(), root);
      const fallbackRefs = cfg.fallbacks.map((f) => f.ref);
      await poll(root, access.base, access.token, fallbackRefs, part);
      sidebar.render();
      // In the background: open issues of my projects for the task picker. Never blocks the refresh.
      void loadProjectIssues(root, access, cfg.projects, fallbackRefs, force).catch(() => undefined);
    } catch (e: any) {
      console.warn(`Just work: GitLab refresh failed: ${e.message}`);
    } finally {
      polling = false;
    }
  };
  // Each minute: refresh what is due. Calendar too (Haiku, ~$0.01 a load), one window per 10-minute slot.
  const pollTimer = setInterval(() => {
    void pollNow();
    const day = localDate();
    const lastActive = (() => {
      try {
        return fs.readFileSync(path.join(root, 'last-active'), 'utf8').trim();
      } catch {
        return undefined;
      }
    })();
    if (calendarDue(meetingsLoadedAt(root, day), lastActive, Date.now(), refreshMs()) && claim(root, `calendar-${day}-${Math.floor(Date.now() / refreshMs())}`))
      void refreshCalendar();
  }, 60_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(pollTimer) });
  void pollNow();

  startTriggers(ctx, deps);
  startCallWatch(ctx, deps);

  // An earlier day no longer changes: its split runs in the background, so Close day opens at once.
  // The review is marked with the timer events it saw; an entry added afterwards (Enter time) makes it stale.
  const presplits = new Map<string, Promise<DayProposal | undefined>>();
  const timerEventCount = (date: string) => readJsonl(dayDir(root, date), 'timer').length;
  const presplit = (date: string) => {
    if (date >= localDate() || presplits.has(date) || fs.existsSync(path.join(dayDir(root, date), 'proposal.json'))) return;
    if (!claim(root, `presplit-${date}-${readRounds(root, date).at(-1)?.cutoff ?? ''}`)) return;
    const run = (async () => {
      const cfg = config(date, root);
      const access = await trackerAccess(ctx.secrets);
      if (access) cfg.tracker = access;
      const events = timerEventCount(date);
      const p = await proposeDay(cfg);
      // A failed split (offline at start-up) is not kept: Close day splits again.
      if (p.splitFailed) return undefined;
      writeIssues(root, p.issues);
      writeMeetings(root, date, p.meetings);
      writeJson(path.join(dayDir(root, date), 'proposal.json'), { ...p, presplitEvents: events });
      return p;
    })().catch(() => undefined); // Close day then splits as before
    presplits.set(date, run);
  };

  // Unclosed earlier days: a warning at start and every 2 hours (one window per 2-hour slot); the sidebar banner stays.
  const remind = async () => {
    const cfg = config(localDate(), root);
    const open = pendingDays(root, cfg.personalPathPatterns, cfg.idleMinutes);
    if (!open.length) return;
    open.forEach((d) => presplit(d.date));
    const now = new Date();
    if (!claim(root, `reminder-${localDate(now)}-${Math.floor(now.getHours() / 2)}`)) return;
    const d = open[0];
    const more = open.length > 1 ? ` (+${open.length - 1} more)` : '';
    const close = `Close ${dayLabel(d.date)}`;
    const rest = d.since ? `rest since ${new Date(d.since).toTimeString().slice(0, 5)}, ` : '';
    const c = await vscode.window.showWarningMessage(`Just work: ${dayLabel(d.date)} is not closed (${rest}${hm(d.minutes)} tracked)${more}.`, close, 'Not a work day');
    if (c === close) vscode.commands.executeCommand('worklog.closeDay', d.date);
    if (c === 'Not a work day') vscode.commands.executeCommand('worklog.skipDay', d.date);
  };
  setTimeout(() => void remind(), 5_000);

  // Without a GitLab token nothing loads tasks and Close day cannot assign time: say so once a day.
  setTimeout(async () => {
    if ((await trackerToken(ctx.secrets)) || !claim(root, `no-token-${localDate()}`)) return;
    const env = tokenEnvName();
    const c = await vscode.window.showWarningMessage(
      `Just work: no GitLab token — tasks do not load and Close day cannot assign time. VS Code may have started without ${env} (e.g. from the Dock); saving the token makes Just work independent of that.`,
      'Set GitLab token',
    );
    if (c) vscode.commands.executeCommand('worklog.setTrackerToken');
  }, 8_000);

  // Raw data older than worklog.retentionDays (default 30) is deleted once a day; learning and caches stay.
  const cleanUp = () => {
    const days = vscode.workspace.getConfiguration('worklog').get<number>('retentionDays', 30);
    if (!days || !claim(root, `cleanup-${localDate()}`)) return;
    const gone = cleanOldData(root, days);
    if (gone.length) console.log(`Just work: deleted data older than ${days} days: ${gone.join(', ')}`);
  };
  setTimeout(cleanUp, 15_000);
  const remindTimer = setInterval(() => void remind(), 30 * 60_000);
  ctx.subscriptions.push({ dispose: () => clearInterval(remindTimer) });

  // The prompt log starts with this version; fill today's from the transcripts once (one window per day),
  // so Sessions today and the headline also know sessions worked in before the window started.
  const backfillPrompts = () => {
    const day = localDate();
    if (!claim(root, `prompt-backfill-${day}`)) return;
    const file = path.join(dayDir(root, day), 'prompts.jsonl');
    const have = new Set(readJsonl<{ ts: string; session: string }>(dayDir(root, day), 'prompts').map((p) => `${p.session}|${p.ts}`));
    for (const p of readPrompts(config(day, root).claudeProjectsDir, day))
      if (!have.has(`${p.session}|${p.ts}`)) appendJsonl(file, { ts: p.ts, session: p.session, cwd: p.cwd, text: p.text.slice(0, 140), ...(p.title ? { title: p.title } : {}) });
    sidebar.render();
  };
  setTimeout(backfillPrompts, 3_000);
  const backfillTimer = setInterval(backfillPrompts, 30 * 60_000); // also covers the first activation after midnight
  ctx.subscriptions.push({ dispose: () => clearInterval(backfillTimer) });

  // History of which session wrote which file (weeks-old artefacts opened today are linked to their session at the day
  // close): built once in the background after start-up, then kept current; the day close updates it first anyway.
  const indexTimer = setTimeout(() => {
    const c = config(localDate(), root);
    void updateIndex(root, c.claudeProjectsDir, c.personalPathPatterns).catch(() => undefined);
  }, 120_000);
  ctx.subscriptions.push({ dispose: () => clearTimeout(indexTimer) });

  // One prompt watch feeds the focus layer.
  const focus = startFocusTracker(ctx, root, store, () => config(localDate(), root).idleMinutes, () => config(localDate(), root).claudeProjectsDir);
  ctx.subscriptions.push(
    watchPrompts(config(localDate(), root).claudeProjectsDir, (p) => {
      // A session started with a task URL as its first prompt counts to that task (before the append below, and
      // before focus.onPrompt, which returns early in unfocused windows).
      try { if (assignFromFirstPrompt(root, store, p)) sidebar.render(); } catch { /* never block prompt capture */ }
      // Every typed prompt, focused or not (e.g. typed on a phone): the headline counts it like Close day does.
      appendJsonl(path.join(dayDir(root, localDate(new Date(p.ts))), 'prompts.jsonl'), { ts: p.ts, session: p.session, cwd: p.cwd, text: p.text.slice(0, 140), ...(p.title ? { title: p.title } : {}) });
      focus.onPrompt(p);
    }),
  );
  focus.onChange(() => (sidebar.render(), statusBar?.refresh()));

  ctx.subscriptions.push(
    vscode.commands.registerCommand('worklog.setTimesheetKey', async () => {
      const v = await vscode.window.showInputBox({ prompt: 'Everhour API token (Everhour → My Profile → API Token)', password: true, ignoreFocusOut: true });
      if (v) {
        await ctx.secrets.store(TIMESHEET_KEY, v.trim());
        vscode.window.showInformationMessage('Everhour API key saved.');
      }
    }),

    vscode.commands.registerCommand('worklog.setTrackerToken', async () => {
      if (await askTrackerToken(ctx.secrets)) await pollNow(true);
    }),

    vscode.commands.registerCommand('worklog.setup', () => runSetup(ctx)),

    vscode.commands.registerCommand('worklog.checkSetup', async () => {
      const cfg = config(localDate(), root);
      const out = await mcpList(cfg.claude.claudePath, cfg.claude.cwd);
      const problems: string[] = [];
      if (out.startsWith('ERROR')) problems.push(`Claude Code not found (${out}). Set worklog.claudePath.`);
      const srv = mcpServers(cfg.claude.mcp);
      for (const s of [srv.calendar, srv.issues]) if (!out.includes(s)) problems.push(`MCP server "${s}" not configured for ${cfg.claude.cwd}.`);
      if (!(await ctx.secrets.get(TIMESHEET_KEY))) problems.push('Everhour API key not set.');
      problems.push(...(await trackerProblems(ctx.secrets)));
      if (problems.length) vscode.window.showWarningMessage(`Just work setup: ${problems.join(' ')}`);
      else vscode.window.showInformationMessage('Just work setup OK.');
    }),

    vscode.commands.registerCommand('worklog.showTimeline', () => {
      try {
      const cfg = config(localDate(), root);
      const date = localDate();
      const events = readJsonl<TimerEvent>(dayDir(root, date), 'timer');
      const notAttending = notAttendingSet(events);
      const panel = vscode.window.createWebviewPanel('worklog.timeline', `Just work timeline · ${dayName(date)}`, vscode.ViewColumn.Active, {});
      const body = renderTimeline({
        meetings: (readMeetings(root, date) ?? []).map((m) => (notAttending.has(m.id) ? { ...m, attended: false } : m)),
        heartbeats: readJsonl<Heartbeat>(dayDir(root, date), 'heartbeats-'),
        prompts: readPrompts(cfg.claudeProjectsDir, date),
        intervals: intervals(events, new Date().toISOString()).map((iv) => ({ from: iv.from, to: iv.to, title: iv.task.title, source: iv.source })),
        personalPathPatterns: cfg.personalPathPatterns,
        idleMinutes: cfg.idleMinutes,
      });
      panel.webview.html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
<style>body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:12px}${TIMELINE_CSS}</style></head>
<body><h2>${dayName(date)}</h2>${body}</body></html>`;
      } catch (e: any) {
        vscode.window.showErrorMessage(`Just work: timeline failed — ${e.message}`);
      }
    }),

    vscode.commands.registerCommand('worklog.help', () => openHelp()),

    vscode.commands.registerCommand('worklog.skipDay', async (date?: string) => {
      date ??= await vscode.window.showInputBox({ prompt: 'Day that was not a work day (YYYY-MM-DD)', validateInput: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? undefined : 'YYYY-MM-DD') });
      if (!date) return;
      skipDay(root, date);
      sidebar.invalidatePending();
      vscode.window.showInformationMessage(`Just work: ${dayLabel(date)} marked as not a work day — nothing will be pushed.`);
      sidebar.render();
    }),

    vscode.commands.registerCommand('worklog.closeDay', async (given?: string) => {
      const date =
        given ??
        (await vscode.window.showInputBox({ prompt: 'Day to close (YYYY-MM-DD)', value: localDate(), validateInput: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? undefined : 'YYYY-MM-DD') }));
      if (!date) return;
      // Pushed parts of a day are sealed; a later Close day of the same date reviews only what came after.
      retireLegacyProposal(root, date);
      const cutoff = readRounds(root, date).at(-1)?.cutoff;
      // Closing today ends the hand timer: the day is being settled.
      if (date === localDate() && store.get().status !== 'idle') store.dispatch({ type: 'stop', at: new Date().toISOString() });
      if (cutoff) {
        const wc = config(date, root);
        const open = todayTotals(root, wc.personalPathPatterns, wc.idleMinutes, date === localDate() ? new Date() : new Date(`${date}T23:59:59`)).totalMinutes;
        if (open < 1)
          return void vscode.window.showInformationMessage(
            `Just work: nothing new since ${new Date(cutoff).toTimeString().slice(0, 5)} on ${dayLabel(date)}. The pushed part is final — corrections go directly into Everhour.`,
          );
      }
      const cfg = config(date, root);
      const access = await trackerAccess(ctx.secrets);
      if (access) cfg.tracker = access;
      // The open round's saved review is reopened with all edits; Claude runs again only on Recalculate.
      const fresh = async () => {
        sidebar.setBusy(`Closing ${dayLabel(date)}`, 'Starting…');
        cfg.onStep = (step) => sidebar.setBusy(`Closing ${dayLabel(date)}`, step);
        try {
          const proposal = await vscode.window.withProgress(
            { location: vscode.ProgressLocation.Notification, title: `Just work: closing ${dayLabel(date)}…` },
            () => proposeDay(cfg),
          );
          writeIssues(root, proposal.issues);
          writeMeetings(root, date, proposal.meetings);
          return proposal;
        } finally {
          sidebar.setBusy(undefined);
        }
      };
      try {
        if (presplits.has(date)) {
          sidebar.setBusy(`Closing ${dayLabel(date)}`, 'Finishing the split started in the background…');
          await presplits.get(date);
          sidebar.setBusy(undefined);
        }
        const saved = readJson<DayProposal & { presplitEvents?: number; savedAt?: string }>(path.join(dayDir(root, date), 'proposal.json'));
        const stale =
          saved &&
          ((saved.presplitEvents !== undefined && !saved.savedAt && saved.presplitEvents !== timerEventCount(date)) ||
            // A review whose split failed and that holds nothing but entered time: nothing to keep, split again.
            (saved.splitFailed && saved.entries.every((x) => x.kind === 'manual')) ||
            !saved.issues.length);
        const current = saved && !stale && (saved.since ?? undefined) === cutoff ? saved : undefined;
        new ReviewPanel(current ?? (await fresh()), cfg, root, () => ctx.secrets.get(TIMESHEET_KEY), fresh, () =>
          store.get().status === 'running' ? (store.get().task?.title ?? 'the timer') : undefined,
          () => (sidebar.invalidatePending(), sidebar.render(), statusBar?.refresh()),
        );
      } catch (e: any) {
        vscode.window.showErrorMessage(`Just work: ${e.message}`);
      }
    }),
  );
  void offerSetup(ctx);
}

export function deactivate() {}
