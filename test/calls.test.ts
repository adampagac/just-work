import { describe, expect, it } from 'vitest';
import { callIntervals, pairMeeting, parseAssertions } from '../src/calls/detect';
import { consolidate } from '../src/day/consolidate';
import { isFixed } from '../src/day/split';
import { Meeting } from '../src/types';

// Exact lines seen on 2026-10-26 during the test calls, and the no-call baseline.
const TEAMS = '   pid 673(MSTeams): [0x000a0f1c00019b5e] 00:00:21 PreventUserIdleDisplaySleep named: "Microsoft Teams Call in progress"  ';
const MEET = [
  '   pid 1502(Google Chrome): [0x000a0e9b00019b55] 00:00:40 PreventUserIdleDisplaySleep named: "Blink Wake Lock"  ',
  '   pid 1502(Google Chrome): [0x000a0e9c00019b56] 00:00:40 PreventUserIdleSystemSleep named: "Video Wake Lock"  ',
  '   pid 1502(Google Chrome): [0x000a0e9d00019b57] 00:00:40 PreventUserIdleSystemSleep named: "WebRTC has active PeerConnections"  ',
].join('\n');
const BASELINE = [
  'Listed by owning process:',
  '   pid 87182(caffeinate): [0x0009b0a00001a498] 00:02:50 PreventUserIdleSystemSleep named: "caffeinate command-line tool"  ',
  '   pid 345(powerd): [0x0009aeb70001a425] 00:11:00 PreventUserIdleSystemSleep named: "Powerd - Prevent sleep while display is on"  ',
  '   pid 393(bluetoothd): [0x0009b1410001a4b0] 00:00:09 PreventUserIdleSystemSleep named: "com.apple.BTStack"  ',
].join('\n');

describe('call detection from power assertions', () => {
  it('sees a Teams call, a browser (Meet) call, and nothing in the baseline', () => {
    expect(parseAssertions(`${BASELINE}\n${TEAMS}`)).toMatchObject({ teams: true, browser: false, slack: false });
    expect(parseAssertions(`${BASELINE}\n${MEET}`)).toMatchObject({ teams: false, browser: true, slack: false });
    expect(parseAssertions(BASELINE)).toMatchObject({ teams: false, browser: false, slack: false });
    expect(parseAssertions(`${TEAMS}\n${MEET}`)).toMatchObject({ teams: true, browser: true, slack: false });
    // a browser wake lock alone (video playing) is not a call
    expect(parseAssertions(MEET.split('\n')[1])).toMatchObject({ teams: false, browser: false, slack: false });
  });

  it('turns call events into intervals', () => {
    const iv = callIntervals(
      [
        { ts: '2026-10-26T15:01:30Z', type: 'call', on: true },
        { ts: '2026-10-26T15:02:30Z', type: 'call', on: false },
        { ts: '2026-10-26T15:02:50Z', type: 'call', on: true },
      ],
      '2026-10-26T15:10:00Z',
    );
    expect(iv).toEqual([
      { from: '2026-10-26T15:01:30Z', to: '2026-10-26T15:02:30Z' },
      { from: '2026-10-26T15:02:50Z', to: '2026-10-26T15:10:00Z' },
    ]);
  });
});

const t = (h: number, m: number) => new Date(2026, 9, 26, h, m).toISOString();
const meeting = (id: string, a: [number, number], b: [number, number], attendees: string[] = [], extra: Partial<Meeting> = {}): Meeting => ({
  id,
  start: t(...a),
  end: t(...b),
  summary: id,
  attendees,
  personal: false,
  attended: true,
  ...extra,
});

describe('pairing a call with the calendar', () => {
  const ms = [meeting('link', [14, 0], [15, 0]), meeting('weekly', [14, 0], [15, 0], ['a@x']), meeting('later', [16, 0], [17, 0], ['a', 'b', 'c'])]; // the empty link first: attendees must decide
  const at = (h: number, m: number) => new Date(2026, 9, 26, h, m).getTime();
  it('pairs within the slot, up to 5 min before it, and prefers more attendees', () => {
    expect(pairMeeting(ms, at(14, 30))?.id).toBe('weekly');
    expect(pairMeeting(ms, at(15, 56))?.id).toBe('later');
    expect(pairMeeting(ms, at(15, 50))).toBeUndefined();
    expect(pairMeeting([...ms, meeting('skip', [15, 50], [16, 30], ['a'], { attended: false })], at(15, 51))).toBeUndefined();
    expect(pairMeeting([meeting('own', [15, 50], [16, 30], [], { personal: true })], at(16, 0))).toBeUndefined();
  });
});

const base = { discards: [], focus: [], heartbeats: [], prompts: [], assigns: {}, personalPathPatterns: [], idleMinutes: 5 };

describe('meeting overrun with a call', () => {
  it('a trigger-started meeting counts past its calendar end only while a call ran', () => {
    const mt = meeting('m1', [14, 0], [15, 0], ['a@x']);
    const hand = [{ from: t(14, 0), to: t(15, 40), task: { ref: 'meeting:m1', title: 'm1', meetingId: 'm1', autoStarted: true }, source: 'meeting' }];
    const without = consolidate({ ...base, meetings: [mt], hand });
    const withCall = consolidate({ ...base, meetings: [mt], hand, calls: [{ from: t(13, 59), to: t(15, 25) }] });
    expect(without.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(60);
    // 1.12.2: the whole overlapping call is the meeting, joining a minute early included (13:59–15:25).
    expect(withCall.units.find((u) => u.key === 'meeting:m1')?.minutes).toBe(86);
  });
});

describe('work without an issue', () => {
  it('a call without a meeting is an open hand unit carrying its time range', () => {
    const c = consolidate({ ...base, meetings: [], hand: [{ from: t(16, 2), to: t(16, 35), task: { ref: `call:${t(16, 2)}`, title: 'Teams call 16:02' }, source: 'manual' }] });
    const u = c.units.find((x) => x.key.startsWith('hand:call:'))!;
    expect(u.minutes).toBe(33);
    expect(isFixed(u)).toBe(false);
    expect(u.notes).toContain('Teams call 16:02–16:35');
  });

  it('an unlinked MR is an open hand unit, and its suggestion reaches the notes', () => {
    const c = consolidate({
      ...base,
      meetings: [],
      hand: [{ from: t(10, 0), to: t(10, 45), task: { ref: 'mr:g/q!1', title: 'MR !1 Payment contract' }, source: 'manual', note: 'suggested task: t-485 (#559)' }],
    });
    const u = c.units.find((x) => x.key === 'hand:mr:g/q!1')!;
    expect(u.minutes).toBe(45);
    expect(isFixed(u)).toBe(false);
    expect(u.notes).toContain('suggested task: t-485 (#559)');
  });

  it('calls and MRs are not remembered as recent tasks', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { readRecent, rememberTask } = await import('../src/cache');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-recent-'));
    rememberTask(root, { ref: `call:${t(16, 2)}`, title: 'Teams call 16:02' });
    rememberTask(root, { ref: 'mr:g/q!1', title: 'MR !1' });
    rememberTask(root, { ref: 'g/p#1', title: 'Task' });
    expect(readRecent(root).tasks.map((x) => x.ref)).toEqual(['g/p#1']);
  });
});

describe('what the person taught the extension follows them to other machines', () => {
  const memory = () => {
    const data: Record<string, unknown> = {};
    let syncKeys: readonly string[] = [];
    return {
      get: <T>(k: string) => data[k] as T | undefined,
      update: (k: string, v: unknown) => {
        data[k] = v;
      },
      setKeysForSync: (k: readonly string[]) => {
        syncKeys = k;
      },
      synced: () => syncKeys,
      data,
    };
  };
  const issue = (iid: number) => ({ id: iid, iid, project: 'g/p', title: `t${iid}` });

  it('registers both keys for Settings Sync and merges the files once, the latest MR link winning', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { registerSync, readMrLinks, readPrecedents, useSyncedState, MR_LINKS_KEY, PRECEDENTS_KEY } = await import('../src/sync');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sync-'));
    fs.writeFileSync(path.join(root, 'mr-links.json'), JSON.stringify({ 'a!1': issue(1), 'b!2': issue(2) }));
    const old = new Date('2026-10-01T00:00:00Z');
    fs.utimesSync(path.join(root, 'mr-links.json'), old, old);
    fs.writeFileSync(path.join(root, 'precedents.jsonl'), JSON.stringify({ date: '2026-10-21', kind: 'work', evidence: 'x', from: 'g/p#1', to: 'g/p#2' }) + '\n');
    const kv = memory();
    kv.update(MR_LINKS_KEY, { 'a!1': { ...issue(9), at: '2026-10-20T00:00:00Z' } }); // newer than the file → kept
    await registerSync({ globalState: kv }, root);
    expect([...kv.synced()].sort()).toEqual([MR_LINKS_KEY, PRECEDENTS_KEY].sort());
    const links = readMrLinks(root, kv);
    expect(links['a!1'].iid).toBe(9);
    expect(links['b!2'].iid).toBe(2);
    expect(readPrecedents(root, 40, kv).map((p) => p.to)).toEqual(['g/p#2']);
    useSyncedState(undefined);
  });
});

describe('Slack calls (a Slack call was not counted)', () => {
  // As `pmset -g assertions` showed during a Slack call on 2026-11-05.
  const SLACK = [
    '   pid 99428(Slack): [0x00041acd000196f8] 00:01:37 NoIdleSleepAssertion named: "Playing audio"  ',
    '   pid 99428(Slack): [0x00041628000195ea] 00:21:27 NoIdleSleepAssertion named: "WebRTC has active PeerConnections"  ',
    '   pid 99428(Slack): [0x00041628000595eb] 00:21:27 NoDisplaySleepAssertion named: "Blink Wake Lock"  ',
  ].join('\n');
  it('a Slack call is its own kind; Slack only playing audio is no call', () => {
    expect(parseAssertions(SLACK)).toMatchObject({ teams: false, browser: false, slack: true });
    expect(parseAssertions(SLACK.split('\n')[0])).toMatchObject({ teams: false, browser: false, slack: false });
  });
});

describe('a call noticed late starts when it began (assertion age)', () => {
  it('reads the age of the oldest call assertion', () => {
    const lines = [
      '   pid 99428(Slack): [0x00041acd000196f8] 00:01:37 NoIdleSleepAssertion named: "Playing audio"  ',
      '   pid 99428(Slack): [0x00041628000195ea] 00:21:27 NoIdleSleepAssertion named: "WebRTC has active PeerConnections"  ',
      '   pid 673(MSTeams): [0x000a0f1c00019b5e] 01:02:03 PreventUserIdleDisplaySleep named: "Microsoft Teams Call in progress"  ',
    ];
    expect(parseAssertions(lines.slice(0, 2).join('\n')).ageSec).toBe(21 * 60 + 27);
    expect(parseAssertions(lines.join('\n')).ageSec).toBe(3723);
    expect(parseAssertions(lines[0]).ageSec).toBeUndefined();
  });
});
