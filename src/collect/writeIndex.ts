/** INTEGRATION — which agent session wrote which file, read from the agent's transcripts. See collect/transcripts.ts. */
import * as fs from 'fs';
import * as path from 'path';
import { contextDir } from '../focus/editorContext';
import { readJson, writeJson } from '../store';
import { parseNamedFiles, parseWrites, sessionInfo, Write } from './transcripts';

/**
 * Which Claude session wrote which file, over the whole history (weeks-old artefacts opened
 * today are linked to the session that produced them). Claude keeps transcripts ~30 days; the index keeps its entries
 * after that. A transcript whose size or mtime changed is re-parsed whole (they only grow); subagent transcripts
 * (`<project>/<session>/subagents/*.jsonl`) count to the parent session. Personal folders are never stored.
 */
export interface WriteIndex {
  v: 1;
  files: Record<string, { session: string; ts: string }[]>; // per written file, oldest first
  names?: Record<string, { session: string; ts: string }[]>; // per file NAME a session wrote or named in a shell command
  sessions: Record<string, { title?: string; firstPrompt?: string; cwd?: string }>;
  transcripts: Record<string, { mtime: number; size: number }>;
}

const MAX_WRITERS = 20;
const file = (root: string) => path.join(root, 'writes-index.json');
const empty = (): WriteIndex => ({ v: 1, files: {}, sessions: {}, transcripts: {} });

export const readIndex = (root: string): WriteIndex => {
  const i = readJson<WriteIndex>(file(root));
  return i?.v === 1 ? i : empty();
};

/** Transcripts with their session id: top level `<session>.jsonl`, subagents → the parent session. */
function transcripts(projectsDir: string): { path: string; session: string; top: boolean }[] {
  const out: { path: string; session: string; top: boolean }[] = [];
  if (!fs.existsSync(projectsDir)) return out;
  for (const proj of fs.readdirSync(projectsDir)) {
    const dir = path.join(projectsDir, proj);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      if (f.endsWith('.jsonl')) out.push({ path: p, session: f.replace(/\.jsonl$/, ''), top: true });
      else {
        const subs = path.join(p, 'subagents');
        if (fs.existsSync(subs)) for (const s of fs.readdirSync(subs)) if (s.endsWith('.jsonl')) out.push({ path: path.join(subs, s), session: f, top: false });
      }
    }
  }
  return out;
}

/** Brings the index up to date (only changed transcripts); yields between files so the extension host stays responsive. */
export async function updateIndex(root: string, projectsDir: string, personalPatterns: string[]): Promise<WriteIndex> {
  const personal = personalPatterns.map((p) => new RegExp(p));
  const isPersonal = (p?: string) => !!p && personal.some((r) => r.test(p));
  const idx = readIndex(root);
  let changed = false;
  const list = transcripts(projectsDir).sort((a, b) => Number(b.top) - Number(a.top)); // top level first: cwd known for subagents
  for (const t of list) {
    let st: fs.Stats;
    try {
      st = fs.statSync(t.path);
    } catch {
      continue;
    }
    const known = idx.transcripts[t.path];
    if (known && known.mtime === st.mtimeMs && known.size === st.size) continue;
    const text = fs.readFileSync(t.path, 'utf8');
    if (t.top) {
      const info = sessionInfo(text);
      if (!isPersonal(info.cwd)) idx.sessions[t.session] = info;
    }
    if (!isPersonal(idx.sessions[t.session]?.cwd)) {
      const put = (map: Record<string, { session: string; ts: string }[]>, key: string, w: Write) => {
        const list = (map[key] ??= []);
        if (list.some((x) => x.session === w.session && x.ts === w.ts)) return;
        list.push({ session: w.session, ts: w.ts });
        list.sort((a, b) => a.ts.localeCompare(b.ts));
        if (list.length > MAX_WRITERS) list.splice(0, list.length - MAX_WRITERS);
      };
      idx.names ??= {};
      for (const w of parseWrites(text, t.session)) {
        if (isPersonal(w.file)) continue;
        put(idx.files, w.file, w);
        put(idx.names, path.basename(w.file), w);
      }
      for (const w of parseNamedFiles(text, t.session)) put(idx.names, w.file, w);
    }
    idx.transcripts[t.path] = { mtime: st.mtimeMs, size: st.size };
    changed = true;
    await new Promise((r) => setImmediate(r));
  }
  if (changed) writeJson(file(root), idx);
  return idx;
}

/**
 * Writers for the files opened today: every writer of each file itself, plus — when ONE session alone ever wrote that
 * file's folder — that session's writes there (a folder written by several sessions is no evidence). With the
 * session's name and first prompt, for the review row.
 */
export function writersFor(idx: WriteIndex, opened: string[]): Write[] {
  const byDir = new Map<string, { file: string; session: string; ts: string }[]>();
  for (const [f, ws] of Object.entries(idx.files)) {
    const d = contextDir(f);
    const arr = byDir.get(d) ?? [];
    for (const w of ws) arr.push({ file: f, ...w });
    byDir.set(d, arr);
  }
  const out = new Map<string, Write>();
  const add = (w: { file: string; session: string; ts: string }) => {
    const s = idx.sessions[w.session] ?? {};
    out.set(`${w.session}|${w.ts}|${w.file}`, { session: w.session, file: w.file, ts: w.ts, title: s.title, firstPrompt: s.firstPrompt });
  };
  // Folders in which each file name occurs among written files: a name found in several folders identifies nothing.
  const dirsOfName = new Map<string, Set<string>>();
  for (const f of Object.keys(idx.files)) {
    const n = path.basename(f);
    (dirsOfName.get(n) ?? dirsOfName.set(n, new Set()).get(n)!).add(path.dirname(f));
  }
  for (const f of new Set(opened)) {
    const byPath = idx.files[f] ?? [];
    byPath.forEach((w) => add({ file: f, ...w }));
    // By name (written elsewhere and moved, or written by a script): only an unambiguous name, only without a path writer.
    const name = path.basename(f);
    const ambiguous = [...(dirsOfName.get(name) ?? [])].some((d) => d !== path.dirname(f));
    if (!byPath.length && !ambiguous) (idx.names?.[name] ?? []).forEach((w) => add({ file: f, ...w }));
    const inDir = byDir.get(contextDir(f)) ?? [];
    if (new Set(inDir.map((w) => w.session)).size === 1) inDir.forEach(add);
  }
  return [...out.values()];
}
