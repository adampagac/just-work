import { afterEach, describe, expect, it, vi } from 'vitest';
import { pushDay } from '../src/push/timesheet';

// Example for a fork: the timesheet integration tested over HTTP without a network, by stubbing global fetch.
// A new timesheet keeps this shape: one request per item, failures returned per item, never thrown or dropped.
type Call = { url: string; method: string; body?: any };

function stubFetch(handler: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
    const c = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const r = handler(c);
    const text = r.body === undefined ? '' : JSON.stringify(r.body);
    return { ok: r.status < 400, status: r.status, text: async () => text, json: async () => JSON.parse(text) };
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const item = (issueId: number) => ({ issueId, ref: `acme/shop#${issueId}`, title: `Task ${issueId}`, minutes: 30, comment: 'Did things.' });

describe('timesheet push over HTTP (reference: Everhour)', () => {
  it('adds one entry per item and reports a failed item with its issue id, without dropping it', async () => {
    const calls = stubFetch((c) =>
      c.url.endsWith('/users/me') ? { status: 200, body: { id: 7 } } : c.body?.task === 'gl:2' ? { status: 422, body: { message: 'no such task' } } : { status: 201, body: {} },
    );
    const r = await pushDay('key', '2026-12-08', [item(1), item(2)]);
    expect(r.added).toBe(1);
    expect(r.failed).toEqual([{ issueId: 2, reason: expect.stringContaining('gl:2') }]);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toMatchObject([
      { task: 'gl:1', user: 7, date: '2026-12-08', time: 1800, comment: 'Did things.' },
      { task: 'gl:2' },
    ]);
  });

  it('throws before sending anything when the account cannot be read (the review then stays as it was)', async () => {
    const calls = stubFetch(() => ({ status: 401, body: { message: 'bad key' } }));
    await expect(pushDay('bad', '2026-12-08', [item(1)])).rejects.toThrow(/401/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});
