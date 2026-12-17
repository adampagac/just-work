import * as path from 'path';
import { FocusInterval } from '../focus/log';
import { contextDir, editorKey, editorTitle } from '../focus/editorContext';
import { Write } from '../collect/transcripts';
import { localDate, localHM, minuteOfDay } from '../time';
import { TaskRef } from '../timer/state';
import { Heartbeat, Meeting, Prompt } from '../types';

/** One thing time was spent on: a hand-timer task, a Claude session, editor work in a folder, or a meeting. */
export interface Unit {
  key: string; // hand:<ref> | session:<id> | editor:<workspace> | meeting:<id>
  kind: 'hand' | 'session' | 'editor' | 'meeting';
  title: string;
  minutes: number;
  task?: TaskRef; // hand task, or the person's assignment of a session/editor unit
  meetingId?: string;
  notes: string[];
  prompts: string[];
  files: string[];
  cwd?: string;
  /** Tasks an automatically started timer ran on during this unit's minutes: hints, not decisions. */
  hints: { task: string; title: string; minutes: number }[];
  /** Editor minutes the person spent on files this session wrote (merged in at the day close). */
  reviews?: { folder: string; minutes: number }[];
  /** Review row: the earlier session that produced the files (not running this day). */
  writer?: { title?: string; firstPrompt?: string; date: string };
}

/** Minutes a unit owns while an attended meeting ran at the same time; the split decides who gets them. */
export interface Overlap {
  meetingId: string;
  unit: string;
  minutes: number;
}

export interface HandInterval {
  from: string;
  to: string;
  task: TaskRef;
  source: string;
  note?: string;
}

/** The person's edit of a session/editor unit in the view: a shorter duration and/or a note. */
export interface UnitEdit {
  minutes?: number;
  note?: string;
}

export interface ConsolidateInput {
  hand: HandInterval[];
  discards: { from: string; to: string }[];
  focus: FocusInterval[];
  heartbeats: Heartbeat[];
  meetings: Meeting[];
  prompts: Prompt[];
  assigns: Record<string, TaskRef>;
  unitEdits?: Record<string, UnitEdit>;
  /** Teams / browser calls detected on this machine (power assertions). */
  calls?: { from: string; to: string }[];
  /** Meetings logged in full: their whole calendar slot belongs to them, above every other layer. */
  fullMeetings?: string[];
  personalPathPatterns: string[];
  idleMinutes: number;
  /** Writing time a typed prompt stands for, before it (default 3). */
  promptMinutes?: number;
  /** Files Claude sessions wrote that day: editor minutes on them merge into the writing session (day close only). */
  writes?: Write[];
  /** Open window of the day in minutes: earlier minutes were pushed (sealed), later ones belong to the next round. */
  sinceMinute?: number;
  untilMinute?: number;
}

export interface Consolidated {
  units: Unit[];
  overlaps: Overlap[];
  totalMinutes: number;
  flags: string[];
}

const range = (from: string, to: string): [number, number] => {
  const a = minuteOfDay(new Date(from));
  const b = minuteOfDay(new Date(to)) || (new Date(to).getTime() > new Date(from).getTime() ? 24 * 60 : 0);
  return [a, Math.max(a, b)];
};

/**
 * Gives every minute of the day at most one owner, so nothing is counted twice:
 * a manually started hand timer (the person's statement) > focus unit (session/editor in focus) > window presence.
 * Inside an attended meeting (its slot, extended by an overlapping call) focus and presence give way to the meeting;
 * only typed prompts and hand timers still own minutes there, recorded as overlaps for the split.
 * Automatically started timers (branch, new session, auto-resume) own nothing; they are hints for the split.
 * A meeting-tracking hand timer extends its meeting beyond the calendar slot. An attended meeting owns the minutes
 * nobody else owns; where it overlaps an owner, an overlap is recorded. Personal folders and cut-out minutes own nothing,
 * and a personal minute does not fall through to a lower layer.
 */
export function consolidate(inp: ConsolidateInput): Consolidated {
  const personal = inp.personalPathPatterns.map((p) => new RegExp(p));
  const isPersonal = (p?: string) => !!p && personal.some((r) => r.test(p));
  const flags: string[] = [];
  const DAY = 24 * 60;
  const from0 = Math.max(0, inp.sinceMinute ?? 0);
  const to0 = Math.min(DAY, inp.untilMinute ?? DAY);

  const cut = new Set<number>();
  for (const d of inp.discards) {
    const [a, b] = range(d.from, d.to);
    for (let m = a; m < b; m++) cut.add(m);
  }

  const owner: (string | undefined)[] = new Array(DAY);
  const blocked = new Set<number>(); // personal minutes: no work owner below the hand timer
  const units = new Map<string, Unit>();
  const unit = (key: string, init: () => Omit<Unit, 'key' | 'minutes' | 'notes' | 'prompts' | 'files' | 'hints'>) => {
    let u = units.get(key);
    if (!u) units.set(key, (u = { key, minutes: 0, notes: [], prompts: [], files: [], hints: [], ...init() }));
    return u;
  };

  // Calendar slots of attended meetings, computed first: inside them only a typed prompt (or a hand timer) competes.
  const meetingAt: (string | undefined)[] = new Array(DAY);
  const callAt = new Set<number>();
  for (const c of inp.calls ?? []) {
    const [a, b] = range(c.from, c.to);
    for (let m = a; m < b; m++) callAt.add(m);
  }
  // Overlapping meetings: the one with more attendees (the real meeting, not an empty link placeholder) gets the minute.
  for (const mt of [...inp.meetings].sort((x, y) => (y.attendees?.length ?? 0) - (x.attendees?.length ?? 0))) {
    if (mt.personal || !mt.attended) continue;
    const [a, b] = range(mt.start, mt.end);
    for (let m = a; m < b; m++) meetingAt[m] ??= mt.id;
    // A call that overlaps the slot is this meeting's call: its whole length is the meeting, also past the slot
    // (overruns of 9–24 min went to Claude sessions after the auto-started timer stopped).
    for (const c of inp.calls ?? []) {
      const [ca, cb] = range(c.from, c.to);
      if (cb <= a || ca >= b) continue;
      for (let m = ca; m < cb; m++) meetingAt[m] ??= mt.id;
    }
  }

  // Personal focus first: those minutes are nobody's work, whatever window presence says.
  for (const iv of inp.focus) {
    if (!isPersonal(iv.cwd)) continue;
    const [a, b] = range(iv.from, iv.to);
    for (let m = a; m < b; m++) blocked.add(m);
  }

  // Presence from window focus (lowest): the folder of the focused window.
  let lastActive = -Infinity;
  const byMinute = new Map<number, Heartbeat>();
  for (const h of inp.heartbeats) {
    const m = minuteOfDay(new Date(h.ts));
    const prev = byMinute.get(m);
    if (!prev || (h.focused && !prev.focused) || (h.active && !prev.active)) byMinute.set(m, h);
  }
  for (const m of [...byMinute.keys()].sort((a, b) => a - b)) {
    const h = byMinute.get(m)!;
    if (!h.focused) continue;
    if (h.active) lastActive = m;
    if (m - lastActive > inp.idleMinutes || cut.has(m) || blocked.has(m)) continue;
    if (meetingAt[m]) continue; // a window merely in front during a meeting is the meeting
    if (isPersonal(h.folder) || isPersonal(h.file)) {
      blocked.add(m);
      continue;
    }
    const ws = (h.workspace ?? 'no folder').replace(/ \(Workspace\)$/, ''); // older heartbeats: VS Code's workspace-file name
    const key = editorKey(ws, h.ctx);
    owner[m] = key;
    const u = unit(key, () => ({ kind: 'editor', title: editorTitle(ws, h.ctx) }));
    if (h.file && !u.files.includes(path.basename(h.file)) && u.files.length < 10) u.files.push(path.basename(h.file));
  }

  // Prompt activity (above presence): a typed prompt means its session was being worked on — also from another
  // device while VS Code is not focused — until the next prompt in it, at most idleMinutes.
  const bySession = new Map<string, Prompt[]>();
  const named = new Set<string>();
  for (const p of inp.prompts) {
    if (isPersonal(p.cwd)) continue;
    bySession.set(p.session, [...(bySession.get(p.session) ?? []), p]);
  }
  for (const [session, ps] of bySession) {
    ps.sort((a, b) => a.ts.localeCompare(b.ts));
    const key = `session:${session}`;
    const name = [...ps].reverse().find((p) => p.title)?.title; // the latest /rename
    if (name) named.add(key);
    unit(key, () => ({ kind: 'session', title: name ?? ps[0].text.replace(/\s+/g, ' ').slice(0, 60), cwd: ps[0].cwd }));
    // A typed prompt stands for the time spent writing it: up to promptMinutes BEFORE it, never earlier than the
    // previous prompt in that session. Claude working after it is not the person's time unless VS Code has their focus.
    const write = Math.max(1, inp.promptMinutes ?? 3);
    ps.forEach((p, i) => {
      const b = Math.min(minuteOfDay(new Date(p.ts)) + 1, DAY);
      const prev = i > 0 ? minuteOfDay(new Date(ps[i - 1].ts)) + 1 : -Infinity;
      const a = Math.max(b - write, prev, 0);
      for (let m = a; m < b; m++) if (!cut.has(m) && !blocked.has(m)) owner[m] = key;
    });
  }

  // Focus needs evidence of the person at this machine: input within idleMinutes (from the window heartbeats).
  // Without any heartbeats (old data, tests) focus is taken as recorded.
  const activeAt = [...byMinute.entries()].filter(([, h]) => h.focused && h.active).map(([m]) => m).sort((x, y) => x - y);
  const present = new Set<number>();
  for (const m0 of activeAt) for (let m = m0; m <= m0 + inp.idleMinutes; m++) present.add(m);
  const checkPresence = inp.heartbeats.length > 0;

  // Focus layer (middle).
  for (const iv of inp.focus) {
    if (isPersonal(iv.cwd)) continue;
    const kind = iv.key.startsWith('session:') ? 'session' : 'editor';
    const fu = unit(iv.key, () => ({ kind, title: iv.title, cwd: iv.cwd }));
    if (iv.title && iv.title !== iv.key && !/^Claude (session|Code)$/.test(iv.title) && !named.has(iv.key)) fu.title = iv.title;
    const [a, b] = range(iv.from, iv.to);
    // During an attended meeting a session or editor in focus is not work of its own (only
    // active prompting splits meeting time; a session that merely runs, or a glance at it, is the meeting).
    for (let m = a; m < b; m++) if (!cut.has(m) && !blocked.has(m) && !meetingAt[m] && (!checkPresence || present.has(m))) owner[m] = iv.key;
  }

  // The person's edits of focus units: a shorter duration gives up the unit's latest minutes.
  for (const [key, edit] of Object.entries(inp.unitEdits ?? {})) {
    const u = units.get(key);
    if (!u) continue;
    if (edit.note) u.notes.push(edit.note);
    if (edit.minutes === undefined) continue;
    let keep = edit.minutes;
    for (let m = from0; m < to0; m++) {
      if (owner[m] !== key) continue;
      if (keep > 0) keep--;
      else owner[m] = undefined;
    }
  }

  // Hand timer (highest). Only a manual timer states the task; an automatic one is a hint.
  const hintAt: (TaskRef | undefined)[] = new Array(DAY);
  for (const iv of inp.hand) {
    const [a, b] = range(iv.from, iv.to);
    if (iv.source === 'meeting') {
      // Track on a meeting: inside its calendar slot the calendar layer counts it; outside (overrun) the timer does.
      const id = iv.task.meetingId;
      if (!id) continue;
      const mt = inp.meetings.find((x) => x.id === id);
      if (mt && !mt.attended && !(inp.fullMeetings ?? []).includes(id)) continue; // "Not attending" wins over ▶ Start
      // Overrun past the calendar slot counts when you started it yourself, or when a call was still running then;
      // a trigger-started meeting without a call covers only its calendar slot.
      for (let m = a; m < b; m++) {
        if (cut.has(m) || meetingAt[m] === id) continue;
        if (iv.task.autoStarted && !callAt.has(m)) continue;
        owner[m] = `meeting:${id}`;
        unit(`meeting:${id}`, () => ({ kind: 'meeting', title: mt?.summary ?? iv.task.title, meetingId: id }));
      }
      continue;
    }
    if (iv.task.ref === 'unassigned') {
      // Timer started without a task: it states "I am working", not on what. It fills only minutes no session,
      // editor or prompt explains (e.g. reading away from VS Code); the split assigns them like any open unit.
      if (iv.source !== 'manual') continue;
      const u = unit('hand:unassigned', () => ({ kind: 'hand', title: 'Timer · task not chosen' }));
      if (iv.note && !u.notes.includes(iv.note)) u.notes.push(iv.note);
      for (let m = a; m < b; m++) if (!cut.has(m) && !owner[m]) owner[m] = 'hand:unassigned';
      continue;
    }
    if (iv.source !== 'manual') {
      for (let m = a; m < b; m++) if (!cut.has(m)) hintAt[m] = iv.task;
      continue;
    }
    const key = `hand:${iv.task.ref}`;
    const u = unit(key, () => ({ kind: 'hand', title: iv.task.title, task: iv.task }));
    if (iv.note && !u.notes.includes(iv.note)) u.notes.push(iv.note);
    // A call or a merge request has no issue: the split assigns it; its time range helps.
    if (/^call:/.test(iv.task.ref)) {
      const span = `${iv.task.title.replace(/ \d{1,2}:\d{2}$/, '')} ${localHM(new Date(iv.from))}–${localHM(new Date(iv.to))}`;
      if (!u.notes.includes(span)) u.notes.push(span);
    }
    for (let m = a; m < b; m++) if (!cut.has(m)) owner[m] = key;
  }

  // "Log full": the person states the whole meeting was the meeting — no overlap split, nothing counted twice.
  for (const id of inp.fullMeetings ?? []) {
    const mt = inp.meetings.find((x) => x.id === id);
    if (!mt || mt.personal) continue;
    const [a, b] = range(mt.start, mt.end);
    unit(`meeting:${id}`, () => ({ kind: 'meeting', title: mt.summary, meetingId: id }));
    for (let m = a; m < b; m++) if (!cut.has(m)) owner[m] = `meeting:${id}`;
  }

  // Review of a session's output. An editor minute on file F:
  //  1. a session of this day wrote F's folder in the 2 h before → merged into that session;
  //  2. else the latest earlier writer of F itself (any day), or 3. the only session that ever wrote F's folder →
  //     merged into that session if it is a unit of this day, else a review row of that session.
  // Not when the person assigned the editor unit, edited the session's minutes, or for personal folders.
  if (inp.writes?.length) {
    const beat = new Map<number, Heartbeat>();
    for (const h of inp.heartbeats) if (h.focused && h.file) beat.set(minuteOfDay(new Date(h.ts)), h);
    const editedSession = (s: string) => inp.unitEdits?.[`session:${s}`]?.minutes !== undefined;
    const writes = inp.writes
      .filter((w) => !isPersonal(w.file) && !editedSession(w.session))
      .map((w) => ({ ...w, day: localDate(new Date(w.ts)), m: minuteOfDay(new Date(w.ts)), dir: contextDir(w.file) }));
    const latest = <T extends { ts: string }>(xs: T[]) => xs.reduce<T | undefined>((a, x) => (!a || x.ts > a.ts ? x : a), undefined);
    for (let m = 0; m < DAY; m++) {
      const o = owner[m];
      const h = beat.get(m);
      if (!o?.startsWith('editor:') || inp.assigns[o] || !h?.file || isPersonal(h.file)) continue;
      const file = h.file;
      const dir = contextDir(file);
      const today = localDate(new Date(h.ts));
      const near = writes.filter((w) => w.day === today && w.dir === dir && w.m <= m && m - w.m <= 120 && units.has(`session:${w.session}`));
      let pick = near.length ? [...near].sort((x, y) => Number(y.file === file) - Number(x.file === file) || y.m - x.m)[0] : undefined;
      if (!pick) {
        const before = writes.filter((w) => w.ts <= h.ts);
        pick = latest(before.filter((w) => w.file === file));
        if (!pick) {
          const inDir = before.filter((w) => w.dir === dir);
          if (inDir.length && new Set(inDir.map((w) => w.session)).size === 1) pick = latest(inDir);
        }
      }
      if (!pick) continue;
      const sessionKey = `session:${pick.session}`;
      const ws = (h.workspace ?? 'no folder').replace(/ \(Workspace\)$/, '');
      const target = units.has(sessionKey)
        ? units.get(sessionKey)!
        : unit(`editor:${ws}#${pick.session}`, () => ({
            kind: 'editor',
            title: `Review · ${pick!.title ?? pick!.firstPrompt?.slice(0, 40) ?? pick!.session.slice(0, 8)} (${pick!.day})`,
            writer: { title: pick!.title, firstPrompt: pick!.firstPrompt, date: pick!.day },
          }));
      owner[m] = target.key;
      const folder = path.basename(dir);
      const r = (target.reviews ??= []).find((x) => x.folder === folder);
      if (r) r.minutes++;
      else target.reviews.push({ folder, minutes: 1 });
      const name = path.basename(file);
      if (!target.files.includes(name) && target.files.length < 10) target.files.push(name);
      if (pick.task && target.kind === 'editor') {
        let hint = target.hints.find((x) => x.task === pick!.task!.ref);
        if (!hint) target.hints.push((hint = { task: pick.task.ref, title: pick.task.title, minutes: 0 }));
        hint.minutes++;
      }
    }
  }

  // Sealed minutes (pushed in an earlier round, or after this round's end) belong to nobody here.
  for (let m = 0; m < DAY; m++) {
    if (m >= from0 && m < to0) continue;
    owner[m] = undefined;
    meetingAt[m] = undefined;
  }

  for (const mt of inp.meetings) {
    if (!mt.personal) continue;
    const [a, b] = range(mt.start, mt.end);
    const n = owner.slice(a, b).filter(Boolean).length;
    if (n) flags.push(`${n} min of work inside personal block "${mt.summary}" (${localHM(new Date(mt.start))})`);
  }

  const overlaps = new Map<string, Overlap>();
  let total = 0;
  for (let m = 0; m < DAY; m++) {
    const o = owner[m];
    const mt = meetingAt[m];
    if (o) {
      const u = units.get(o)!;
      u.minutes++;
      total++;
      const h = hintAt[m];
      if (h && (u.kind === 'session' || u.kind === 'editor')) {
        let hint = u.hints.find((x) => x.task === h.ref);
        if (!hint) u.hints.push((hint = { task: h.ref, title: h.title, minutes: 0 }));
        hint.minutes++;
      }
      if (mt && o !== `meeting:${mt}`) {
        const k = `${mt}|${o}`;
        const ov = overlaps.get(k) ?? { meetingId: mt, unit: o, minutes: 0 };
        ov.minutes++;
        overlaps.set(k, ov);
      }
    } else if (mt) {
      const meeting = inp.meetings.find((x) => x.id === mt)!;
      unit(`meeting:${mt}`, () => ({ kind: 'meeting', title: meeting.summary, meetingId: mt })).minutes++;
      total++;
    }
  }

  // Session prompts and the person's assignments.
  for (const u of units.values()) {
    if (u.kind === 'session') {
      const id = u.key.slice('session:'.length);
      u.prompts = inp.prompts.filter((p) => p.session === id).map((p) => p.text.replace(/\s+/g, ' ').slice(0, 160)).slice(-15);
    }
    if ((u.kind === 'session' || u.kind === 'editor') && inp.assigns[u.key]) u.task = inp.assigns[u.key];
  }
  // Meetings fully covered by other owners still need a unit, so the split can move overlap minutes onto them.
  for (const ov of overlaps.values()) {
    const meeting = inp.meetings.find((x) => x.id === ov.meetingId)!;
    unit(`meeting:${ov.meetingId}`, () => ({ kind: 'meeting', title: meeting.summary, meetingId: ov.meetingId }));
  }

  const overlapMeetings = new Set([...overlaps.values()].map((o) => `meeting:${o.meetingId}`));
  return {
    units: [...units.values()].filter((u) => u.minutes > 0 || (u.kind === 'meeting' && overlapMeetings.has(u.key))),
    overlaps: [...overlaps.values()],
    totalMinutes: total,
    flags,
  };
}
