import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { checkIdle } from '../src/timer/idle';
import { TimerStore } from '../src/timer/store';
import { TimerDeps } from '../src/timer/commands';
import { TaskRef } from '../src/timer/state';
import { dayDir, readJsonl } from '../src/store';
import { localDate } from '../src/time';

const A: TaskRef = { ref: 'g/p#1', title: 'Task A' };
const M: TaskRef = { ref: 'meeting:x', title: 'Standup', meetingId: 'x' };
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function deps(task: TaskRef, startedMinAgo: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-away-'));
  const store = new TimerStore(root);
  store.dispatch({ type: 'start', at: ago(startedMinAgo), task, source: 'manual' });
  return { root, store } as unknown as TimerDeps;
}
const discards = (d: TimerDeps) => readJsonl<any>(dayDir(d.root, localDate()), 'timer').filter((e) => e.type === 'discard');

// Midday on a fixed date: entries made "minutes ago" must not fall on yesterday when the suite runs just after midnight.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 20, 12, 0)); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('away question', () => {
  it('says how much Discard removes, and removes only the away time', async () => {
    const d = deps(A, 60);
    const ask = vi.spyOn(vscode.window, 'showWarningMessage').mockImplementation(async (...a: any[]) => a.find((x: any) => String(x).startsWith('Discard')));
    await checkIdle(d, ago(20), 5);
    const [msg, ...buttons] = ask.mock.calls[0] as any[];
    expect(buttons).toContain('Discard 20 min');
    expect(msg).toMatch(/only that time/);
    const [e] = discards(d);
    expect(Math.round((new Date(e.to).getTime() - new Date(e.from).getTime()) / 60_000)).toBe(20);
  });

  it('asks once per absence, not again on the next focus change', async () => {
    const d = deps(A, 60);
    const ask = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);
    const last = ago(20);
    await checkIdle(d, last, 5);
    await checkIdle(d, last, 5);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('a meeting or call is not "away": no question', async () => {
    const d = deps(M, 60);
    const ask = vi.spyOn(vscode.window, 'showWarningMessage').mockResolvedValue(undefined as any);
    await checkIdle(d, ago(30), 5);
    expect(ask).not.toHaveBeenCalled();
  });
});
