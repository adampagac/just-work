import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { cleanLocks } from '../src/cache';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-locks-'));

describe('cleanLocks (two windows start at once)', () => {
  it('skips a lock another window removed after the listing', () => {
    const root = tmp();
    const dir = path.join(root, 'locks');
    fs.mkdirSync(dir);
    // A dangling symlink is listed by readdir but stat throws ENOENT — the same state as a lock deleted mid-loop.
    fs.symlinkSync(path.join(root, 'gone'), path.join(dir, 'calendar-2026-11-04-1'));
    const old = path.join(dir, 'reminder-2026-11-01-4');
    fs.writeFileSync(old, '');
    const t = (Date.now() - 3 * 86_400_000) / 1000;
    fs.utimesSync(old, t, t);
    const fresh = path.join(dir, 'reminder-2026-11-09-4');
    fs.writeFileSync(fresh, '');

    expect(() => cleanLocks(root)).not.toThrow();
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });
});
