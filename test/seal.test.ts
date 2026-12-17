import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { readTimerDay } from '../src/day/close';
import { consolidate } from '../src/day/consolidate';
import { pendingDays } from '../src/day/pending';
import { cleanOldData } from '../src/day/retention';
import { notYetCommented, readRounds, recordRound, retireLegacyProposal, sealedUntil, sealMinute } from '../src/day/rounds';
import { writeJson } from '../src/store';
import { localDate } from '../src/time';
import { TimerEvent } from '../src/timer/log';
import { TimerStore } from '../src/timer/store';
import { SidebarProvider } from '../src/ui/sidebar';

const D = '2026-10-23';
const t = (h: number, m: number) => new Date(2026, 9, 23, h, m).toISOString();
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-seal-'));
const issue = (iid: number) => ({ id: iid, iid, project: 'g/p', title: `t-${iid}` });
const base = { discards: [], focus: [], heartbeats: [], meetings: [], assigns: {}, personalPathPatterns: [], idleMinutes: 10 };

describe('sealing: only time after the last push counts', () => {
  it('excludes minutes before the cutoff, counts after, splits a timer crossing it', () => {
    const c = consolidate({
      ...base,
      prompts: [{ ts: t(9, 0), session: 's1', cwd: '/w', text: 'morning' }],
      hand: [{ from: t(10, 50), to: t(11, 30), task: { ref: 'g/p#1', title: 't-1', issue: issue(1) }, source: 'manual' }],
      sinceMinute: sealMinute(D, t(11, 0)),
    });
    expect(c.units.find((u) => u.key === 'session:s1')).toBeUndefined();
    expect(c.units.find((u) => u.key === 'hand:g/p#1')?.minutes).toBe(30);
    expect(c.totalMinutes).toBe(30);
  });

  it('entered time counts when entered after the push (even for earlier hours), not before, not twice', () => {
    const events: TimerEvent[] = [
      { ts: t(10, 0), type: 'manual', issue: issue(1), minutes: 30, note: 'before the push' },
      { ts: t(17, 0), type: 'manual', issue: issue(2), minutes: 45, note: 'forgot the morning call' },
      { ts: t(17, 5), type: 'manual', issue: issue(3), minutes: 15, note: 'added in the pushed review' },
      { ts: t(10, 30), type: 'prep', meetingId: 'm', meetingTitle: 'x', minutes: 15 },
      { ts: t(17, 10), type: 'prep', meetingId: 'm', meetingTitle: 'x', minutes: 30 },
    ];
    const day = readTimerDay(events, D, { since: t(16, 42), pushedManual: new Set([`manual:${t(17, 5)}`]) });
    expect(day.manual.map((e) => e.issue.iid)).toEqual([2]);
    expect(day.preps.map((p) => p.minutes)).toEqual([30]);
  });

  it('sealMinute: same day → minute of the cutoff; a later day seals everything; none → open', () => {
    expect(sealMinute(D, t(16, 42))).toBe(16 * 60 + 42);
    expect(sealMinute(D, new Date(2026, 9, 24, 8, 0).toISOString())).toBe(1440);
    expect(sealMinute(D, undefined)).toBe(0);
  });
});

describe('push rounds', () => {
  it('reads a pre-0.8.0 pushed.json as round 1, appends later rounds, dedupes comments, files reviews', () => {
    const root = tmp();
    const dir = path.join(root, 'days', D);
    writeJson(path.join(dir, 'pushed.json'), {
      at: t(16, 42),
      notes: '[{"project":"g/p","iid":559,"ok":true,"error":null},{"project":"g/p","iid":3,"ok":false}]',
    });
    writeJson(path.join(dir, 'proposal.json'), {
      entries: [{ key: 'a', issue: issue(559), minutes: 60, confidence: 'high', kind: 'work', reason: '', summary: '' }],
    });
    retireLegacyProposal(root, D);
    expect(fs.existsSync(path.join(dir, 'proposal-round-1.json'))).toBe(true);
    const r1 = readRounds(root, D);
    expect(r1).toHaveLength(1);
    expect(r1[0]).toMatchObject({ cutoff: t(16, 42), commented: ['g/p#559'], minutesByIssue: { '559': 60 } });
    expect(notYetCommented(['g/p#559', 'g/p#3'], r1)).toEqual(['g/p#3']);

    writeJson(path.join(dir, 'proposal.json'), { since: t(16, 42), entries: [] });
    recordRound(root, D, { at: t(20, 0), cutoff: t(19, 58), minutesByIssue: { '3': 30 }, commented: ['g/p#3'], manualIds: [] });
    expect(readRounds(root, D)).toHaveLength(2);
    expect(sealedUntil(root, D)).toBe(t(19, 58));
    expect(fs.existsSync(path.join(dir, 'proposal-round-2.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'proposal.json'))).toBe(false);
  });

  it('a pushed earlier day with work after its push is pending "since"; a fully pushed one is quiet', () => {
    const root = tmp();
    const day = (date: string, from: [number, number], to: [number, number], pushedAt?: string) => {
      const dir = path.join(root, 'days', date);
      fs.mkdirSync(dir, { recursive: true });
      const [y, mo, d] = date.split('-').map(Number);
      const at = (h: number, m: number) => new Date(y, mo - 1, d, h, m).toISOString();
      const A = { ref: 'g/p#1', title: 'A' };
      fs.writeFileSync(
        path.join(dir, 'timer.jsonl'),
        [{ ts: at(...from), type: 'start', task: A, source: 'manual' }, { ts: at(...to), type: 'stop' }].map((e) => JSON.stringify(e)).join('\n') + '\n',
      );
      if (pushedAt) writeJson(path.join(dir, 'pushed.json'), { at: pushedAt });
    };
    day('2026-10-21', [9, 0], [20, 0], new Date(2026, 9, 21, 17, 0).toISOString()); // 3 h after the push
    day('2026-10-22', [9, 0], [12, 0], new Date(2026, 9, 22, 18, 0).toISOString()); // nothing after
    const p = pendingDays(root, [], 10, '2026-10-23');
    expect(p.map((x) => [x.date, x.minutes, !!x.since])).toEqual([['2026-10-21', 180, true]]);
  });
});

describe('retention', () => {
  it('deletes only raw data older than the limit, never learning or caches', () => {
    const root = tmp();
    for (const d of ['2026-09-01', '2026-09-23', '2026-09-24', '2026-10-23']) fs.mkdirSync(path.join(root, 'days', d), { recursive: true });
    for (const f of ['meetings-2026-09-01.json', 'calendar-meta-2026-09-01.json', 'calendar-problem-2026-09-01.json', 'meetings-2026-10-23.json']) fs.writeFileSync(path.join(root, f), '{}');
    const keep = ['precedents.jsonl', 'recent.json', 'mr-links.json', 'mr-suggestions.json', 'tasks.json', 'issues.json', 'project-issues.json', 'timer.json'];
    for (const f of keep) fs.writeFileSync(path.join(root, f), '{}');
    const gone = cleanOldData(root, 30, '2026-10-23');
    expect(gone.sort()).toEqual(['calendar-meta-2026-09-01.json', 'calendar-problem-2026-09-01.json', 'days/2026-09-01', 'meetings-2026-09-01.json']);
    expect(fs.readdirSync(path.join(root, 'days')).sort()).toEqual(['2026-09-23', '2026-09-24', '2026-10-23']);
    for (const f of keep) expect(fs.existsSync(path.join(root, f))).toBe(true);
    expect(cleanOldData(root, 0, '2026-10-23')).toEqual([]);
  });
});

describe('sidebar on a pushed day', () => {
  it('shows one read-only "Pushed to Everhour" row and only the time after the push', async () => {
    const root = tmp();
    const now = new Date();
    const at = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000).toISOString();
    const store = new TimerStore(root);
    store.dispatch({ type: 'start', at: at(240), task: { ref: 'g/p#7', title: 'Sealed morning task', issue: issue(7) }, source: 'manual' });
    store.dispatch({ type: 'stop', at: at(180) });
    store.dispatch({ type: 'start', at: at(30), task: { ref: 'g/p#8', title: 'Evening task', issue: issue(8) }, source: 'manual' });
    const dir = path.join(root, 'days', localDate());
    writeJson(path.join(dir, 'pushed.json'), { at: at(60) });
    writeJson(path.join(dir, 'proposal-round-1.json'), {
      entries: [{ key: 'a', issue: issue(7), minutes: 60, confidence: 'high', kind: 'work', reason: '', summary: '' }],
    });
    const deps = { root, store, claude: () => ({ claudePath: 'claude', cwd: root }), projects: () => [], fallbackRefs: () => [] } as any;
    const sidebar = new SidebarProvider(store, deps, async () => true, { meetings: async () => {} });
    const view: any = { visible: true, webview: { options: {}, html: '', onDidReceiveMessage: () => ({}) }, onDidChangeVisibility: () => ({}) };
    sidebar.resolveWebviewView(view);
    await sidebar.render();
    store.dispose();
    const html: string = view.webview.html;
    expect(html).toContain('✓ Pushed to Everhour');
    expect(html).toContain('already pushed');
    expect(html).toContain('Evening task');
    expect(html).not.toContain('Sealed morning task');
    const sealedRow = html.slice(html.indexOf('entry sealed'), html.indexOf('</div></div>', html.indexOf('entry sealed')));
    expect(sealedRow).not.toContain('data-toggle');
    expect(sealedRow).not.toContain('✎');
  });
});

describe('Close without pushing', () => {
  it('seals the day like a push, so it is no longer pending, and is labelled as not pushed', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { recordRound, readRounds, sealKind } = await import('../src/day/rounds');
    const { pendingDays } = await import('../src/day/pending');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-local-'));
    const dir = path.join(root, 'days', '2026-10-26');
    fs.mkdirSync(dir, { recursive: true });
    const A = { ref: 'g/p#1', title: 'A' };
    fs.writeFileSync(
      path.join(dir, 'timer.jsonl'),
      [{ ts: '2026-10-26T08:00:00.000Z', type: 'start', task: A, source: 'manual' }, { ts: '2026-10-26T10:00:00.000Z', type: 'stop' }].map((e) => JSON.stringify(e)).join('\n') + '\n',
    );
    expect(pendingDays(root, [], 5, '2026-10-27').map((d) => d.date)).toEqual(['2026-10-26']);
    recordRound(root, '2026-10-26', { at: '2026-10-26T18:00:00.000Z', cutoff: '2026-10-26T18:00:00.000Z', minutesByIssue: { '1': 120 }, commented: [], manualIds: [], local: true });
    expect(pendingDays(root, [], 5, '2026-10-27')).toEqual([]);
    expect(sealKind(readRounds(root, '2026-10-26'))).toBe('local');
  });
});
