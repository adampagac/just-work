/**
 * INTEGRATION BOUNDARY — agent session transcripts (reference: Claude Code, ~/.claude/projects/<project>/<session>.jsonl).
 * Together with promptWatch.ts, writeIndex.ts and focus/sessionPid.ts this is everything that reads the agent's files.
 * Another agent: produce the same outputs (prompts typed with timestamps, files written per session) from its logs.
 * See AGENTS.md → "Swap the agent".
 */
import * as fs from 'fs';
import * as path from 'path';
import { localDate } from '../time';
import { Prompt } from '../types';
import { TaskRef } from '../timer/state';

// The only module that knows the Claude Code transcript format. It is not a public contract:
// if parsing breaks, the day close loses the Claude signal, never invents hours.

const HANDBACK = 'Another Claude session sent a message';

/** A prompt the user typed: not a tool result, subagent record, system wrapper or hand-back. */
export function isTypedPrompt(r: any): boolean {
  if (r?.type !== 'user' || r.isSidechain || r.isMeta) return false;
  if (r.entrypoint === 'sdk-cli') return false; // headless `claude -p` (Close day's own calls, scripts): nobody typed it
  const c = r.message?.content;
  if (typeof c !== 'string') return false;
  const t = c.trimStart();
  return t.length > 0 && !t.startsWith('<') && !t.startsWith(HANDBACK);
}

/**
 * Timestamp of the first typed prompt in a session file, read from the start in chunks until found (it sits near
 * the top, so even large transcripts cost one or two reads). Undefined when the file has none (yet).
 */
export function firstTypedPromptTs(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const chunk = Buffer.alloc(256_000);
    let pos = 0;
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) return undefined;
      pos += n;
      const lines = (rest + chunk.toString('utf8', 0, n)).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const r = JSON.parse(line);
          if (isTypedPrompt(r)) return r.timestamp;
        } catch {
          // not a JSON line
        }
      }
    }
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** Typed prompts on a local date, from top-level session files (subagent folders are skipped). */
/** A file a Claude session wrote or edited (also through its subagents), from the transcript's tool calls. */
export interface Write {
  session: string;
  file: string;
  ts: string;
  /** Set when the writer comes from the history index (a session of an earlier day). */
  title?: string;
  firstPrompt?: string;
  task?: TaskRef; // the person's assignment of that session on its own day: a hint
}

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** File names in a shell command (scripts and pandoc write files too): the weakest link, by name only. */
const FILE_NAME = /[\w.-]+\.(?:adoc|md|json|jsonl|ya?ml|puml|py|ts|js|csv|txt|html|xlsx|docx|pdf)\b/g;

/** File names a session named in Bash commands (on a local date, or all). */
export function parseNamedFiles(text: string, session: string, date?: string): Write[] {
  const out: Write[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"Bash"')) continue;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type !== 'assistant' || !r.timestamp || (date && localDate(new Date(r.timestamp)) !== date)) continue;
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (c?.type !== 'tool_use' || c.name !== 'Bash' || typeof c.input?.command !== 'string') continue;
      for (const name of new Set<string>(c.input.command.match(FILE_NAME) ?? [])) out.push({ session, file: name.split('/').pop()!, ts: r.timestamp });
    }
  }
  return out;
}

/** Writes in one transcript (tool_use records of the file-writing tools), on a local date or (no date) all. */
export function parseWrites(text: string, session: string, date?: string): Write[] {
  const out: Write[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"')) continue;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type !== 'assistant' || !r.timestamp || (date && localDate(new Date(r.timestamp)) !== date)) continue;
    for (const c of Array.isArray(r.message?.content) ? r.message.content : []) {
      if (c?.type !== 'tool_use' || !WRITE_TOOLS.has(c.name)) continue;
      const file = c.input?.file_path ?? c.input?.notebook_path;
      if (typeof file === 'string' && file) out.push({ session, file, ts: r.timestamp });
    }
  }
  return out;
}

/**
 * Typed prompts and file writes on a local date. Prompts come from top-level session files only; writes also from
 * the session's subagents (`<project>/<session>/subagents/*.jsonl`, counted to the parent session).
 */
export function readDay(projectsDir: string, date: string): { prompts: Prompt[]; writes: Write[] } {
  const prompts: Prompt[] = [];
  const writes: Write[] = [];
  if (!fs.existsSync(projectsDir)) return { prompts, writes };
  const dayStart = new Date(`${date}T00:00:00`).getTime();
  const fresh = (f: string) => fs.statSync(f).mtimeMs >= dayStart;
  for (const proj of fs.readdirSync(projectsDir)) {
    const dir = path.join(projectsDir, proj);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir)) {
      const file = path.join(dir, f);
      if (f.endsWith('.jsonl')) {
        if (!fresh(file)) continue;
        const text = fs.readFileSync(file, 'utf8');
        const session = f.replace(/\.jsonl$/, '');
        prompts.push(...parseSession(text, session, date));
        writes.push(...parseWrites(text, session, date));
        continue;
      }
      const subs = path.join(file, 'subagents');
      if (!fs.existsSync(subs)) continue;
      for (const s of fs.readdirSync(subs)) {
        const sf = path.join(subs, s);
        if (s.endsWith('.jsonl') && fresh(sf)) writes.push(...parseWrites(fs.readFileSync(sf, 'utf8'), f, date));
      }
    }
  }
  return { prompts: prompts.sort((a, b) => a.ts.localeCompare(b.ts)), writes };
}

/** A session's name (/rename or summary), first typed prompt and folder, for linking its output later. */
export function sessionInfo(text: string): { title?: string; firstPrompt?: string; cwd?: string } {
  let title: string | undefined;
  let firstPrompt: string | undefined;
  let cwd: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle;
    else if (r.type === 'summary' && r.summary && !title) title = r.summary;
    if (!firstPrompt && isTypedPrompt(r)) {
      firstPrompt = String(r.message.content).replace(/\s+/g, ' ').slice(0, 200);
      cwd = r.cwd;
    }
  }
  return { title, firstPrompt, cwd };
}

export function readPrompts(projectsDir: string, date: string): Prompt[] {
  return readDay(projectsDir, date).prompts;
}

export function parseSession(text: string, session: string, date: string): Prompt[] {
  let title: string | undefined;
  const found: Prompt[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let r: any;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle;
    else if (r.type === 'summary' && r.summary && !title) title = r.summary;
    if (!r.timestamp || !isTypedPrompt(r)) continue;
    if (localDate(new Date(r.timestamp)) !== date) continue;
    found.push({ ts: r.timestamp, session, cwd: r.cwd ?? '', text: String(r.message.content).slice(0, 300) });
  }
  return found.map((p) => ({ ...p, title }));
}
