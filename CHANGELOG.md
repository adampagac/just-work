# Changelog

All notable changes. Versions follow the `version` in package.json.

## 2.0.0 — first public release

Before 2.0.0, Just work was developed and used inside one team under the name Worklog; that history is not public.

- **Tracking without timers:** agent sessions and editing are recorded on their own; only the one in focus counts. A typed prompt counts as its writing time, also from your phone. Editor time is split by what is open, and reviewing a session's output counts to that session.
- **Timer for work away from the editor:** ⌃⌥W starts or switches it, recent tasks first; also from a terminal (`npm run timer`).
- **Meetings and calls:** from your calendar through the agent's MCP server; a calendar block with nobody else invited is focus time. On macOS, Teams, Slack and browser calls are detected and keep a meeting counting past its calendar end.
- **Close the day:** the agent splits the day across your tasks (about 30 s). Review, cross out, change task, summary or duration, then push the hours to the timesheet with a short progress comment on each task, or close without pushing. A push is final; a later close adds only the time since.
- **Sessions find their task:** an agent session whose first prompt starts with a task's (or merge request's) URL counts to that task, whatever tool started it. Tasks are not listed in the panel; the task picker, ✎ and Close the day use your tracker's tasks, with epic colours.
- **Setup and checks:** *Just work: Set up* finds the agent CLI, checks the MCP servers and signs in to the tracker and the timesheet; *Just work: Check setup* lists what is missing.
- **Built to be rewired:** MCP server names are settings (`worklog.mcp.calendarServer`, `worklog.mcp.issueServer`); every integration module is marked `INTEGRATION BOUNDARY` / `INTEGRATION`; [AGENTS.md](AGENTS.md) explains how to swap the agent, calendar, issue tracker and timesheet. Setting and command ids keep the `worklog.` prefix.
- **Privacy:** data stays in VS Code's local storage, raw data is deleted after 30 days, tokens are kept in the system keychain, no telemetry.
- MIT license; README, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT.
