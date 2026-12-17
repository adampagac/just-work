/**
 * INTEGRATION BOUNDARY — call detection (macOS only: reads power assertions held by Teams, browsers and Slack).
 * On other platforms readCalls() reports no call and the meeting simply ends at its calendar end.
 * To support another OS or app, return the same CallState from that platform's signal. See AGENTS.md.
 */
import { execFile } from 'child_process';
import { Meeting } from '../types';

export interface CallState {
  teams: boolean;
  browser: boolean;
  slack: boolean;
  /** How long the oldest call assertion has been held (its age in the listing): the call began that long ago. */
  ageSec?: number;
}

const BROWSERS = /^(Google Chrome|Microsoft Edge|Arc|Brave Browser|Brave|Safari|com\.apple\.WebKit.*)$/;

/**
 * Which calls macOS power assertions show (`pmset -g assertions`):
 * a Teams call holds "Microsoft Teams Call in progress"; a browser call (Google Meet in Chrome) holds
 * "WebRTC has active PeerConnections". Both disappear within seconds of hanging up. No permission needed.
 * A Slack huddle or call holds the same WebRTC assertion under the owner "Slack" ().
 */
export function parseAssertions(text: string): CallState {
  const state: CallState = { teams: false, browser: false, slack: false };
  for (const line of text.split('\n')) {
    const m = /pid \d+\(([^)]*)\):.*named: "([^"]*)"/.exec(line);
    if (!m) continue;
    const [, owner, name] = m;
    const teams = /^(MSTeams|Microsoft Teams)$/.test(owner) && /Call in progress/i.test(name);
    const browser = BROWSERS.test(owner) && /WebRTC has active PeerConnections/i.test(name);
    const slack = /^Slack$/.test(owner) && /WebRTC has active PeerConnections/i.test(name);
    if (!teams && !browser && !slack) continue;
    state.teams ||= teams;
    state.browser ||= browser;
    state.slack ||= slack;
    const age = /\] (\d+):(\d\d):(\d\d) /.exec(line);
    if (age) state.ageSec = Math.max(state.ageSec ?? 0, Number(age[1]) * 3600 + Number(age[2]) * 60 + Number(age[3]));
  }
  return state;
}

/** One check: ~10 ms, ~6 MB for that moment. Any failure (not macOS, timeout) means "no call". */
export function readCalls(): Promise<CallState> {
  return new Promise((resolve) => {
    if (process.platform !== 'darwin') return resolve({ teams: false, browser: false, slack: false });
    execFile('pmset', ['-g', 'assertions'], { timeout: 5000 }, (err, out) => resolve(err ? { teams: false, browser: false, slack: false } : parseAssertions(String(out))));
  });
}

/**
 * The calendar meeting a call belongs to: attended, not personal, and now within its slot or up to 5 minutes before it
 * starts. Several: the one with more attendees (same rule as the consolidation), then the later start.
 */
export function pairMeeting(meetings: Meeting[], nowMs: number): Meeting | undefined {
  return meetings
    .filter((m) => m.attended && !m.personal)
    .filter((m) => new Date(m.start).getTime() - 5 * 60_000 <= nowMs && nowMs <= new Date(m.end).getTime())
    .sort((a, b) => (b.attendees?.length ?? 0) - (a.attendees?.length ?? 0) || b.start.localeCompare(a.start))[0];
}

/** Call intervals from the day's call events (an open call runs until `end`). */
export function callIntervals(events: { ts: string; type: string; on?: boolean }[], end: string): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  let open: string | undefined;
  for (const e of [...events].filter((x) => x.type === 'call').sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.on && !open) open = e.ts;
    else if (!e.on && open) {
      out.push({ from: open, to: e.ts });
      open = undefined;
    }
  }
  if (open && end > open) out.push({ from: open, to: end });
  return out;
}
