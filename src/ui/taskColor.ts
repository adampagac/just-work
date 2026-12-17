import * as fs from 'fs';
import * as path from 'path';
import { readJson, writeJson } from '../store';
import { Issue, issueRef } from '../types';

/**
 * A task shows its epic's colour, the same in the sidebar, the task picker and the review; a task without an epic
 * is neutral grey, so a colour always means an epic.
 * Theme colours, so they read on light, dark and high-contrast themes. Red is left out: it reads as an error.
 */
export const TASK_COLORS = [
  'charts.blue',
  'charts.green',
  'charts.purple',
  'charts.orange',
  'charts.yellow',
  'terminal.ansiCyan',
  'terminal.ansiMagenta',
] as const;
type ColorId = (typeof TASK_COLORS)[number];

/**
 * Epic colours are kept by Just work itself (colors.json): an epic gets the least used colour when first seen and keeps it.
 * The file also remembers each task's epic, so time entries and reviews (which carry no epic) still find the colour.
 */
interface ColorRegister {
  epics: Record<string, ColorId>;
  issues: Record<string, string>; // path#iid → epic key
  titles: Record<string, string>; // epic key → epic title (shown when hovering the colour)
}
let reg: ColorRegister = { epics: {}, issues: {}, titles: {} };
let regFile: string | undefined;
let regMtime = 0;

/** iid and title: the same key from cached tasks (before 1.6.4 without the epic's global id) and from fresh ones. */
const epicKey = (e: NonNullable<Issue['epic']>) => `${e.iid}:${e.title}`;

/** Loads the register (activation) or re-reads it when another window changed it; cheap when nothing changed. */
export function syncColors(root: string) {
  regFile = path.join(root, 'colors.json');
  let m = 0;
  try {
    m = fs.statSync(regFile).mtimeMs;
  } catch {
    return;
  }
  if (m === regMtime) return;
  regMtime = m;
  const r = readJson<Partial<ColorRegister>>(regFile);
  reg = { epics: r?.epics ?? {}, issues: r?.issues ?? {}, titles: r?.titles ?? {} };
}

/** Records the epic of each issue and gives new epics a colour; writes only when something changed. */
export function learnEpics(root: string, issues: Pick<Issue, 'project' | 'iid' | 'epic'>[]) {
  syncColors(root);
  let changed = false;
  for (const i of issues) {
    if (!i.epic) continue;
    const k = epicKey(i.epic);
    if (!reg.epics[k]) {
      const used = new Map<ColorId, number>(TASK_COLORS.map((c) => [c, 0]));
      for (const c of Object.values(reg.epics)) used.set(c, (used.get(c) ?? 0) + 1);
      reg.epics[k] = [...TASK_COLORS].sort((a, b) => used.get(a)! - used.get(b)!)[0];
      changed = true;
    }
    if (reg.issues[issueRef(i)] !== k) (reg.issues[issueRef(i)] = k), (changed = true);
    if (reg.titles[k] !== i.epic.title) (reg.titles[k] = i.epic.title), (changed = true);
  }
  if (changed && regFile) {
    writeJson(regFile, reg);
    regMtime = fs.statSync(regFile).mtimeMs;
  }
}

type TaskIssue = Pick<Issue, 'project' | 'iid'> & { epic?: Issue['epic'] };

const epicOf = (issue: TaskIssue) => (issue.epic ? epicKey(issue.epic) : reg.issues[issueRef(issue)]);

/** Theme colour id of the task's epic; undefined without an epic or without a task (grey then). */
export const taskColorId = (issue?: TaskIssue): ColorId | undefined => {
  const k = issue && epicOf(issue);
  return k ? reg.epics[k] : undefined;
};

/** The task's epic title, undefined without an epic. */
export const epicTitle = (issue?: TaskIssue): string | undefined => {
  const k = issue && epicOf(issue);
  return k ? (issue?.epic?.title ?? reg.titles[k]) : undefined;
};

/** CSS colour for a webview: the theme variable of the task's colour, or the panel border for no task. */
export const taskCssColor = (issue?: TaskIssue) => {
  const id = taskColorId(issue);
  return id ? `var(--vscode-${id.replace('.', '-')})` : 'var(--vscode-panel-border)';
};
