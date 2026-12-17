import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { consolidate } from '../src/day/consolidate';
import { readTimerDay } from '../src/day/close';
import { activeView, activeViewName, siteOf, viewTitle } from '../src/focus/tracker';
import { TimerEvent } from '../src/timer/log';
import { Heartbeat } from '../src/types';
import { renderTimeline } from '../src/ui/timeline';

// 1.12.2: time in the Mail viewer / integrated browser was invisible; a closed lid (Mac awake)
// showed as focus in the timeline while the totals rightly ignored it; "+30" next to "+15 prep" was unclear.

const day = '2026-11-17';
const at = (h: number, m: number) => new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`).toISOString();
const beats = (fromH: number, minutes: number, active: (i: number) => boolean): Heartbeat[] =>
  Array.from({ length: minutes }, (_, i) => ({
    ts: at(fromH, 0).replace(/T.*/, '') + new Date(new Date(at(fromH, 0)).getTime() + i * 60_000).toISOString().slice(10),
    window: 'w',
    workspace: 'shop',
    focused: true,
    active: active(i),
  }) as Heartbeat);
const focusMinutes = (html: string) =>
  [...html.matchAll(/title="shop (\d+) min"/g)].reduce((a, m) => a + Number(m[1]), 0);
const timeline = (heartbeats: Heartbeat[]) =>
  renderTimeline({ meetings: [], heartbeats, prompts: [], intervals: [], personalPathPatterns: [], idleMinutes: 5 });

describe('timeline focus uses the same idle rule as the totals', () => {
  it('a focused window nobody uses (lid closed, Mac awake) stops counting after idleMinutes', () => {
    // 17:00 one active minute, then 119 focused-but-inactive minutes.
    const html = timeline(beats(17, 120, (i) => i === 0));
    expect(focusMinutes(html)).toBeLessThanOrEqual(6); // the active minute + 5 idle minutes
    expect(focusMinutes(html)).toBeGreaterThan(0);
  });
  it('control: the same span with activity every minute is drawn in full', () => {
    expect(focusMinutes(timeline(beats(17, 120, () => true)))).toBe(120);
  });
});

describe('activeViewName', () => {
  const tab = (input: unknown, label = 'x') => ({ input, label }) as unknown as vscode.Tab;
  it('the Mail Panel thread viewer is Mail', () => {
    expect(activeViewName(tab(new (vscode as any).TabInputWebview('mainThreadWebview-mailPanel.thread'), 'Re: Invoice'))).toBe('Mail');
  });
  it('an unknown tab (the integrated browser) is Browser', () => {
    expect(activeViewName(tab(undefined, 'Gmail – Inbox'))).toBe('Browser');
  });
  it("VS Code's own views and other webviews are not", () => {
    expect(activeViewName(tab(undefined, 'Settings'))).toBeUndefined();
    expect(activeViewName(tab(undefined, 'Extension: Claude Code'))).toBeUndefined();
    expect(activeViewName(tab(new (vscode as any).TabInputWebview('mainThreadWebview-markdown.preview')))).toBeUndefined();
    expect(activeViewName(tab(new (vscode as any).TabInputText({}), 'a.ts'))).toBeUndefined();
  });
});

describe('browser and mail units are per page / per mail', () => {
  const tab = (input: unknown, label: string) => ({ input, label }) as unknown as vscode.Tab;
  it('the unit title carries the page title or the mail subject', () => {
    expect(viewTitle(activeView(tab(undefined, 't-142 Review: checkout draft · GitLab'))!)).toBe('Browser · GitLab');
    expect(viewTitle(activeView(tab(new (vscode as any).TabInputWebview('mainThreadWebview-mailPanel.thread'), 'Re: Service agreement'))!)).toBe('Mail · Re: Service agreement');
  });
  it('quotes and angle brackets are dropped, long titles cut at 60', () => {
    const t = viewTitle({ name: 'Mail', label: `"<b>x</b>" ${'y'.repeat(100)}` });
    expect(t).not.toMatch(/["<>]/);
    expect(t.length).toBeLessThanOrEqual('Browser · '.length + 60);
  });
});

describe('browser units are per site', () => {
  it('pages of one site share a unit, a different site starts a new one', () => {
    const gitlab = [
      't-142 — Review: checkout draft (#42) · Work items · shop / docs · GitLab',
      'Merge requests · portal / docs · GitLab',
      'Pipeline #4521 · docs · GitLab',
    ].map(siteOf);
    expect(new Set(gitlab)).toEqual(new Set(['GitLab']));
    expect(siteOf('Inbox (12) - me@acme.example - Acme Mail')).toBe('Acme Mail');
    expect(siteOf('Boîte de réception (3) - someone@example.com - Gmail')).toBe('Gmail');
    expect(siteOf('Slack | team-checkpoints | Acme')).toBe('Slack'); // site name first
    expect(siteOf('Chat | Microsoft Teams')).toBe('Microsoft Teams');
    expect(siteOf('[ACME-12] Editor review comments - Jira')).toBe('Jira');
    expect(siteOf('Contract draft - Google Docs')).toBe('Google Docs');
    expect(siteOf('Claude')).toBe('Claude');
  });
  it('an address as title (loading page, local server) gives its host', () => {
    expect(siteOf('https://www.example.org/docs/guide/2019/95/')).toBe('example.org');
    expect(siteOf('localhost:3000/editor')).toBe('localhost:3000');
  });
  it('control: two unrelated sites do not merge', () => {
    expect(siteOf('Some page - Example Portal')).not.toBe(siteOf('Other page - Another Portal'));
  });
});

describe('−15 prep cancels a prep everywhere the day log is read', () => {
  const prep = (ts: string, minutes: number): TimerEvent => ({ ts, type: 'prep', meetingId: 'm1', meetingTitle: 'Status Shop', minutes });
  it('a cancelled prep no longer counts; a 30-minute one comes back as 15', () => {
    const events: TimerEvent[] = [
      prep(at(9, 0), 15),
      prep(at(9, 5), 30),
      { ts: at(9, 6), type: 'prep-cancel', id: `prep:${at(9, 5)}` },
      prep(new Date(new Date(at(9, 6)).getTime() + 1).toISOString(), 15),
    ];
    const preps = readTimerDay(events, day, { end: at(23, 0) }).preps;
    expect(preps.map((p) => p.minutes)).toEqual([15, 15]);
    expect(preps.some((p) => p.id === `prep:${at(9, 5)}`)).toBe(false);
  });
  it('control: without the cancel event both preps count', () => {
    const preps = readTimerDay([prep(at(9, 0), 15), prep(at(9, 5), 30)], day, { end: at(23, 0) }).preps;
    expect(preps.map((p) => p.minutes)).toEqual([15, 30]);
  });
});

describe('meetings vs Claude sessions (avoid double counting only)', () => {
  const mt = { id: 'm1', start: at(14, 45), end: at(15, 15), summary: 'Platform', attendees: ['a@x'], personal: false, attended: true } as any;
  const base = { discards: [], heartbeats: [], assigns: {}, personalPathPatterns: [], idleMinutes: 5, hand: [], meetings: [mt] };
  const focus = [{ key: 'session:s1', title: 'domain-model', cwd: '/w', from: at(14, 50), to: at(15, 10) }];
  it('a session merely in focus during the meeting gives its minutes to the meeting', () => {
    const c = consolidate({ ...base, focus, prompts: [] } as any);
    expect(c.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(30);
    expect(c.units.find((u) => u.key === 'session:s1')).toBeUndefined();
    expect(c.overlaps).toEqual([]);
  });
  it('a typed prompt during the meeting still shares its minutes (an overlap for the split)', () => {
    const prompts = [{ ts: at(15, 0), session: 's1', cwd: '/w', text: 'fix it' }];
    const c = consolidate({ ...base, focus, prompts } as any);
    expect(c.overlaps).toEqual([{ meetingId: 'm1', unit: 'session:s1', minutes: 3 }]);
    expect(c.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(27);
  });
  it('a call overlapping the slot extends the meeting past its end', () => {
    const c = consolidate({ ...base, focus, prompts: [], calls: [{ from: at(14, 47), to: at(15, 39) }] } as any);
    expect(c.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(54); // 14:45–15:39
  });
  it('control: without the meeting the session keeps its focus minutes', () => {
    const c = consolidate({ ...base, meetings: [], focus, prompts: [] } as any);
    expect(c.units.find((u) => u.key === 'session:s1')?.minutes).toBe(20);
  });
});
