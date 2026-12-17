import * as path from 'path';

/**
 * What the person works on in the editor (reviewing one meeting's files must not fall into one "Editor · <workspace>"
 * pile). The context is the open file's nearest meaningful folder: folders whose names say nothing about the work are
 * skipped on the way up to the workspace folder. GENERIC is a heuristic for common layouts (numbered outputs, inputs,
 * temp or archive folders, xx-temp, version folders like v2, reviews); adjust it to your team's folder conventions.
 */
export interface EditorContext {
  rel: string; // folder relative to the workspace folder: part of the unit key
  name: string; // that folder's name: the unit title
}

const GENERIC = /^(\d{2}-(outputs|miscs|temp|inputs|archive)|xx-temp|v\d+|reviews?)$/i;
const MAX_TITLE = 48;

export function editorContext(file: string | undefined, workspaceRoot: string | undefined): EditorContext | undefined {
  if (!file || !workspaceRoot) return undefined;
  const root = path.resolve(workspaceRoot);
  let dir = path.dirname(path.resolve(file));
  if (dir !== root && !dir.startsWith(root + path.sep)) return undefined; // outside the workspace folder
  while (dir !== root && GENERIC.test(path.basename(dir))) dir = path.dirname(dir);
  if (dir === root) return undefined; // file at the workspace root: the workspace itself is the context
  return { rel: path.relative(root, dir), name: path.basename(dir) };
}

/** The nearest meaningful folder of a file, without a workspace root (for files named in transcripts and heartbeats). */
export function contextDir(file: string): string {
  let dir = path.dirname(path.resolve(file));
  while (GENERIC.test(path.basename(dir)) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  return dir;
}

export const editorKey = (ws: string, ctx?: EditorContext) => (ctx ? `editor:${ws}:${ctx.rel}` : `editor:${ws}`);

export const editorTitle = (ws: string, ctx?: EditorContext) =>
  ctx ? `Editor · ${ctx.name.length > MAX_TITLE ? `${ctx.name.slice(0, MAX_TITLE - 1)}…` : ctx.name}` : `Editor · ${ws}`;
