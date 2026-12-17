import { dayLabel, PendingDay } from '../day/pending';

/** What needs the person, counted once and shown in three places: the panel, the activity-bar badge and the status bar. */
export interface NeedsYou {
  count: number;
  reasons: string[];
}

export const NO_NEEDS: NeedsYou = { count: 0, reasons: [] };

/**
 * Unclosed earlier days, a missing issue-tracker token, and a calendar that could not be loaded today at all.
 * Sessions without a task are not here: Claude assigns them at Close the day.
 */
export function needsYou(inp: { pending: PendingDay[]; tokenMissing: boolean; calendarProblem?: { error: string }; meetingsLoaded: boolean }): NeedsYou {
  const reasons = [
    ...inp.pending.map((d) => `${dayLabel(d.date)} not closed`),
    ...(inp.tokenMissing ? ['Issue-tracker token missing'] : []),
    ...(inp.calendarProblem && !inp.meetingsLoaded ? ["today's calendar could not be loaded"] : []),
  ];
  return { count: reasons.length, reasons };
}
