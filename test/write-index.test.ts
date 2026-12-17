import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { readIndex, updateIndex, writersFor } from '../src/collect/writeIndex';

const line = (o: unknown) => JSON.stringify(o);
const prompt = (text: string, cwd: string) => line({ type: 'user', timestamp: '2026-11-03T08:00:00Z', cwd, message: { content: text } });
const write = (file: string, ts: string) => line({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file } }] } });

describe('write index (history of who wrote which file)', () => {
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-idx-'));
    const projects = path.join(root, 'projects', '-w');
    fs.mkdirSync(path.join(projects, 'a', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(projects, 'a.jsonl'), [line({ type: 'custom-title', customTitle: 'minutes' }), prompt('post-process', '/w/shop'), write('/w/shop/ev/minutes.md', '2026-11-03T08:05:00Z')].join('\n') + '\n');
    fs.writeFileSync(path.join(projects, 'a', 'subagents', 'agent-x.jsonl'), write('/w/shop/ev/actions.md', '2026-11-03T08:06:00Z') + '\n');
    fs.writeFileSync(path.join(projects, 'p.jsonl'), [prompt('private', '/Users/me/personal'), write('/Users/me/personal/diary.md', '2026-11-03T09:00:00Z')].join('\n') + '\n');
    return { root, dir: path.join(root, 'projects') };
  };
  it('indexes writes with the session name and first prompt; subagents count to the parent; personal folders never stored', async () => {
    const { root, dir } = setup();
    const idx = await updateIndex(root, dir, ['/personal']);
    expect(Object.keys(idx.files).sort()).toEqual(['/w/shop/ev/actions.md', '/w/shop/ev/minutes.md']);
    expect(idx.files['/w/shop/ev/actions.md'][0].session).toBe('a');
    expect(idx.sessions.a).toMatchObject({ title: 'minutes', firstPrompt: 'post-process' });
    expect(idx.sessions.p).toBeUndefined();
  });
  it('keeps entries after Claude deletes the transcript; a grown transcript adds only new writes', async () => {
    const { root, dir } = setup();
    await updateIndex(root, dir, []);
    fs.appendFileSync(path.join(dir, '-w', 'a.jsonl'), write('/w/shop/ev/minutes.md', '2026-11-04T08:00:00Z') + '\n');
    let idx = await updateIndex(root, dir, []);
    expect(idx.files['/w/shop/ev/minutes.md']).toHaveLength(2);
    fs.rmSync(path.join(dir, '-w', 'a.jsonl'));
    idx = await updateIndex(root, dir, []);
    expect(readIndex(root).files['/w/shop/ev/minutes.md']).toHaveLength(2);
  });
  it('writersFor: writers of the opened file, plus the folder when one session alone wrote it', async () => {
    const { root, dir } = setup();
    const idx = await updateIndex(root, dir, []);
    const w = writersFor(idx, ['/w/shop/ev/notes.md']);
    expect(w.map((x) => path.basename(x.file)).sort()).toEqual(['actions.md', 'minutes.md']);
    expect(w[0]).toMatchObject({ session: 'a', title: 'minutes', firstPrompt: 'post-process' });
  });
});

describe('link by file name (written by a script, or moved later)', () => {
  const bash = (cmd: string, ts: string) => line({ type: 'assistant', timestamp: ts, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: cmd } }] } });
  it('a session that named the file in a shell command is its writer when no path writer exists and the name is unambiguous', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-idx-'));
    const projects = path.join(root, 'projects', '-w');
    fs.mkdirSync(projects, { recursive: true });
    fs.writeFileSync(path.join(projects, 's.jsonl'), [prompt('test scenarios', '/w/shop'), bash('cd /w/shop/04; python3 gen.py > 03-temp/v1/login-test-scenarios.log.adoc', '2026-11-18T14:58:00Z')].join('\n') + '\n');
    fs.writeFileSync(path.join(projects, 'r.jsonl'), [prompt('readme', '/w/shop'), write('/w/shop/a/README.md', '2026-11-18T10:00:00Z'), write('/w/shop/b/README.md', '2026-11-18T10:01:00Z')].join('\n') + '\n');
    const idx = await updateIndex(root, path.join(root, 'projects'), []);
    const moved = '/w/shop/10-verification/03-temp/v01/login/login-test-scenarios.log.adoc';
    expect(writersFor(idx, [moved]).map((w) => w.session)).toEqual(['s']);
    expect(writersFor(idx, ['/w/shop/c/README.md'])).toEqual([]); // README.md in several folders: no link by name
  });
});
