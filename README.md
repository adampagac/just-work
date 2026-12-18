# Just work ✓

[![CI](https://github.com/adampagac/just-work/actions/workflows/ci.yml/badge.svg)](https://github.com/adampagac/just-work/actions/workflows/ci.yml) [![Release](https://img.shields.io/github/v/release/adampagac/just-work)](https://github.com/adampagac/just-work/releases) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Stop tracking time. Just work.** A VS Code extension that records where your working time goes — agent sessions, editing, your own timer, meetings and calls — and once a day lets your coding agent split it across your tasks. You review and approve once; the hours go to your timesheet with a short progress comment on each task.

Just work is a **reference implementation, not a product**. It is the setup one team uses every day. Your timesheet, issue tracker, calendar and agent are probably different: fork it, open it in your coding agent and let the agent rewire it. [AGENTS.md](AGENTS.md) is the guide for that.

| Part | Reference stack (what runs today) | Swappable |
|---|---|---|
| Editor | VS Code 1.90+ (macOS tested) | – |
| Agent | Claude Code (`claude -p`) + MCP | yes |
| Issue tracker | GitLab (REST API + MCP server) | yes |
| Calendar | Google Calendar (MCP server) | yes |
| Timesheet | Everhour (REST API) | yes |

| The panel: today's time | Close the day: the review before the push |
|---|---|
| <img src="media/screenshots/panel.png" alt="Just work panel with today's time, meetings and time entries" width="320"> | <img src="media/screenshots/review.png" alt="Review of a day split across tasks before pushing" width="520"> |

<sub>Demo data, rendered from the extension's own panel code (`npm run screenshots`).</sub>

## How a day works

1. **Just work.** Agent sessions and editing are tracked on their own; only the one in focus counts. A prompt you type, even from your phone, counts as its writing time.
2. **Away from the editor** — **⌃⌥W** (Ctrl+Alt+W) starts or switches a timer for reading or calls, with your recent tasks first. Set the task now or leave it for the evening.
3. **Meetings and calls** come from your calendar. On macOS a Teams, Slack or browser call is detected and paired with its meeting, and keeps counting past the calendar end while the call runs.
4. **Close the day** — the agent splits the day by task (about 30 seconds). Review, cross out, change, then push the hours to your timesheet, with a short progress comment on each task. A push is final; work again later and Close the day again adds only the time since the last push.

## Before you install (reference stack)

- VS Code 1.90 or newer (macOS is the tested platform; call detection and system notifications are macOS only).
- **Claude Code** installed and logged in (`claude` works in a terminal).
- Two **MCP servers** configured in Claude Code for the folder Just work runs the agent in (see [MCP servers](#mcp-servers-reference-stack) below).
- A **GitLab personal access token**. Just work itself only reads (`read_api` is enough for it); the progress comments at Close the day are posted by your agent's issue MCP server, whose token needs `api`. One token with `api` can serve both.
- Your own **Everhour API token**. Everhour must be connected to GitLab, so GitLab issues exist as Everhour tasks.

## MCP servers (reference stack)

Just work runs the agent in one folder (`worklog.claudeCwd`) and uses the MCP servers Claude Code has for that folder. Run the commands below **in that folder**; `--scope local` registers a server for that folder only. Other server names work too: set `worklog.mcp.calendarServer` / `worklog.mcp.issueServer`.

**Calendar — [`@cocal/google-calendar-mcp`](https://github.com/nspady/google-calendar-mcp), name `google-calendar`.** Tools used: `list-calendars`, `list-events`.

1. In Google Cloud, enable the Google Calendar API and create an OAuth client of type **Desktop app**; download its JSON. Add your account as a test user (in test mode Google expires the sign-in after 7 days; publish the app to avoid that).
2. Register the server:
   ```sh
   claude mcp add google-calendar --scope local \
     --env GOOGLE_OAUTH_CREDENTIALS=/path/to/gcp-oauth.keys.json \
     -- npx -y @cocal/google-calendar-mcp
   ```
3. Sign in once: `GOOGLE_OAUTH_CREDENTIALS=/path/to/gcp-oauth.keys.json npx -y @cocal/google-calendar-mcp auth`.

**Issue tracker — [`@zereight/mcp-gitlab`](https://github.com/zereight/gitlab-mcp), name `gitlab-rest`.** Tools used (all in its default tool set): `my_issues`, `list_issues`, `get_issue`, `create_issue_note`; calls use its `jmespath` parameter to keep answers small.

```sh
read -rs GITLAB_PERSONAL_ACCESS_TOKEN && export GITLAB_PERSONAL_ACCESS_TOKEN   # paste the token, no echo
claude mcp add gitlab-rest --scope local \
  --env GITLAB_PERSONAL_ACCESS_TOKEN="$GITLAB_PERSONAL_ACCESS_TOKEN" \
  --env GITLAB_API_URL=https://gitlab.com/api/v4 \
  -- npx -y @zereight/mcp-gitlab
```

This token needs the `api` scope, because the server posts the progress comments. For self-managed GitLab use your instance's `…/api/v4`. The same token can serve Just work's own REST calls (*Just work: Set up* step 4).

**Check:** `claude mcp list` in that folder shows both servers as connected; then *Just work: Check setup*. If the panel shows no meetings on a day that has some, check first that `google-calendar` is listed as connected.

## Install

1. Build or download `just-work-<version>.vsix` (from a release, or `npm ci && npm run package`).
2. `code --install-extension just-work-<version>.vsix`
3. Quit VS Code completely and start it again — every window loads the extension on its own.
4. Run **Just work: Set up** from the Command Palette (it is also offered on the first start). It finds the agent CLI, asks for the folder the agent runs in, checks the MCP servers, signs in to GitLab and Everhour, and lets you pick your projects, fallback tasks and personal folders. Every step can be skipped; run it again any time.

## Using it

- **▶ Start timer** (top card of the Just work panel) for work away from VS Code. A timer with a task wins over sessions.
- **Focus blocks:** a calendar event with nobody else invited is focus time, not a meeting. Events matching `worklog.personalCalendarPatterns` stay private.
- **Tasks are not listed in the panel** — your tracker or a task extension shows them. An agent session whose first prompt **starts with a task's URL** (or a merge request's, which counts to the MR's task) is counted to that task by itself; any tool that starts sessions that way works with Just work without further integration. Just work still loads your tasks for the picker, ✎ and Close the day.
- **Close without pushing** ends the day without sending anything; it stays local.
- The **?** icon in the panel opens the tips; the chart icon opens today's timeline.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `worklog.claudePath` | `claude` | Agent CLI binary (Set up finds it). |
| `worklog.claudeCwd` | first workspace folder | Folder the agent runs in; its MCP servers are used. |
| `worklog.mcp.calendarServer` | `google-calendar` | Name of your calendar MCP server. |
| `worklog.mcp.issueServer` | `gitlab-rest` | Name of your issue-tracker MCP server. |
| `worklog.splitModel` / `worklog.splitEffort` | `opus` / `low` | Model and effort for Close the day. |
| `worklog.fetchModel` | `haiku` | Model for calendar loads. |
| `worklog.expectedHours` | `8` | Hours you expect in a day (0 = hidden). |
| `worklog.callDetection` | `true` | macOS: notice Teams, Slack and browser calls every 60 s and pair them with the calendar. |
| `worklog.expectedCalendarAccount` | – | Calendar account the agent must see; protects against reading a private calendar. |
| `worklog.calendars` | `["primary"]` | Calendars whose events are meetings: ids or names. |
| `worklog.personalCalendarPatterns` | `^Personal` | Calendar titles that are personal. |
| `worklog.gitlabUrl` | `https://gitlab.com` | GitLab base URL. |
| `worklog.gitlabTokenEnv` | see package.json | Environment variable used for the GitLab token when none is saved. |
| `worklog.gitlabProjects` | – | Projects whose open issues can receive time. |
| `worklog.fallbackIssues` | – | Catch-all issues for time that fits no specific task, each with one sentence on what belongs there. |
| `worklog.personalPathPatterns` | – | Parts of folder paths that are personal and never reported. |
| `worklog.idleMinutes` | `5` | Reading time counted after your last input. |
| `worklog.promptMinutes` | `3` | Writing time a typed prompt stands for. |
| `worklog.refreshMinutes` | `10` | Refresh of meetings, tasks and merge requests (tasks and MRs feed the picker and Close the day). |
| `worklog.retentionDays` | `30` | Raw tracking data older than this is deleted (0 = keep). |
| `worklog.claudeProjectsDir` | `~/.claude/projects` | Agent transcripts folder. |

All settings, with descriptions, are in [package.json](package.json) → `contributes.configuration`.

## What works without the full stack

| Missing | What still works | What does not |
|---|---|---|
| Timesheet (Everhour) | tracking, timer, meetings, Close the day and the review | the push; use *Close without pushing* and copy the hours from the review |
| Issue tracker (GitLab) | tracking, timer, meetings, the timeline | Close the day: it needs at least one task and refuses without one |
| Calendar MCP server | everything else | meetings: the review says the calendar was unavailable; add them with *Enter time* |
| macOS | everything else | call detection and system notifications (other platforms: no call, in-window notifications) |

To get your own stack working, rewire it with your agent: [AGENTS.md](AGENTS.md). A timesheet that is a CSV file needs no API and about ten lines in `pushDay()`.

## Costs

Just work makes no paid calls of its own; every model call goes through your agent CLI. With a Claude subscription the calls count against its usage limits and cost nothing extra. With an API key they are billed. The agent reports what each call would cost at API prices: calendar load about $0.01 (small model, every 10 minutes while VS Code runs), Close the day about $0.15.

## Privacy

- Everything recorded stays on your machine in VS Code's local storage: window focus, session and prompt excerpts, timer entries.
- Raw tracking data (per-day focus, timer and calendar files) is deleted after 30 days (`worklog.retentionDays`). Kept longer, because later days need them: a small index of which agent session wrote which file (session id, title, first prompt, file paths) so work on older files can be linked to its session; the corrections Close the day learned from (meeting titles and the summaries you approved); and a log of calendar load errors.
- Tokens are kept in the operating system's keychain (VS Code SecretStorage).
- Data leaves your machine only to your issue tracker (reading tasks, posting your approved comments), your timesheet (your approved hours) and your agent (the day split and calendar loads). There is no telemetry.
- With Settings Sync on, the corrections Close the day learned from (including meeting titles and approved summaries) travel with your VS Code settings.

## Troubleshooting

- **Agent not found** — run *Just work: Set up*, or set `worklog.claudePath` to the absolute path (`which claude`).
- **Meetings from the wrong calendar** — `worklog.claudeCwd` points to a folder whose MCP servers use another account; pick the right folder and set `worklog.expectedCalendarAccount`.
- **Panel empty or old behaviour after an update** — quit VS Code completely and start it again.
- ***Just work: Check setup*** lists what is missing.

## Conventions

- **Task numbers:** a task title may start with `t-123`. A branch, merge-request title or description that contains `t-123` is linked to that task, and the timer command finds a task by it. Without the convention, `#iid` and `Closes #iid` still link.
- **Name and ids:** the extension is called Just work; setting and command ids keep the `worklog.` prefix from its first name, so existing setups keep working.
- **Not on the Marketplace, by design:** it is a reference implementation you fork and rewire, so it is installed from a `.vsix` (a release or your own build), not from the VS Code Marketplace.

## Timer from a terminal

From a clone: `npm ci`, then `npm run timer -- status | start t-123 | pause | resume | stop | note "text"`. Open VS Code windows follow within a second.

## Develop, fork, contribute

- `npm ci`, `npm test`, `npm run typecheck`, `npm run build`, `npm run package`, `npm run screenshots` (README images from the real panel code on demo data; needs Google Chrome).
- [AGENTS.md](AGENTS.md) — integration map and step-by-step guides for swapping the agent, tracker, calendar and timesheet.
- [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
