import * as fs from 'fs';
import * as path from 'path';
import { dayDir, writeJson } from '../store';
import { localDate } from '../time';
import { todayTotals } from '../ui/dayTotal';

export interface PendingDay {
  date: string;
  minutes: number;
  /** Set when part of the day was pushed: only the rest since then is open. */
  since?: string;
}

/**
 * Earlier days with open tracked time (never pushed, or tracked after their last push) not marked "not a work day".
 * Looks back `maxDays`; days under 15 min are ignored (a stray window focus is not a work day).
 */
export function pendingDays(root: string, personalPathPatterns: string[], idleMinutes: number, today = localDate(), maxDays = 14): PendingDay[] {
  const days = path.join(root, 'days');
  if (!fs.existsSync(days)) return [];
  const oldest = new Date(`${today}T12:00:00`);
  oldest.setDate(oldest.getDate() - maxDays);
  const out: PendingDay[] = [];
  for (const date of fs.readdirSync(days).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= today || date < localDate(oldest)) continue;
    const dir = dayDir(root, date);
    if (fs.existsSync(path.join(dir, 'skipped.json'))) continue;
    const t = todayTotals(root, personalPathPatterns, idleMinutes, new Date(`${date}T23:59:59`));
    if (t.totalMinutes >= 15) out.push({ date, minutes: t.totalMinutes, ...(t.sealedAt ? { since: t.sealedAt } : {}) });
  }
  return out;
}

export const skipDay = (root: string, date: string) => writeJson(path.join(dayDir(root, date), 'skipped.json'), { at: new Date().toISOString() });

/** As the computer writes dates (see ui/locale.ts). */
export { dayLabel } from '../ui/locale';
