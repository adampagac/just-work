/** INTEGRATION — running agent CLIs and their session ids (Claude Code ~/.claude/sessions). See collect/transcripts.ts. */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Claude Code writes ~/.claude/sessions/<pid>.json for each running CLI, with its sessionId. Not a public contract:
// on any failure the session stays unknown until its first prompt, as before.
export const sessionsDir = () => path.join(os.homedir(), '.claude', 'sessions');

export interface RunningSession {
  id: string;
  /** The /rename name, when the session has one. */
  name?: string;
}

export function sessionOfPid(pid: number, dir = sessionsDir()): RunningSession | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, `${pid}.json`), 'utf8'));
    return typeof j.sessionId === 'string' ? { id: j.sessionId, ...(typeof j.name === 'string' && j.name ? { name: j.name } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** Child processes by parent pid (`ps`; empty where it is missing). */
export const processChildren = (): Promise<Map<number, number[]>> =>
  new Promise((resolve) =>
    execFile('ps', ['-A', '-o', 'pid=,ppid='], (err, out) => {
      const kids = new Map<number, number[]>();
      if (!err)
        for (const line of out.split('\n')) {
          const [pid, ppid] = line.trim().split(/\s+/).map(Number);
          if (pid && ppid >= 0) kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
        }
      resolve(kids);
    }),
  );

/** The Claude session running in a terminal: its process (the shell) or a descendant (claude). Known before any prompt. */
export async function sessionInTerminal(rootPid: number, dir = sessionsDir(), children?: Map<number, number[]>): Promise<RunningSession | undefined> {
  const kids = children ?? (await processChildren());
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length && seen.size < 50) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const s = sessionOfPid(pid, dir);
    if (s) return s;
    queue.push(...(kids.get(pid) ?? []));
  }
  return undefined;
}
