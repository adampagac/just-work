# Security

Just work handles access tokens (issue tracker, timesheet) and records what you work on. Please report security
problems privately, not in a public issue.

## Reporting

Use the repository's **Security → Report a vulnerability** (private vulnerability reporting). Describe what you found,
how to reproduce it and the impact. You will get an answer within a few working days.

## What we consider security issues

- Tokens or keys leaving `SecretStorage` / the configured environment variable, or appearing in logs or files.
- Recorded data (prompts, file paths, calendar entries) leaving the machine other than as documented in the README
  (issue tracker, timesheet, agent — approved content only).
- Personal folders (`worklog.personalPathPatterns`) or personal calendars being reported.
- Command injection through task titles, calendar entries or settings (agent CLI, terminals, `osascript`).

## Supported versions

Only the latest release receives fixes. Forks are maintained by their owners.
