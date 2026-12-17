import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { isFocusBlock, readMeetings, writeCalendarMeta, writeMeetings } from '../src/cache';
import { pairMeeting } from '../src/calls/detect';

const ev = (id: string, attendees: string[], personal = false) => ({
  id, start: '2026-11-11T08:00:00.000Z', end: '2026-11-11T09:00:00.000Z', summary: id, attendees, personal, attended: true,
});

describe('a calendar block without other people is focus work, not a meeting', () => {
  it('nobody else invited, or only me: focus block; personal events stay personal', () => {
    expect(isFocusBlock(ev('Alignment', []), 'me@x.example')).toBe(true);
    expect(isFocusBlock(ev('Solo', ['Me@x.example']), 'me@x.example')).toBe(true);
    expect(isFocusBlock(ev('1:1', ['me@x.example', 'peer@x.example']), 'me@x.example')).toBe(false);
    expect(isFocusBlock(ev('Personal - Busy', [], true), 'me@x.example')).toBe(false);
  });

  it('every reader gets meetings only; a call during a focus block is not filed under it', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-focus-'));
    writeMeetings(root, '2026-11-11', [ev('Alignment', []), ev('Weekly', ['me@x.example', 'a@x.example']), ev('Personal - Busy', [], true)]);
    writeCalendarMeta(root, '2026-11-11', { account: 'normal', selfEmail: 'me@x.example' });
    const ms = readMeetings(root, '2026-11-11')!;
    expect(ms.map((m) => m.id)).toEqual(['Weekly', 'Personal - Busy']);
    // Known positive: a real meeting in the same slot does take the call.
    expect(pairMeeting(ms, Date.parse('2026-11-11T08:38:00Z'))?.id).toBe('Weekly');
    // The cache still holds the block (a calendar refresh writes everything).
    expect(JSON.parse(fs.readFileSync(path.join(root, 'meetings-2026-11-11.json'), 'utf8'))).toHaveLength(3);
    // Only the focus block in the slot: a call there pairs with nothing (offered as its own call).
    writeMeetings(root, '2026-11-11', [ev('Alignment', [])]);
    expect(pairMeeting(readMeetings(root, '2026-11-11')!, Date.parse('2026-11-11T08:38:00Z'))).toBeUndefined();
  });
});
