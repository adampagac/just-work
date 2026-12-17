import * as fs from 'fs';
import * as path from 'path';
import { localDate } from '../time';

/**
 * Deletes raw data older than `days` (0 = keep forever): whole day folders and the per-day calendar files.
 * Learning and caches stay: precedents, recent tasks, MR links and suggestions, task caches, the timer state.
 * Returns what was deleted.
 */
export function cleanOldData(root: string, days: number, today = localDate()): string[] {
  if (!days || days <= 0) return [];
  const limit = new Date(`${today}T12:00:00`);
  limit.setDate(limit.getDate() - days);
  const oldest = localDate(limit); // dates before this one go
  const deleted: string[] = [];
  const daysDir = path.join(root, 'days');
  if (fs.existsSync(daysDir)) {
    for (const d of fs.readdirSync(daysDir)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= oldest) continue;
      fs.rmSync(path.join(daysDir, d), { recursive: true, force: true });
      deleted.push(`days/${d}`);
    }
  }
  if (fs.existsSync(root)) {
    for (const f of fs.readdirSync(root)) {
      const m = /^(meetings|calendar-meta|calendar-problem)-(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
      if (!m || m[2] >= oldest) continue;
      fs.rmSync(path.join(root, f), { force: true });
      deleted.push(f);
    }
  }
  return deleted;
}
