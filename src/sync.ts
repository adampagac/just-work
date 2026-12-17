import * as fs from 'fs';
import * as path from 'path';
import { appendJsonl, readJson, readJsonl } from './store';
import { Issue, Precedent } from './types';

/**
 * What the person taught the extension — MR → task links and corrections from Close the day — lives in VS Code's
 * global state, which Settings Sync carries to every machine signed in to the same account. Outside VS Code
 * (scripts) and before migration the old files in the storage folder are used.
 */
export interface KV {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void> | Promise<void> | void;
}

export const MR_LINKS_KEY = 'worklog.mrLinks';
export const PRECEDENTS_KEY = 'worklog.precedents';
export const SYNC_KEYS = [MR_LINKS_KEY, PRECEDENTS_KEY];
const MAX_PRECEDENTS = 200;

export type MrLinks = Record<string, Issue & { at?: string }>;

let state: KV | undefined;
/** Set once at activation (the extension's globalState). */
export function useSyncedState(kv: KV | undefined) {
  state = kv;
}

const linksFile = (root: string) => path.join(root, 'mr-links.json');
const precedentsFile = (root: string) => path.join(root, 'precedents.jsonl');

export function readMrLinks(root: string, kv: KV | undefined = state): MrLinks {
  return kv?.get<MrLinks>(MR_LINKS_KEY) ?? readJson<MrLinks>(linksFile(root)) ?? {};
}

export function setMrLink(root: string, key: string, issue: Issue, kv: KV | undefined = state) {
  const next = { ...readMrLinks(root, kv), [key]: { ...issue, at: new Date().toISOString() } };
  if (kv) void kv.update(MR_LINKS_KEY, next);
  else fs.writeFileSync(linksFile(root), JSON.stringify(next, null, 2));
}

export function readPrecedents(root: string, max = 40, kv: KV | undefined = state): Precedent[] {
  const list = kv?.get<Precedent[]>(PRECEDENTS_KEY) ?? readJsonl<Precedent>(root, 'precedents');
  return list.slice(-max);
}

export function addPrecedent(root: string, p: Precedent, kv: KV | undefined = state) {
  if (kv) void kv.update(PRECEDENTS_KEY, [...readPrecedents(root, MAX_PRECEDENTS, kv), p].slice(-MAX_PRECEDENTS));
  else appendJsonl(precedentsFile(root), p);
}

const precedentKey = (p: Precedent) => `${p.date}|${p.kind}|${p.from}|${p.to}|${p.evidence}`;

/**
 * Once per activation: merge the files of this machine into the synced state. MR links: per key the latest wins
 * (a file entry dates from the file's time). Corrections: union, oldest first, the most recent 200 kept.
 */
export async function migrateToSynced(root: string, kv: KV) {
  const fileLinks = readJson<MrLinks>(linksFile(root)) ?? {};
  let fileTime = new Date(0).toISOString();
  try {
    fileTime = fs.statSync(linksFile(root)).mtime.toISOString();
  } catch {
    // no file
  }
  const links: MrLinks = { ...(kv.get<MrLinks>(MR_LINKS_KEY) ?? {}) };
  for (const [k, v] of Object.entries(fileLinks)) {
    const fileEntry = { ...v, at: v.at ?? fileTime };
    if (!links[k] || (links[k].at ?? '') < fileEntry.at) links[k] = fileEntry;
  }
  const seen = new Map<string, Precedent>();
  for (const p of [...(kv.get<Precedent[]>(PRECEDENTS_KEY) ?? []), ...readJsonl<Precedent>(root, 'precedents')]) seen.set(precedentKey(p), p);
  const precedents = [...seen.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_PRECEDENTS);
  await kv.update(MR_LINKS_KEY, links);
  await kv.update(PRECEDENTS_KEY, precedents);
}

/** At activation: use the synced state, register its keys with Settings Sync, merge this machine's files once. */
export async function registerSync(ctx: { globalState: KV & { setKeysForSync(keys: readonly string[]): void } }, root: string) {
  useSyncedState(ctx.globalState);
  ctx.globalState.setKeysForSync(SYNC_KEYS);
  await migrateToSynced(root, ctx.globalState);
}
