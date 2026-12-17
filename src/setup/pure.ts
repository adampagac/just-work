import * as path from 'path';
import { Fallback } from '../types';

/**
 * Where to look for the Claude Code binary, in order: what the login shell resolves (absolute paths only — an alias
 * is not a path), then the usual install locations. No duplicates.
 */
export function claudeCandidates(home: string, fromShell: string[] = []): string[] {
  const list = [
    ...fromShell.map((s) => s.trim()).filter((s) => s.startsWith('/')),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
    path.join(home, '.claude/local/claude'),
    path.join(home, '.npm-global/bin/claude'),
    path.join(home, '.local/bin/claude'),
  ];
  return [...new Set(list)];
}

/** The fallback list after a new choice: chosen refs in the order given, each keeping its earlier purpose unless a new one is given. */
export function mergeFallbacks(existing: Fallback[], chosenRefs: string[], purposes: Record<string, string>): Fallback[] {
  const old = new Map(existing.map((f) => [f.ref, f.purpose]));
  return chosenRefs.map((ref) => ({ ref, purpose: (purposes[ref] ?? old.get(ref) ?? '').trim() }));
}

/** Projects to pre-select: those already in the settings, matched case-insensitively. */
export function preselectProjects(all: string[], current: string[]): Set<string> {
  const want = new Set(current.map((c) => c.toLowerCase()));
  return new Set(all.filter((p) => want.has(p.toLowerCase())));
}

/** "a, b ,,c" → ["a", "b", "c"] */
export const splitList = (v: string) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
