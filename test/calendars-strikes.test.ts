import { describe, expect, it, vi } from 'vitest';
import { accountNickname, collectCalendar } from '../src/collect/remote';
import { carryStrikes } from '../src/review/panel';
import { Entry, Issue } from '../src/types';

// vi.mock is hoisted above the imports: the mocked runClaude records what was asked.
const sent: string[] = vi.hoisted(() => []);

vi.mock('../src/claude', async (orig) => ({
  ...(await orig<typeof import('../src/claude')>()),
  runClaude: async (prompt: string) => {
    sent.push(prompt);
    const ev = { start: '2026-10-28T14:00:00+01:00', end: '2026-10-28T14:40:00+01:00', summary: 'Knowledge Transfer — Acme', attendees: [] };
    return { text: JSON.stringify({ account: 'normal', self_email: 'a@b', events: [ev, { ...ev }] }) };
  },
}));

describe('meetings from more than the primary calendar', () => {
  it('asks for every configured calendar and counts an event on two of them once', async () => {
    const r = await collectCalendar('2026-10-28', 'Europe/Berlin', [], { claudePath: 'claude', cwd: '/' }, ['primary', 'Acme - Team']);
    expect(sent.at(-1)).toContain('calendarId ["primary","Acme - Team"]');
    expect(r.meetings.map((m) => m.summary)).toEqual(['Knowledge Transfer — Acme']);
  });

  it('reads only primary when nothing is configured', async () => {
    await collectCalendar('2026-10-28', 'Europe/Berlin', [], { claudePath: 'claude', cwd: '/' });
    expect(sent.at(-1)).toContain('calendarId ["primary"]');
  });
});

const issue = (id: number): Issue => ({ id, iid: id, project: 'g/p', title: `T${id}`, assignees: [] });
const e = (key: string, id: number, struck?: boolean, meetingId?: string): Entry => ({
  key, issue: issue(id), minutes: 30, confidence: 'high', reason: '', summary: '', kind: meetingId ? 'meeting' : 'work', meetingId, struck,
});

describe('Recalculate keeps crossed-out entries', () => {
  it('crosses out the new entry for the same task and meeting', () => {
    const out = carryStrikes([e('auto-0', 1, true), e('auto-1', 2), e('auto-2', 3, true, 'm1')], [e('auto-0', 2), e('auto-1', 1), e('auto-2', 3, false, 'm1')]);
    expect(out.filter((x) => x.struck).map((x) => x.issue.id).sort()).toEqual([1, 3]);
    expect(out).toHaveLength(3);
  });

  it('keeps one the new split no longer has: visible, crossed out', () => {
    const out = carryStrikes([e('auto-5', 9, true)], [e('auto-0', 1)]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ issue: { id: 9 }, struck: true });
  });
});

describe('calendar account check (Close day refused)', () => {
  it('a calendar name or "unknown" is no account nickname; a nickname passes through', () => {
    expect(accountNickname('Acme - Project')).toBe('');
    expect(accountNickname('unknown')).toBe('');
    expect(accountNickname('')).toBe('');
    expect(accountNickname('normal')).toBe('normal');
  });
});
