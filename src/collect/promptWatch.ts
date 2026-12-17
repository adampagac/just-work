/** INTEGRATION — live prompts from the agent's transcripts (Claude Code format). See collect/transcripts.ts. */
import * as fs from 'fs';
import * as path from 'path';
import { firstTypedPromptTs, isTypedPrompt } from './transcripts';

export interface LivePrompt {
  session: string; // transcript file stem = Claude session id
  cwd: string;
  text: string;
  ts: string;
  title?: string; // the session's /rename name, if it has one
  first?: boolean; // the session's first typed prompt, judged from its transcript (not from what this window saw)
}

/**
 * Calls `onPrompt` for every prompt the user types into any top-level Claude session transcript
 * (new or ongoing session). Reads only the bytes appended since the last change.
 */
export function watchPrompts(dir: string, onPrompt: (p: LivePrompt) => void): { dispose(): void } {
  const none = { dispose() {} };
  if (!fs.existsSync(dir)) return none;
  const sizes = new Map<string, number>();
  const titles = new Map<string, string | undefined>();
  const firsts = new Map<string, string | undefined>(); // transcript → timestamp of its first typed prompt
  const sizeOf = (f: string) => {
    try {
      return fs.statSync(f).size;
    } catch {
      return 0;
    }
  };
  for (const p of fs.readdirSync(dir)) {
    const sub = path.join(dir, p);
    if (!fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub)) if (f.endsWith('.jsonl')) sizes.set(path.join(sub, f), sizeOf(path.join(sub, f)));
  }
  try {
    const w = fs.watch(dir, { recursive: true }, (_, rel) => {
      if (!rel || !rel.endsWith('.jsonl') || rel.split(path.sep).length !== 2) return;
      const file = path.join(dir, rel);
      const size = sizeOf(file);
      const from = sizes.get(file) ?? 0;
      sizes.set(file, size);
      if (size <= from) return;
      let added = '';
      try {
        const fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(Math.min(size - from, 512_000));
        fs.readSync(fd, buf, 0, buf.length, from);
        fs.closeSync(fd);
        added = buf.toString('utf8');
      } catch {
        return;
      }
      const session = path.basename(file, '.jsonl');
      for (const line of added.split('\n')) {
        try {
          const r = JSON.parse(line);
          if (r.type === 'custom-title' && r.customTitle) titles.set(file, r.customTitle);
          if (isTypedPrompt(r) && Date.now() - new Date(r.timestamp).getTime() < 120_000) {
            if (!titles.has(file)) titles.set(file, customTitle(file)); // named before this window started
            if (!firsts.has(file)) firsts.set(file, firstTypedPromptTs(file));
            onPrompt({ session, cwd: r.cwd ?? '', text: String(r.message.content).slice(0, 300), ts: r.timestamp, title: titles.get(file), first: firsts.get(file) === r.timestamp });
          }
        } catch {
          // partial line at the read boundary
        }
      }
    });
    return { dispose: () => w.close() };
  } catch {
    return none; // recursive watch unsupported on this platform
  }
}

/** The latest /rename name in a transcript, if any. */
export function customTitle(file: string): string | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  let title: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.includes('"custom-title"')) continue;
    try {
      title = JSON.parse(line).customTitle || title;
    } catch {
      // not a whole record
    }
  }
  return title;
}

/** Session id whose transcript carries this custom title (named sessions), searched in recently changed files. */
export function sessionByTitle(dir: string, title: string, sinceMs = 2 * 86_400_000): string | undefined {
  if (!fs.existsSync(dir)) return undefined;
  const needle = `"customTitle":${JSON.stringify(title)}`;
  let best: { session: string; mtime: number } | undefined;
  for (const p of fs.readdirSync(dir)) {
    const sub = path.join(dir, p);
    if (!fs.statSync(sub).isDirectory()) continue;
    for (const f of fs.readdirSync(sub)) {
      if (!f.endsWith('.jsonl')) continue;
      const file = path.join(sub, f);
      const mtime = fs.statSync(file).mtimeMs;
      if (Date.now() - mtime > sinceMs || (best && mtime < best.mtime)) continue;
      if (fs.readFileSync(file, 'utf8').includes(needle)) best = { session: path.basename(f, '.jsonl'), mtime };
    }
  }
  return best?.session;
}
