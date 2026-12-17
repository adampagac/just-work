import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { todayTotals } from '../src/ui/dayTotal';
import { statusText } from '../src/ui/sidebar';
import { initialState, reduce, TaskRef } from '../src/timer/state';

const D = '2026-10-22';
const at = (h: number, m: number) => new Date(2026, 9, 22, h, m);
const A: TaskRef = { ref: 'g/p#1', title: 'Task A' };

function day(focus: object[] = [], timer: object[] = [], meetings: object[] = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-status-'));
  const dir = path.join(root, 'days', D);
  fs.mkdirSync(dir, { recursive: true });
  const jsonl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'focus.jsonl'), jsonl(focus));
  fs.writeFileSync(path.join(dir, 'timer.jsonl'), jsonl(timer));
  fs.writeFileSync(path.join(root, `meetings-${D}.json`), JSON.stringify(meetings));
  return root;
}

describe('day total in the status bar: counts while any counter runs', () => {
  it('a running meeting counts up to now, not to its calendar end', () => {
    const root = day([], [], [{ id: 'm1', summary: 'Standup', start: at(10, 0).toISOString(), end: at(11, 0).toISOString(), attendees: ['a', 'b'], personal: false, attended: true }]);
    const tt = todayTotals(root, [], 5, at(10, 15));
    expect(tt.totalMinutes).toBe(15);
    expect(tt.counting).toBe(true);
    expect(tt.now).toEqual({ label: 'Standup' });
  });

  it('a focused session counts and shows its linked task; it starts no task timer', () => {
    const root = day(
      [{ ts: at(9, 0).toISOString(), type: 'focus', key: 'session:s1', title: 'timetracker', cwd: '/x' }],
      [{ ts: at(9, 1).toISOString(), type: 'assign', key: 'session:s1', task: A }],
    );
    const tt = todayTotals(root, [], 5, at(9, 20));
    expect(tt.counting).toBe(true);
    expect(tt.now).toEqual({ label: 'timetracker', task: 'Task A' });
    expect(statusText(initialState, tt)).toBe('$(watch) 0:20 · timetracker → Task A');
  });

  it('nothing counting: the total stands still and says so', () => {
    const root = day([{ ts: at(9, 0).toISOString(), type: 'focus', key: 'session:s1', title: 'x', cwd: '/x' }, { ts: at(9, 30).toISOString(), type: 'focus', key: null }]);
    const tt = todayTotals(root, [], 5, at(10, 0));
    expect(tt.counting).toBe(false);
    expect(statusText(initialState, tt)).toBe('$(watch) 0:30 · not counting');
    const paused = reduce(reduce(initialState, { type: 'start', at: at(9, 0).toISOString(), task: A, source: 'manual' }), { type: 'pause', at: at(9, 30).toISOString(), manual: true });
    expect(statusText(paused, tt)).toBe('$(debug-pause) 0:30 · paused');
  });
});
