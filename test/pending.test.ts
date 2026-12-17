import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { pendingDays } from '../src/day/pending';

const A = { ref: 'g/p#1', title: 'A' };
function day(root: string, date: string, minutes: number, marker?: 'pushed' | 'skipped') {
  const dir = path.join(root, 'days', date);
  fs.mkdirSync(dir, { recursive: true });
  const from = new Date(`${date}T09:00:00`);
  const to = new Date(from.getTime() + minutes * 60_000);
  fs.writeFileSync(
    path.join(dir, 'timer.jsonl'),
    [{ ts: from.toISOString(), type: 'start', task: A, source: 'manual' }, { ts: to.toISOString(), type: 'stop' }].map((e) => JSON.stringify(e)).join('\n') + '\n',
  );
  if (marker) fs.writeFileSync(path.join(dir, `${marker}.json`), marker === 'pushed' ? JSON.stringify({ at: new Date(`${date}T23:59:59`).toISOString() }) : '{}');
}

describe('unclosed earlier days', () => {
  it('lists earlier days with tracked time that were neither pushed nor skipped', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-'));
    day(root, '2026-10-19', 5); // under 15 min: not a work day
    day(root, '2026-10-20', 60); // open
    day(root, '2026-10-21', 90, 'pushed');
    day(root, '2026-10-22', 45, 'skipped');
    day(root, '2026-10-23', 30); // today: not yet
    day(root, '2026-09-01', 120); // older than 14 days
    expect(pendingDays(root, [], 10, '2026-10-23')).toEqual([{ date: '2026-10-20', minutes: 60 }]);
  });
});
