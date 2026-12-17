import { Issue } from '../types';

export type Source = 'manual' | 'auto' | 'meeting';

/** What the timer runs on: a GitLab issue or a calendar meeting (resolved to an issue at day close). */
export interface TaskRef {
  ref: string; // path#iid or meeting:<id>
  title: string;
  issue?: Issue;
  meetingId?: string;
  /** Started by the meeting-start trigger, not by the person: it covers only the calendar slot. */
  autoStarted?: boolean;
}

export interface TimerState {
  status: 'idle' | 'running' | 'paused';
  task?: TaskRef;
  since?: string;
  source?: Source;
  pausedManually: boolean;
  previous?: { task: TaskRef; source: Source };
  /** Set when the change came from outside VS Code (the timer command); VS Code windows then notify. */
  origin?: 'cli';
}

export type Action =
  | { type: 'start'; at: string; task: TaskRef; source: Source }
  | { type: 'pause'; at: string; manual: boolean }
  | { type: 'resume'; at: string; source?: Source }
  | { type: 'stop'; at: string };

export const initialState: TimerState = { status: 'idle', pausedManually: false };

/** Pure transitions. Returns the same object when the action changes nothing or is blocked. */
export function reduce(s: TimerState, a: Action): TimerState {
  switch (a.type) {
    case 'start': {
      if (s.status === 'running' && s.task?.ref === a.task.ref) return s;
      const previous =
        a.source === 'meeting' && s.status === 'running' && s.task && s.source
          ? { task: s.task, source: s.source }
          : a.source === 'meeting'
            ? s.previous
            : undefined;
      return { status: 'running', task: a.task, since: a.at, source: a.source, pausedManually: false, previous };
    }
    case 'pause':
      if (s.status !== 'running') return s;
      return { ...s, status: 'paused', since: a.at, pausedManually: a.manual };
    case 'resume':
      if (s.status === 'running' || !s.task) return s;
      return { ...s, status: 'running', since: a.at, source: a.source ?? 'manual', pausedManually: false };
    case 'stop':
      if (s.status === 'idle') return s;
      return { ...initialState, since: a.at }; // since = when it stopped (grace for auto-resume)
  }
}

/** An automatic trigger may start this task if it would change something, also over a manual pause. */
export const canAutoStart = (s: TimerState, task: TaskRef) => !(s.status === 'running' && s.task?.ref === task.ref);

/** Placeholder when work starts before a task is chosen; the day close decides. */
export const UNASSIGNED: TaskRef = { ref: 'unassigned', title: 'Task not chosen' };
