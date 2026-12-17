import { readRecent } from '../cache';
import { dayDir, readJsonl } from '../store';
import { localDate } from '../time';
import { TimerEvent } from './log';
import { TaskRef } from './state';

/** Tasks that are not issues are not offered as recent: meetings, calls, MRs and the "task later" placeholder. */
const isIssueTask = (t: TaskRef) => !t.meetingId && t.ref !== 'unassigned' && !/^(call|mr|meeting):/.test(t.ref);

export interface RecentTask {
  task: TaskRef;
  /** Timer starts on this task in the period. */
  times: number;
}

/**
 * Recent tasks for the picker: tasks started in the last `days` days, most often started first, then the most recent.
 * Counts come from the day logs (`start` events); tasks remembered in recent.json but not started in the period come last.
 */
export function recentTasks(root: string, now = new Date(), days = 14, limit = 8): RecentTask[] {
  const seen = new Map<string, { task: TaskRef; times: number; last: string }>();
  for (let i = 0; i < days; i++) {
    const date = localDate(new Date(now.getTime() - i * 86_400_000));
    for (const e of readJsonl<TimerEvent>(dayDir(root, date), 'timer')) {
      if (e.type !== 'start' || e.source === 'meeting' || !isIssueTask(e.task)) continue;
      const s = seen.get(e.task.ref);
      if (!s) seen.set(e.task.ref, { task: e.task, times: 1, last: e.ts });
      else {
        s.times++;
        if (e.ts > s.last) Object.assign(s, { task: e.task, last: e.ts });
      }
    }
  }
  const remembered = readRecent(root).tasks.filter(isIssueTask);
  const order = new Map(remembered.map((t, i) => [t.ref, i]));
  for (const t of remembered) if (!seen.has(t.ref)) seen.set(t.ref, { task: t, times: 0, last: '' });
  return [...seen.values()]
    .sort((a, b) => b.times - a.times || b.last.localeCompare(a.last) || (order.get(a.task.ref) ?? 99) - (order.get(b.task.ref) ?? 99))
    .slice(0, limit)
    .map(({ task, times }) => ({ task, times }));
}
