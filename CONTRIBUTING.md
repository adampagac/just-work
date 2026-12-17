# Contributing

Just work is a **reference implementation**. The main way to use it is to fork it and let your coding agent connect
your own tools ([AGENTS.md](AGENTS.md)). Contributions back are welcome when they help every fork.

## What fits upstream

- Bug fixes in the core: tracking, the day model, the review, the panel.
- Making an integration easier to swap: a setting instead of a constant, a clearer boundary, a better comment or test.
- Platform support (calls, notifications) behind the existing interfaces.
- Documentation, especially [AGENTS.md](AGENTS.md) recipes that worked for you.

## What stays in your fork

- A second implementation of an integration (Jira, Toggl, Outlook…): keep it in your fork and tell us about it in an
  issue — we link good forks from the README.
- Changes that only fit one team's process.

## How

1. Open an issue first for anything bigger than a small fix, so we can agree on the approach.
2. Branch from `main`, keep the change focused, follow the existing style (TypeScript, no runtime dependencies).
3. Add or update tests in `test/` and run `npm test`, `npm run typecheck`, `npm run build`.
4. Explain *why* in the pull request; screenshots for UI changes.
5. Never include personal data, real calendar entries, real issue titles or tokens in code, tests or screenshots —
   use neutral examples (`acme/portal#12`).

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).

## Code of conduct

Be kind and specific. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
