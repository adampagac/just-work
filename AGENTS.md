# AGENTS.md — rewiring Just work for your stack

This file is for coding agents (and the people steering them). Just work is a reference implementation: the core —
tracking, the day model, the review — stays; the integrations around it are meant to be replaced. Every integration
point in the code starts with a comment `INTEGRATION BOUNDARY` (the entry module) or `INTEGRATION` (a helper of it).
Find them all with:

```sh
grep -rn "INTEGRATION" src
```

## Ground rules

1. **Change integrations, not the core.** The day model (`src/day/*`), the review (`src/review/*`), tracking
   (`src/focus/*`, `src/timer/*`, `src/auto/*`) and the panel (`src/ui/sidebar.ts`) should not need edits. If you find
   yourself changing them to fit a new service, map the service to the existing types instead. The exception is text:
   the review panel, the sidebar, help, setup and a few messages name the reference services, and those strings are
   expected to change. `grep -rni "everhour\|gitlab" src scripts package.json` lists them (case-insensitive, so it
   also finds identifiers such as `everhourMe` and setting ids); also check texts that assume the reference without
   naming it: `path#iid` and `t-NNN or issue number` in `package.json` descriptions, "merge requests" in
   `refreshMinutes`. Names in the core are neutral, so nothing there needs renaming: the
   tracker lives in `src/tracker/`, the timesheet in `src/push/timesheet.ts`, progress notes in `src/push/notes.ts`;
   the core passes the tracker's API access as `tracker` (`CloseConfig.tracker`, `TimerDeps.tracker`); commands and
   secrets are `worklog.setTrackerToken` / `worklog.trackerToken` and `worklog.setTimesheetKey` /
   `worklog.timesheetKey`. Keep the file names and the exports the core imports, replace what is inside; helpers
   only the reference uses (e.g. `everhourTaskId()`) may go. Tracker wiring the extension needs — the "Set tracker
   token" dialog and what Check setup reports — is in `src/tracker/token.ts` (`askTrackerToken()`,
   `trackerProblems()`), so `src/extension.ts` needs only text changes.
2. **Keep the data contracts.** `src/types.ts` (`Issue`, `Meeting`, `Prompt`, `Entry`, `Fallback`),
   `src/tracker/model.ts` (`TaskIssue`, `MergeRequest`) and `src/push/timesheet.ts` (`PushItem`, `PushResult`,
   `PushFailure`) are what the core consumes. A new integration produces or accepts exactly these shapes. Optional
   fields may stay empty when your service has no equivalent (e.g. `TaskIssue.iteration`, `priority`, `epic`).
   `PushResult.failed` lists `{ issueId, reason }` per item the timesheet did not take: the review keeps those minutes
   out of the sealed round by `issueId`, so a failed item must never be reported as added.
3. **Privacy stays as documented in README.md.** Data stays local; it leaves only to the tracker, the timesheet and
   the agent, and only what the person approved. No telemetry, no logging of tokens or prompt text, tokens only in
   VS Code `SecretStorage` (or an environment variable named in a setting).
4. **Keep the tests green and add one per integration you change:** `npm test`, `npm run typecheck`,
   `npm run build`. The test files in `test/` show how each part is exercised without VS Code (see
   `test/vscode-stub.ts`); `test/timesheet-http.test.ts` is the pattern for an HTTP integration without a network
   (stub global `fetch`, assert the requests and the per-item failures).
5. **Settings over constants.** A name the person chooses (server, project, account, URL) belongs in
   `package.json` → `contributes.configuration` under `worklog.*`, with the reference value as the default. Settings
   the core passes on are read in `src/extension.ts` → `config()`; a setting only one integration needs (a workspace
   id, a project mapping, a start time) is read inside that integration module with
   `vscode.workspace.getConfiguration('worklog')`, so the core signatures stay as they are. A fork may rename the
   reference settings freely; migrating old values matters only once people already use your fork.

## Integration map

| Integration | Entry module | Helpers | Reference | Used by |
|---|---|---|---|---|
| Agent (model calls) | `src/claude.ts` → `runClaude()` | – | Claude Code `claude -p --output-format json` | day split (`src/day/split.ts`), MCP fetches (`src/collect/remote.ts`), notes (`src/push/notes.ts`) |
| Agent sessions (signal) | `src/collect/transcripts.ts` → `readDay()` | `src/collect/promptWatch.ts`, `src/collect/writeIndex.ts`, `src/focus/sessionPid.ts` | `~/.claude/projects/**/*.jsonl`, `~/.claude/sessions/*.json` | day close, live session tracking |
| Task URL in the first prompt | `src/integrations/taskUrl.ts` (`TASK_URL_AT_START`, `urlKind()`) | used by `src/focus/promptTask.ts` | a session whose first prompt starts with a GitLab issue or MR URL | live session → task, with no integration with the tool that started the session |
| Task from a git branch | `src/integrations/branchTask.ts` | used by `src/auto/triggers.ts` | GitLab remotes, `t-123` numbers, an issue number in the branch | task suggestion when you switch branches |
| MCP server names | `src/integrations/mcp.ts` | – | `google-calendar`, `gitlab-rest` | everything the agent fetches or posts |
| Calendar | `src/collect/remote.ts` → `collectCalendar()` | `src/integrations/mcp.ts` | Google Calendar MCP (`list-calendars`, `list-events`) | morning meeting cache, day close |
| Issue tracker (agent side) | `src/collect/remote.ts` → `collectIssues()`, `src/push/notes.ts` → `postNotes()` | `src/integrations/mcp.ts` | GitLab MCP (`my_issues`, `list_issues`, `get_issue`, `create_issue_note`) | day close candidates **only when no GitLab token is set**, progress notes |
| Issue tracker (REST side) | `src/tracker/model.ts` | `poller.ts`, `projectIssues.ts`, `mrLinks.ts`, `token.ts`, `url.ts`, `src/collect/issues.ts`, `src/setup/setup.ts` → `gitlab()` | GitLab API v4 + personal access token (read only) | task picker, merge-request → task links, **day close candidates when a token is set**, setup (token check, project list) |
| Timesheet | `src/push/timesheet.ts` → `pushDay()` | `src/setup/setup.ts` (key check), `src/extension.ts` (`worklog.setTimesheetKey`) | Everhour REST API, task id `gl:<GitLab issue id>` | push from the review (`src/review/panel.ts`); the service is also named in texts of `review/panel.ts`, `ui/sidebar.ts`, `ui/help.ts`, `day/close.ts`, `setup/setup.ts`, `extension.ts`, `package.json` |
| Calls | `src/calls/detect.ts` → `readCalls()` | `src/calls/watch.ts` | macOS `pmset -g assertions` | meeting timer past the calendar end |
| Notifications | `src/ui/notify.ts` | – | VS Code + macOS `osascript` | timer changes |

## Swap the agent

Goal: another CLI agent (or an API) runs the day split and the MCP fetches, and/or its sessions are tracked.

1. **Model calls — `src/claude.ts`.** Keep `runClaude(prompt, opts): Promise<{ text, costUsd? }>`. Map the options:
   - `lean` — a pure reasoning call: no tools, no MCP, the given system prompt and model; run outside the workspace.
   - `fetch` — a data fetch: the person's MCP servers, a cheap model, a short system prompt.
   - `allowedTools` — the only tools the call may use. If your agent cannot restrict tools, say so in the prompt and
     keep the calls read-only except `postNotes()`.
   - No saved session: the extension's own calls must never appear as the person's work in the transcripts.
   - The answer must be the model's final text; `extractJson()` pulls the JSON out of it.
2. **Session signal — `src/collect/transcripts.ts` (+ helpers).** Produce the same outputs from your agent's logs:
   `Prompt[]` (typed prompts with timestamp, session id, working folder, optional session title) and `Write[]` (files
   written per session). If your agent keeps no logs, return empty lists: tracking then relies on editor focus,
   timers and meetings, and the day still closes.
3. **Settings and setup.** `worklog.claudePath`, `worklog.splitModel`, `worklog.fetchModel`,
   `worklog.claudeProjectsDir` keep their meaning (binary, models, logs folder). Update the texts of
   `src/setup/setup.ts` step 1–3 for your agent.
4. Tests: `test/transcripts.test.ts`, `test/prompt-task.test.ts`.

## Swap the calendar

Goal: Outlook / Microsoft 365, CalDAV or another calendar.

- **Same tools, other server name:** set `worklog.mcp.calendarServer`. Nothing else changes.
- **Other MCP server with other tools:** in `src/integrations/mcp.ts` → `calendarTools()` change the tool names; in
  `src/collect/remote.ts` → `calendarSteps()` change how the agent calls them (arguments, date range, time zone). Keep
  `CAL_SCHEMA` — it is the contract `parseMeetings()` reads (events with start/end in ISO with offset, summary,
  attendees, the account id).
- **No MCP (direct API):** replace the body of `collectCalendar()` with an HTTP call and return the same
  `{ account, selfEmail, meetings }`. Build meeting ids with `meetingKey(start, summary)`.
- Tests: `test/calendars-strikes.test.ts`, `test/calendar-due.test.ts`, `test/remote-work.test.ts`.

## Swap the issue tracker

Goal: Jira, GitHub Issues, Linear, Azure DevOps.

There are two halves; do both.

1. **Agent side (MCP).** `src/integrations/mcp.ts` → `issueTools()` (tool names) and the prompts in
   `src/collect/remote.ts` → `issueSteps()` (including its GitLab jmespath hint) and `src/push/notes.ts` →
   `postNotes()`. The day close uses this side only when no GitLab token is set. Keep `ISSUE_SCHEMA`
   (id, iid, project, title, assignees). Map your tracker: `id` = a stable global number, `iid` = the number within
   its container, `project` = the container path (e.g. Jira `ABC-123` → project `ABC`, iid `123`). `issueRef()`
   (`project#iid`) is the internal key the core stores and compares; what people see comes from
   `src/integrations/taskUrl.ts` → `taskNumber()` / `taskLabel()`, so a Jira fork shows `ABC-123` there.
2. **REST side (task picker, links, day close).** Replace the HTTP calls in `src/tracker/*` and keep `TaskIssue` /
   `MergeRequest`:
   - `poller.ts` — my open tasks with priority, iteration and a one-line summary (leave what your tracker lacks
     empty), and my open merge requests with the task each came from. The reference asks GitLab's `closes_issues` API
     first; trackers without one (GitHub REST has none; its GraphQL has `closingIssuesReferences`) fall back to
     `linkMr()`, which reads `Closes #N`, a `t-123` number or the branch;
   - `projectIssues.ts` — open issues of the configured projects;
   - `mrLinks.ts` — the person's earlier merge-request → task links; return none if not needed;
   - `src/integrations/taskUrl.ts` — the URL shape of an issue or merge request in your tracker, so a session that
     starts with it counts to the task (named groups `project`, `kind`, `n`, in any order, so `/browse/ABC-123`
     works), how a task's number is shown (`taskNumber()`, `taskLabel()`, also what pickers search by) and how a ref
     people write in settings becomes the internal key (`toIssueRef()`, e.g. `ABC-12` → `ABC#12` for
     `worklog.fallbackIssues`);
   - `src/integrations/branchTask.ts` — which task a git branch names (`projectFromRemote()`, `issueFromBranch()`),
     used to suggest the task when you switch branches;
   - `token.ts` — how the core reaches your tracker: `trackerAccess()` (the `{ base, token }` the core passes on;
     return undefined until everything it needs is set, e.g. a Jira site, and say why in `trackerProblems()`),
     `trackerToken()`, `trackerProjects()`, `askTrackerToken()`, `trackerProblems()`. `token` is an opaque string your own modules read, so a two-part login
     (Jira e-mail + API token) can be stored as you need it (e.g. `email:token`); `url.ts` — the web URL of an issue,
     with the base URL read from your setting (`trackerBase()`);
   - `src/collect/issues.ts` — candidate issues for the day close when a token is set (`src/day/close.ts` picks REST
     or MCP); keep the `{ issues, failed, total }` result so an outage is not read as "no tasks";
   - `src/setup/setup.ts` → `gitlab()` — token check and project list in setup steps 4–5 (ask for whatever your
     login needs: site, e-mail, token).
3. **Settings.** `worklog.gitlabUrl`, `worklog.gitlabProjects`, `worklog.gitlabTokenEnv` are the base URL, the
   containers and the token variable. Rename them for your tracker (see ground rule 5).
4. Tests that exercise the reference tracker and will need your data: `test/gitlab.test.ts`, `test/prompt-task.test.ts`,
   `test/timer.test.ts` (branch → task), `test/no-tasks.test.ts`, `test/mcp-servers.test.ts`;
   `test/quick-round.test.ts`, `test/seal.test.ts` and `test/push-progress.test.ts` check texts that name the
   reference services.
5. Scripts: `scripts/timer.ts` (finds a task by `#iid` or `t-123`) and `scripts/replay.ts` (builds tracker access)
   use the same modules; adjust their lookups and settings, and `scripts/screenshots.ts` demo data if you keep the
   README images.

## Swap the timesheet

Goal: Toggl, Clockify, Harvest, Jira worklogs, Tempo, a CSV export.

1. `src/push/timesheet.ts`: keep `pushDay(key, date, items)` and `PushResult` (`added`, `failed` as
   `{ issueId, reason }` per item — never drop a failed item, never report it as added). Replace `call()` and the two
   requests (who am I, add time). Extra inputs only your timesheet needs (workspace, project mapping, start time) come
   from settings read in this module (ground rule 5).
2. Map the task: Everhour finds GitLab issues as `gl:<id>` (`everhourTaskId()`). A timesheet that knows no tracker ids
   can use `PushItem.ref` (`project#iid`) and `PushItem.title` instead, e.g. as a tag or in the description. The review
   holds minutes per task, not clock times: lay entries end to end from a configurable start if the API needs times.
3. Key handling: `src/setup/setup.ts` (step 7 checks the key against the API) and the command
   `worklog.setTimesheetKey` in `src/extension.ts`. Keep the key in `SecretStorage`.
4. A CSV/file target needs no key: write the file in `pushDay()` and return `added = items.length`.
5. Texts: `grep -rni everhour src package.json` lists the strings and ids that name the service (review panel,
   sidebar, help, day close, command messages and the command title in `package.json`). Rename them; the logic around
   them stays.
6. Tests: `test/timesheet-http.test.ts` (the HTTP pattern), `test/push-progress.test.ts`, `test/seal.test.ts`.

## Other platforms

- **Calls** (`src/calls/detect.ts`): return the same `CallState` (`teams`, `browser`, `slack`, `ageSec`) from your
  platform's signal. Today non-macOS returns "no call", which is safe.
- **Notifications** (`src/ui/notify.ts`): the in-window notification works everywhere; replace `osascript` for a system
  notification elsewhere.
- **Date format** (`src/ui/locale.ts`): macOS region first, else the system default.

## Check your work

```sh
npm ci
npm test            # vitest, no VS Code needed
npm run typecheck
npm run build       # dist/extension.js
npm run package     # .vsix to install: code --install-extension <file>.vsix
```

Then in VS Code: *Just work: Check setup*, track a few minutes, *Close the day*, and push to a test task or project
before using it on real hours.
