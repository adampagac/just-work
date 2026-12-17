import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { parseWrites, readDay } from '../src/collect/transcripts';
import { consolidate, ConsolidateInput } from '../src/day/consolidate';

const t = (h: number, m: number) => new Date(2026, 10, 20, h, m).toISOString();
const DATE = '2026-11-20';
const EV = '/w/portal/docs/kb/events/2026-11-20-checkpoint';
const none: ConsolidateInput = { hand: [], discards: [], focus: [], heartbeats: [], meetings: [], prompts: [], assigns: {}, personalPathPatterns: [], idleMinutes: 5 };
const ctx = { rel: 'docs/kb/events/2026-11-20-checkpoint', name: '2026-11-20-checkpoint' };
// 10:00 the session is prompted (it writes the minutes at 10:01); 10:10–10:19 the person reviews them in the editor.
const hb = (h: number, m: number, file: string) => ({ ts: t(h, m), window: 'w', workspace: 'portal', file, ctx, focused: true, active: true });
const review = (h: number, from: number, n: number, file = `${EV}/minutes.md`) => Array.from({ length: n }, (_, i) => hb(h, from + i, file));
const base = (extra: Partial<ConsolidateInput> = {}): ConsolidateInput => ({
  ...none,
  prompts: [{ ts: t(10, 0), session: 's1', cwd: '/w/portal', text: 'post-process the meeting' }],
  heartbeats: review(10, 10, 10),
  writes: [{ session: 's1', file: `${EV}/01-outputs/minutes.md`, ts: t(10, 1) }],
  ...extra,
});
const editorUnits = (c: ReturnType<typeof consolidate>) => c.units.filter((u) => u.kind === 'editor');

describe('day close: review of a session\'s output merges into the session', () => {
  it('editor minutes after the session wrote that folder → the session, with the review and the file', () => {
    const c = consolidate(base());
    const s = c.units.find((u) => u.key === 'session:s1')!;
    expect(editorUnits(c)).toHaveLength(0);
    expect(s.reviews).toEqual([{ folder: '2026-11-20-checkpoint', minutes: 10 }]);
    expect(s.files).toContain('minutes.md');
    expect(c.totalMinutes).toBe(c.units.reduce((n, u) => n + u.minutes, 0)); // nothing counted twice
  });
  it('control: without writes the editor row stays (live view, older days)', () => {
    expect(editorUnits(consolidate(base({ writes: undefined })))).toHaveLength(1);
  });
  it('editing before the session\'s first write stays an editor row', () => {
    expect(editorUnits(consolidate(base({ heartbeats: review(9, 40, 10) })))).toHaveLength(1);
  });
  it('more than 2 h after the write still goes to that session (older artefacts count, 2026-11-20)', () => {
    const c = consolidate(base({ heartbeats: review(12, 30, 10) }));
    expect(editorUnits(c)).toHaveLength(0);
    expect(c.units.find((u) => u.key === 'session:s1')?.reviews?.[0].minutes).toBe(10);
  });
  it('another folder → not merged', () => {
    expect(editorUnits(consolidate(base({ heartbeats: review(10, 10, 10, '/w/portal/docs/02-solution-space/02-bounded-context/x.adoc') })))).toHaveLength(1);
  });
  it('an editor unit the person assigned to a task is never merged', () => {
    const key = 'editor:portal:docs/kb/events/2026-11-20-checkpoint';
    const c = consolidate(base({ assigns: { [key]: { ref: 'g/p#1', title: 'T' } } }));
    expect(editorUnits(c).map((u) => u.key)).toEqual([key]);
  });
  it('a session whose minutes the person edited does not grow', () => {
    const c = consolidate(base({ unitEdits: { 'session:s1': { minutes: 2 } } }));
    expect(c.units.find((u) => u.key === 'session:s1')?.reviews).toBeUndefined();
    expect(editorUnits(c)).toHaveLength(1);
  });
  it('two sessions wrote the folder → the one that wrote the open file wins over a later write elsewhere', () => {
    const c = consolidate(base({
      prompts: [
        { ts: t(10, 0), session: 's1', cwd: '/w/portal', text: 'minutes' },
        { ts: t(10, 2), session: 's2', cwd: '/w/portal', text: 'prep' },
      ],
      writes: [
        { session: 's1', file: `${EV}/minutes.md`, ts: t(10, 1) },
        { session: 's2', file: `${EV}/prep.md`, ts: t(10, 5) },
      ],
    }));
    expect(c.units.find((u) => u.key === 'session:s1')?.reviews?.[0].minutes).toBe(10);
    expect(c.units.find((u) => u.key === 'session:s2')?.reviews).toBeUndefined();
  });
  it('a session that is no unit of the day (no prompt, no focus) gets nothing', () => {
    const c = consolidate(base({ prompts: [] }));
    expect(editorUnits(c)).toHaveLength(1);
  });
});

describe('writes from transcripts', () => {
  const line = (o: unknown) => JSON.stringify(o);
  const tool = (name: string, input: unknown, ts = t(10, 1)) => line({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', name, input }] } });
  it('Write/Edit/MultiEdit/NotebookEdit count; Read and Bash do not; other days do not', () => {
    const text = [
      tool('Write', { file_path: '/a/x.md' }),
      tool('Edit', { file_path: '/a/y.md' }),
      tool('MultiEdit', { file_path: '/a/z.md' }),
      tool('NotebookEdit', { notebook_path: '/a/n.ipynb' }),
      tool('Read', { file_path: '/a/r.md' }),
      tool('Bash', { command: 'pandoc x' }),
      tool('Write', { file_path: '/a/old.md' }, new Date(2026, 10, 19, 10, 0).toISOString()),
    ].join('\n');
    expect(parseWrites(text, 's', DATE).map((w) => w.file)).toEqual(['/a/x.md', '/a/y.md', '/a/z.md', '/a/n.ipynb']);
  });
  it('readDay counts a subagent\'s writes to its parent session', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-proj-'));
    const proj = path.join(root, '-w-portal');
    fs.mkdirSync(path.join(proj, 'sess-1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'sess-1.jsonl'), line({ type: 'user', timestamp: t(10, 0), cwd: '/w', message: { content: 'go' } }) + '\n');
    fs.writeFileSync(path.join(proj, 'sess-1', 'subagents', 'agent-a.jsonl'), tool('Write', { file_path: `${EV}/minutes.md` }) + '\n');
    const d = readDay(root, DATE);
    expect(d.prompts.map((p) => p.session)).toEqual(['sess-1']);
    expect(d.writes).toEqual([{ session: 'sess-1', file: `${EV}/minutes.md`, ts: t(10, 1) }]);
  });
});

describe('weeks-old artefacts: linked to the session that produced them (2026-11-20)', () => {
  const old = (session: string, file: string, extra: object = {}) => ({ session, file, ts: new Date(2026, 10, 3, 9, 0).toISOString(), title: `${session} title`, firstPrompt: 'write the minutes', ...extra });
  const day = (writes: any[]) => consolidate({ ...none, heartbeats: review(10, 10, 10), writes });
  it('the old writer of the very file → a review row of that session, with title, date, files and its old task as a hint', () => {
    const c = day([old('o1', `${EV}/minutes.md`, { task: { ref: 'g/p#12', title: 'Brief' } })]);
    const r = editorUnits(c)[0];
    expect(editorUnits(c)).toHaveLength(1);
    expect(r.key).toBe('editor:portal#o1');
    expect(r.title).toBe('Review · o1 title (2026-11-03)');
    expect(r.writer).toEqual({ title: 'o1 title', firstPrompt: 'write the minutes', date: '2026-11-03' });
    expect(r.files).toEqual(['minutes.md']);
    expect(r.hints).toEqual([{ task: 'g/p#12', title: 'Brief', minutes: 10 }]);
    expect(r.reviews).toEqual([{ folder: '2026-11-20-checkpoint', minutes: 10 }]);
  });
  it('folder written by one session only → its review row; by two sessions → no guess, editor row stays', () => {
    expect(editorUnits(day([old('o1', `${EV}/other.md`)]))[0].key).toBe('editor:portal#o1');
    expect(editorUnits(day([old('o1', `${EV}/other.md`), old('o2', `${EV}/third.md`)]))[0].key)
      .toBe('editor:portal:docs/kb/events/2026-11-20-checkpoint');
  });
  it('the exact file wins even when the folder has several writers', () => {
    expect(editorUnits(day([old('o1', `${EV}/minutes.md`), old('o2', `${EV}/third.md`)]))[0].key).toBe('editor:portal#o1');
  });
  it('an old writer that also runs today → merged into its session, not a review row', () => {
    const c = consolidate({ ...none, heartbeats: review(10, 10, 10), prompts: [{ ts: t(9, 0), session: 'o1', cwd: '/w', text: 'continue' }], writes: [old('o1', `${EV}/minutes.md`)] });
    expect(editorUnits(c)).toHaveLength(0);
    expect(c.units.find((u) => u.key === 'session:o1')?.reviews?.[0].minutes).toBe(10);
  });
  it('the same stored writes give the same units (re-split)', () => {
    const w = [old('o1', `${EV}/minutes.md`)];
    expect(JSON.stringify(day(w).units)).toBe(JSON.stringify(day(w).units));
  });
});
