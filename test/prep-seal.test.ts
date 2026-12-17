import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { pendingDays } from '../src/day/pending';
import { readTimerDay } from '../src/day/close';
import { pushedManualIds, readRounds, recordRound } from '../src/day/rounds';
import { sealedEntryIds } from '../src/review/panel';
import { appendJsonl, dayDir } from '../src/store';

// Wed 4 Nov and Thu 5 Nov came back as "rest since 23:59 · 0:45 / 0:15" after their push.
// The prep added in the review of an earlier day is logged when clicked (after that day's cutoff) and had no id the push
// could record, so the next look counted it as new time. A crossed-out entered time had the same gap.
const DATE = '2026-11-04';
const CUTOFF = '2026-11-04T22:59:59.000Z';
const A = { ref: 'g/p#1', title: 'A' };

function dayWithReviewPreps(root: string) {
  const f = path.join(dayDir(root, DATE), 'timer.jsonl');
  appendJsonl(f, { ts: '2026-11-04T08:00:00.000Z', type: 'start', task: A, source: 'manual' });
  appendJsonl(f, { ts: '2026-11-04T15:00:00.000Z', type: 'stop' });
  // added in the review two days later, the third one crossed out there
  for (const ts of ['2026-11-06T09:22:16.382Z', '2026-11-06T09:22:16.815Z', '2026-11-06T09:22:23.093Z'])
    appendJsonl(f, { ts, type: 'prep', meetingId: 'm', meetingTitle: 'Client steering', minutes: 15 });
  appendJsonl(f, { ts: '2026-11-06T09:23:00.000Z', type: 'manual', minutes: 20, note: 'crossed out in the review' });
}

describe('preps and entered time reviewed in a round are sealed with it', () => {
  it('known positive: without their ids in the round they come back as open time (the reported 0:45)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-prepseal-'));
    dayWithReviewPreps(root);
    recordRound(root, DATE, { at: '2026-11-06T09:36:21.369Z', cutoff: CUTOFF, minutesByIssue: { '1': 450 }, commented: [], manualIds: [] });
    const open = pendingDays(root, [], 5, '2026-11-06');
    expect(open.find((d) => d.date === DATE)?.minutes).toBe(65);
  });

  it('with the ids the push now records (crossed-out included), nothing is open and a later close offers nothing', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-prepseal-'));
    dayWithReviewPreps(root);
    const reviewed = [
      { key: 'auto-0' },
      { key: 'prep:2026-11-06T09:22:16.382Z' },
      { key: 'prep:2026-11-06T09:22:16.815Z' },
      { key: 'prep:2026-11-06T09:22:23.093Z' }, // struck in the review
      { key: 'manual:2026-11-06T09:23:00.000Z' }, // struck in the review
    ];
    recordRound(root, DATE, { at: '2026-11-06T09:36:21.369Z', cutoff: CUTOFF, minutesByIssue: { '1': 450 }, commented: [], manualIds: sealedEntryIds(reviewed) });
    expect(pendingDays(root, [], 5, '2026-11-06').find((d) => d.date === DATE)).toBeUndefined();
    const events = fs.readFileSync(path.join(dayDir(root, DATE), 'timer.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const next = readTimerDay(events, DATE, { since: CUTOFF, pushedManual: pushedManualIds(readRounds(root, DATE)) });
    expect(next.preps).toEqual([]);
    expect(next.openManual).toEqual([]);
  });

  it('a prep entered after the push is still new time', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-prepseal-'));
    dayWithReviewPreps(root);
    recordRound(root, DATE, {
      at: '2026-11-06T09:36:21.369Z',
      cutoff: CUTOFF,
      minutesByIssue: {},
      commented: [],
      manualIds: sealedEntryIds([{ key: 'prep:2026-11-06T09:22:16.382Z' }, { key: 'prep:2026-11-06T09:22:16.815Z' }, { key: 'prep:2026-11-06T09:22:23.093Z' }, { key: 'manual:2026-11-06T09:23:00.000Z' }]),
    });
    appendJsonl(path.join(dayDir(root, DATE), 'timer.jsonl'), { ts: '2026-11-06T10:00:00.000Z', type: 'prep', meetingId: 'm', meetingTitle: 'Client steering', minutes: 30 });
    expect(pendingDays(root, [], 5, '2026-11-06').find((d) => d.date === DATE)?.minutes).toBe(30);
  });
});
