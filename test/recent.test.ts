import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { readRecent, rememberTask } from '../src/cache';
import { TaskRef } from '../src/timer/state';

const A: TaskRef = { ref: 'g/p#1', title: 'Task A' };
const B: TaskRef = { ref: 'g/p#2', title: 'Task B' };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'worklog-recent-'));
const file = (root: string) => JSON.parse(fs.readFileSync(path.join(root, 'recent.json'), 'utf8'));

describe('recent tasks (no folder → task guess)', () => {
  it('remembers the task list only, no task per folder', () => {
    const root = tmp();
    rememberTask(root, A);
    rememberTask(root, B);
    expect(file(root)).toEqual({ tasks: [B, A] });
  });

  it('reads an old recent.json and drops its folder map on the next write', () => {
    const root = tmp();
    fs.writeFileSync(path.join(root, 'recent.json'), JSON.stringify({ tasks: [A], byWorkspace: { '/x/shop': A } }));
    expect(readRecent(root).tasks).toEqual([A]);
    rememberTask(root, B);
    expect(file(root)).toEqual({ tasks: [B, A] });
  });
});
