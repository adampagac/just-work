export interface Heartbeat {
  ts: string;
  window: string;
  workspace?: string;
  folder?: string; // path of the window's first workspace folder (personal-folder check)
  file?: string;
  ctx?: { rel: string; name: string }; // editor context of the active file (absent while Mail/Browser is in front)
  terminal?: string;
  focused: boolean;
  active: boolean;
}

export interface Prompt {
  ts: string;
  session: string;
  title?: string;
  cwd: string;
  text: string;
}

export interface Meeting {
  id: string;
  start: string;
  end: string;
  summary: string;
  attendees: string[];
  personal: boolean;
  attended: boolean;
}

export interface Issue {
  id: number; // the tracker's stable global id (reference: GitLab issue id; Everhour task "gl:" + id)
  iid: number;
  project: string; // path_with_namespace
  title: string;
  assignees?: string[];
  webUrl?: string; // the tracker's web address of the issue
  epic?: { id?: number; iid: number; title: string }; // the epic the issue belongs to; decides its colour
}

export interface SlotSession {
  session: string;
  title?: string;
  cwd: string;
  prompts: string[];
}

export interface Slot {
  start: string; // HH:MM local
  minutes: number; // union of meeting and work minutes
  meetingMinutes: number;
  workMinutes: number;
  meeting?: string;
  sessions: SlotSession[];
  workspaces: string[];
  timerTask?: string; // ref the timer ran on for most of the slot
  timerSource?: 'manual' | 'auto' | 'meeting';
  timerNote?: string; // the person's own note on that time entry
}

export type Confidence = 'high' | 'medium' | 'low';

export interface Entry {
  key: string;
  issue: Issue;
  minutes: number; // raw, before rounding
  confidence: Confidence;
  reason: string;
  summary: string;
  kind: 'work' | 'meeting' | 'manual' | 'prep';
  meetingId?: string;
  struck?: boolean;
  fixed?: boolean; // duration set by the person in the review: counted as entered
}

/** A fallback issue and, in the user's words, what belongs on it. */
export interface Fallback {
  ref: string;
  purpose: string;
}

/** A correction the user made in the review; later splits learn from these. */
export interface Precedent {
  date: string;
  kind: Entry['kind'];
  evidence: string;
  from: string;
  to: string;
}

export const issueRef = (i: Pick<Issue, 'project' | 'iid'>) => `${i.project}#${i.iid}`;
