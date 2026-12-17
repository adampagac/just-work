import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimerStore } from '../src/timer/store';

// The watch loop with a scripted pmset answer and a countdown that runs out at once.
let calling = false;
vi.mock('../src/calls/detect', async (orig) => ({
  ...(await orig<typeof import('../src/calls/detect')>()),
  readCalls: async () => ({ teams: false, browser: calling }),
}));
vi.mock('../src/auto/countdown', () => ({ countdown: async () => true }));

import { startCallWatch } from '../src/calls/watch';

describe('call watch without a calendar meeting', () => {
  let root: string;
  let store: TimerStore;
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 9, 27, 16, 4, 0) });
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-call-'));
    store = new TimerStore(root);
  });
  afterEach(() => {
    store.dispose();
    vi.useRealTimers();
  });

  it('stops the tracked call when the call ends (2026-10-27: it kept running; 2026-11-06: paused, not stopped)', async () => {
    const subs: { dispose(): void }[] = [];
    startCallWatch({ subscriptions: subs } as any, { root, store } as any);
    calling = true;
    await vi.advanceTimersByTimeAsync(60_000); // call seen → tracked
    expect(store.get().status).toBe('running');
    expect(store.get().task?.title).toMatch(/^Browser call/);
    await vi.advanceTimersByTimeAsync(60_000); // still on
    calling = false;
    await vi.advanceTimersByTimeAsync(120_000); // two checks without it → ended
    expect(store.get().status).toBe('idle');
    subs.forEach((s) => s.dispose());
  });
});
