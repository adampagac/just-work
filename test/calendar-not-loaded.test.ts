import { describe, expect, it, vi } from 'vitest';
import { collectCalendar } from '../src/collect/remote';

// vi.mock is hoisted above the imports: each test sets the model's answer.
const reply = vi.hoisted(() => ({ text: '' }));

vi.mock('../src/claude', async (orig) => ({
  ...(await orig<typeof import('../src/claude')>()),
  runClaude: async () => ({ text: reply.text }),
}));

const load = () => collectCalendar('2026-12-08', 'Europe/Berlin', [], { claudePath: 'claude', cwd: '/' });

describe('a calendar that was not reached is a failed load (2026-12-05..09)', () => {
  it('fails on the answer seen on 2026-12-09: error key, null account, no events', async () => {
    reply.text = JSON.stringify({ error: 'google-calendar MCP server still not connected after three ToolSearch attempts', account: null, self_email: null, events: [] });
    await expect(load()).rejects.toThrow(/calendar not loaded: google-calendar MCP server still not connected/);
  });

  it('fails when the answer carries neither account nor owner email', async () => {
    reply.text = JSON.stringify({ account: '', self_email: '', events: [] });
    await expect(load()).rejects.toThrow(/no account and no owner email/);
  });

  it('accepts a real day without meetings', async () => {
    reply.text = JSON.stringify({ account: 'normal', self_email: 'a@b', events: [] });
    await expect(load()).resolves.toMatchObject({ account: 'normal', meetings: [] });
  });

  it('accepts a calendar name reported as account when the owner email is there (seen on 2026-12-06)', async () => {
    reply.text = JSON.stringify({ account: 'Acme - Project', self_email: 'a@b', events: [] });
    await expect(load()).resolves.toMatchObject({ account: '', selfEmail: 'a@b' });
  });
});
