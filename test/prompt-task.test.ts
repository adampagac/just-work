import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { assignFromFirstPrompt, taskFromPrompt } from '../src/focus/promptTask';
import { writeJson } from '../src/store';
import { firstTypedPromptTs } from '../src/collect/transcripts';
import { localDate } from '../src/time';
import { assignments } from '../src/timer/log';
import { TimerStore } from '../src/timer/store';

const P = 'acme/projects/portal/docs';
const issue: any = { id: 501, iid: 12, project: P, title: 't-012 Write the brief', webUrl: `https://gitlab.com/${P}/-/issues/12` };
const linked: any = { id: 502, iid: 13, project: P, title: 't-013 Linked task' };
const mr: any = { id: 9, iid: 7, project: P, title: 'Fix', issue: linked };

describe('task URL at the start of a session\'s first prompt (convention with tools that start agent sessions)', () => {
  it('an issue URL at the start → that task', () => {
    expect(taskFromPrompt(`https://gitlab.com/${P}/-/issues/12\nRead the task…`, [issue], [])?.ref).toBe(`${P}#12`);
  });
  it('a work_items URL counts like an issue URL', () => {
    expect(taskFromPrompt(`https://gitlab.com/${P}/-/work_items/12 go`, [issue], [])?.issue?.id).toBe(501);
  });
  it('an MR URL → the task the MR is linked to', () => {
    expect(taskFromPrompt(`https://gitlab.com/${P}/-/merge_requests/7\nReview`, [issue], [mr])?.issue?.id).toBe(502);
  });
  it('a URL later in the text does not count (merely mentioning an issue)', () => {
    expect(taskFromPrompt(`Can you look at https://gitlab.com/${P}/-/issues/12 later?`, [issue], [])).toBeUndefined();
  });
  it('a self-hosted GitLab with a subgroup path matches by project path', () => {
    const sub: any = { ...issue, project: 'grp/sub/proj', iid: 3, id: 777 };
    expect(taskFromPrompt('https://git.example.com/grp/sub/proj/-/issues/3\nGo', [sub], [])?.issue?.id).toBe(777);
  });
  it('an unknown task or an unlinked MR → nothing', () => {
    expect(taskFromPrompt(`https://gitlab.com/${P}/-/issues/99`, [issue], [])).toBeUndefined();
    expect(taskFromPrompt(`https://gitlab.com/${P}/-/merge_requests/7`, [issue], [{ ...mr, issue: undefined }])).toBeUndefined();
  });
});

describe('assignFromFirstPrompt', () => {
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-prompt-'));
    writeJson(path.join(root, 'tasks.json'), { at: new Date().toISOString(), issues: [issue], fallbacks: [], mrs: [mr] });
    return { root, store: new TimerStore(root) };
  };
  const now = new Date().toISOString();
  const day = localDate(new Date(now));

  it('assigns the session on its first prompt', () => {
    const { root, store } = setup();
    assignFromFirstPrompt(root, store, { session: 's1', text: `https://gitlab.com/${P}/-/issues/12\nStart`, ts: now, first: true });
    expect(assignments(store.dayEvents(day))['session:s1']?.issue?.id).toBe(501);
  });
  it('a later prompt with a URL does not assign (only the transcript\'s first prompt counts)', () => {
    const { root, store } = setup();
    assignFromFirstPrompt(root, store, { session: 's2', text: `https://gitlab.com/${P}/-/issues/12`, ts: now, first: false });
    expect(assignments(store.dayEvents(day))['session:s2']).toBeUndefined();
  });
  it('an existing assignment (sidebar click, ✎) is never overridden', () => {
    const { root, store } = setup();
    const chosen: any = { ref: `${P}#13`, title: linked.title, issue: linked };
    store.log(day, { ts: now, type: 'assign', key: 'session:s3', task: chosen });
    assignFromFirstPrompt(root, store, { session: 's3', text: `https://gitlab.com/${P}/-/issues/12`, ts: now, first: true });
    expect(assignments(store.dayEvents(day))['session:s3']?.issue?.id).toBe(502);
  });
  it('control: without the URL nothing is assigned', () => {
    const { root, store } = setup();
    assignFromFirstPrompt(root, store, { session: 's4', text: 'Write the brief for t-012', ts: now, first: true });
    expect(assignments(store.dayEvents(day))['session:s4']).toBeUndefined();
  });
});

describe('firstTypedPromptTs (first prompt from the transcript itself)', () => {
  it('skips tool results, wrappers and hand-backs; finds the first typed prompt', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wl-tr-')), 's.jsonl');
    const lines = [
      { type: 'user', message: { content: '<command-name>/clear</command-name>' }, timestamp: '2026-11-18T08:00:00Z' },
      { type: 'user', message: { content: [{ type: 'tool_result' }] }, timestamp: '2026-11-18T08:00:01Z' },
      { type: 'user', message: { content: `https://gitlab.com/${P}/-/issues/12\nStart` }, timestamp: '2026-11-18T08:00:02Z' },
      { type: 'user', message: { content: 'second prompt' }, timestamp: '2026-11-18T08:05:00Z' },
    ];
    fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    expect(firstTypedPromptTs(f)).toBe('2026-11-18T08:00:02Z');
  });
  it('none yet → undefined', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wl-tr-')), 'e.jsonl');
    fs.writeFileSync(f, '');
    expect(firstTypedPromptTs(f)).toBeUndefined();
  });
});
