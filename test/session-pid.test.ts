import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { sessionInTerminal } from '../src/focus/sessionPid';

describe('a terminal tab knows its Claude session before any prompt', () => {
  it('finds the session of the claude process under the terminal shell, with its /rename name', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sessions-'));
    fs.writeFileSync(path.join(dir, '200.json'), JSON.stringify({ pid: 200, sessionId: 'abc', name: 'timetracker' }));
    const children = new Map([[100, [150]], [150, [200]]]); // shell 100 → wrapper 150 → claude 200
    expect(await sessionInTerminal(100, dir, children)).toEqual({ id: 'abc', name: 'timetracker' });
  });

  it('a plain shell has none', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-sessions-'));
    expect(await sessionInTerminal(100, dir, new Map([[100, [101]]]))).toBeUndefined();
  });
});
