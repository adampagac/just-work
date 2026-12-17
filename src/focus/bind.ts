import * as path from 'path';
import { readJson, writeJson } from '../store';

/** Terminal process id → Claude session id, and session title → session id, learned while the person works. */
export interface Bindings {
  byPid: Record<string, { session: string; at: string }>;
  byTitle: Record<string, string>;
}

const MAX_AGE_MS = 2 * 86_400_000; // process ids are reused across restarts

export const bindingsFile = (root: string) => path.join(root, 'bindings.json');
export const readBindings = (root: string): Bindings => readJson<Bindings>(bindingsFile(root)) ?? { byPid: {}, byTitle: {} };

export function sessionForPid(b: Bindings, pid: number | undefined, now = Date.now()): string | undefined {
  const hit = pid === undefined ? undefined : b.byPid[String(pid)];
  return hit && now - new Date(hit.at).getTime() < MAX_AGE_MS ? hit.session : undefined;
}

export function bindPid(root: string, pid: number, session: string) {
  const b = readBindings(root);
  if (b.byPid[String(pid)]?.session === session) return;
  b.byPid[String(pid)] = { session, at: new Date().toISOString() };
  writeJson(bindingsFile(root), b);
}

export function bindTitle(root: string, title: string, session: string) {
  const b = readBindings(root);
  if (b.byTitle[title] === session) return;
  b.byTitle[title] = session;
  writeJson(bindingsFile(root), b);
}

/** A prompt may bind the active terminal only when the terminal's folder (if known) is the prompt's folder. */
export const cwdMatches = (terminalCwd: string | undefined, promptCwd: string) =>
  !terminalCwd || !promptCwd || path.resolve(terminalCwd) === path.resolve(promptCwd);
