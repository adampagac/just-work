// Controls the Just work hand timer from a terminal or a Claude chat; every open VS Code window follows within a second.
// Usage: npm run timer -- status | start <#iid | t-NNN | words of the title> | pause | resume | stop | note "<text>"
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readRecent, rememberTask } from '../src/cache';
import { readSnapshot } from '../src/tracker/poller';
import { readProjectIssues } from '../src/tracker/projectIssues';
import { localDate } from '../src/time';
import { intervals } from '../src/timer/log';
import { TaskRef } from '../src/timer/state';
import { TimerStore } from '../src/timer/store';
import { issueRef } from '../src/types';
import { todayTotals } from '../src/ui/dayTotal';
import { hms } from '../src/ui/today';

function storageRoot(): string {
  if (process.env.WORKLOG_ROOT) return process.env.WORKLOG_ROOT;
  const id = 'adampagac.just-work';
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support/Code/User/globalStorage', id);
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? '', 'Code/User/globalStorage', id);
  return path.join(os.homedir(), '.config/Code/User/globalStorage', id);
}

/** The person's worklog settings from VS Code's user settings (comments and trailing commas tolerated). */
function settings(): { personal: string[]; idle: number } {
  const dir = path.join(storageRoot(), '..', '..');
  try {
    const raw = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
    const j = JSON.parse(raw);
    return { personal: j['worklog.personalPathPatterns'] ?? [], idle: j['worklog.idleMinutes'] ?? 5 };
  } catch {
    return { personal: [], idle: 5 };
  }
}

/** Candidates from the task panel cache and recent tasks. */
function tasks(root: string): TaskRef[] {
  const snap = readSnapshot(root);
  const issues = [
    ...(snap?.issues ?? []),
    ...(snap?.fallbacks ?? []),
    ...(snap?.mrs.flatMap((m) => (m.issue ? [m.issue] : [])) ?? []),
    ...readProjectIssues(root), // every open task of my projects, also other people's
  ];
  const seen = new Set<string>();
  const out: TaskRef[] = [];
  for (const t of [...issues.map((i) => ({ ref: issueRef(i), title: i.title, issue: i })), ...readRecent(root).tasks]) {
    if (!seen.has(t.ref)) seen.add(t.ref), out.push(t);
  }
  return out;
}

/** "#552" = issue number, "t-478" = task number at the start of the title, anything else = words of the title. */
export function findTask(all: TaskRef[], query: string): TaskRef[] {
  const q = query.trim();
  const iid = /^#(\d+)$/.exec(q);
  if (iid) return all.filter((t) => t.issue?.iid === Number(iid[1]));
  const tn = /^t-(\d+)$/i.exec(q);
  if (tn) return all.filter((t) => t.title.startsWith(`t-${tn[1]} `));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return all.filter((t) => words.every((w) => t.title.toLowerCase().includes(w)));
}

function status(root: string, store: TimerStore) {
  const s = store.get();
  const { personal, idle } = settings();
  const total = todayTotals(root, personal, idle).totalMinutes;
  const run = intervals(store.dayEvents(localDate()), new Date().toISOString()).find((iv) => iv.running);
  const state = s.status === 'running' ? 'running' : s.status === 'paused' ? 'paused' : 'not running';
  console.log(`Timer: ${state}${s.task && s.status !== 'idle' ? ` · ${s.task.title}` : ''}`);
  if (run) console.log(`This entry: ${hms((Date.now() - new Date(run.from).getTime()) / 1000)} since ${new Date(run.from).toTimeString().slice(0, 5)}${run.note ? ` · note: ${run.note}` : ''}`);
  console.log(`Today (all layers): ${hms(total * 60).slice(0, -3)}`);
}

function main() {
  const root = storageRoot();
  if (!fs.existsSync(root)) {
    console.error(`Just work storage not found at ${root}. Is the extension installed and was VS Code started once?`);
    process.exit(1);
  }
  const [cmd = 'status', ...rest] = process.argv.slice(2);
  const store = new TimerStore(root);
  const at = new Date().toISOString();
  try {
    if (cmd === 'status') return status(root, store);
    if (cmd === 'start') {
      const query = rest.join(' ');
      if (!query) throw new Error('start needs a task: #iid, t-NNN or words of the title');
      const hits = findTask(tasks(root), query);
      if (hits.length !== 1) {
        console.log(hits.length ? `"${query}" matches ${hits.length} tasks — be more specific:` : `No task matches "${query}". The list comes from the Just work panel (↻ there to reload).`);
        for (const h of hits.slice(0, 10)) console.log(`  ${h.ref}  ${h.title}`);
        process.exitCode = 1;
        return;
      }
      store.dispatch({ type: 'start', at, task: hits[0], source: 'manual' }, 'cli');
      rememberTask(root, hits[0]);
      return status(root, store);
    }
    if (cmd === 'pause') store.dispatch({ type: 'pause', at, manual: true }, 'cli');
    else if (cmd === 'resume') store.dispatch({ type: 'resume', at }, 'cli');
    else if (cmd === 'stop') store.dispatch({ type: 'stop', at }, 'cli');
    else if (cmd === 'note') {
      const run = intervals(store.dayEvents(localDate()), at).find((iv) => iv.running);
      if (!run) throw new Error('no running entry to put a note on');
      store.log(localDate(), { ts: at, type: 'adjust', id: run.id, note: rest.join(' ').slice(0, 300) });
    } else throw new Error(`unknown command "${cmd}" (status | start | pause | resume | stop | note)`);
    status(root, store);
  } catch (e: any) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    store.dispose();
  }
}

if (require.main === module) main();
