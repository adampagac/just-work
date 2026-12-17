import { minuteOfDay, localHM } from '../time';
import { Source } from '../timer/state';
import { Heartbeat, Meeting, Prompt, Slot } from '../types';

export interface TimerSignal {
  intervals: { from: string; to: string; ref: string; source: Source; note?: string }[];
  discards: { from: string; to: string }[];
}

export interface SlotInput {
  heartbeats: Heartbeat[];
  prompts: Prompt[];
  meetings: Meeting[];
  personalPathPatterns: string[];
  idleMinutes: number;
  timer?: TimerSignal;
}

export interface SlotResult {
  slots: Slot[];
  mode: 'focus' | 'transcripts';
  flags: string[];
}

const SLOT = 15;

const minuteRange = (from: string, to: string) => {
  const a = minuteOfDay(new Date(from));
  const b = minuteOfDay(new Date(to)) || (new Date(to).getTime() > new Date(from).getTime() ? 24 * 60 : 0);
  return [a, Math.max(a, b)] as const;
};

/**
 * Builds 15-minute slots. Work minutes come from window focus (focus mode) or, for days recorded
 * before the extension existed, from typed Claude prompts (transcripts mode: a slot with a prompt
 * counts in full). A manually started timer declares work too (e.g. reading outside VS Code);
 * idle time the person discarded is removed. Attended meetings add their minutes; the slot total
 * is the union of both.
 */
export function buildSlots(inp: SlotInput): SlotResult {
  const personal = inp.personalPathPatterns.map((p) => new RegExp(p));
  const isPersonal = (cwd: string) => personal.some((r) => r.test(cwd));
  const prompts = inp.prompts.filter((p) => !isPersonal(p.cwd));
  const flags: string[] = [];

  const work = new Set<number>();
  const mode: SlotResult['mode'] = inp.heartbeats.length > 0 ? 'focus' : 'transcripts';
  if (mode === 'focus') {
    const byMinute = new Map<number, Heartbeat>();
    for (const h of inp.heartbeats) {
      if (isPersonal(h.folder ?? '') || isPersonal(h.file ?? '')) continue;
      const m = minuteOfDay(new Date(h.ts));
      const prev = byMinute.get(m);
      if (!prev || (h.focused && !prev.focused) || (h.active && !prev.active)) byMinute.set(m, h);
    }
    let lastActive = -Infinity;
    for (const m of [...byMinute.keys()].sort((a, b) => a - b)) {
      const h = byMinute.get(m)!;
      if (!h.focused) continue;
      if (h.active) lastActive = m;
      if (m - lastActive <= inp.idleMinutes) work.add(m);
    }
  } else {
    for (const p of prompts) {
      const s = Math.floor(minuteOfDay(new Date(p.ts)) / SLOT) * SLOT;
      for (let m = s; m < s + SLOT; m++) work.add(m);
    }
  }

  const timerAt = new Map<number, { ref: string; source: Source; note?: string }>();
  for (const iv of inp.timer?.intervals ?? []) {
    const [a, b] = minuteRange(iv.from, iv.to);
    for (let m = a; m < b; m++) {
      timerAt.set(m, { ref: iv.ref, source: iv.source, note: iv.note });
      if (iv.source === 'manual') work.add(m);
    }
  }
  for (const d of inp.timer?.discards ?? []) {
    const [a, b] = minuteRange(d.from, d.to);
    for (let m = a; m < b; m++) work.delete(m);
  }

  const meetingAt = new Map<number, string>();
  for (const mt of inp.meetings) {
    const [a, b] = minuteRange(mt.start, mt.end);
    if (mt.personal) {
      const overlap = [...work].filter((m) => m >= a && m < b).length;
      if (overlap > 0) flags.push(`${overlap} min of work inside personal block "${mt.summary}" (${localHM(new Date(mt.start))})`);
      continue;
    }
    if (!mt.attended) continue;
    for (let m = a; m < b; m++) meetingAt.set(m, mt.id);
  }

  const slots: Slot[] = [];
  for (let s = 0; s < 24 * 60; s += SLOT) {
    let meetingMinutes = 0;
    let workMinutes = 0;
    let union = 0;
    let meeting: string | undefined;
    const timerCount = new Map<string, { n: number; source: Source; note?: string }>();
    for (let m = s; m < s + SLOT; m++) {
      const inMeeting = meetingAt.has(m);
      if (inMeeting) {
        meetingMinutes++;
        meeting ??= meetingAt.get(m);
      }
      if (work.has(m)) workMinutes++;
      if (inMeeting || work.has(m)) union++;
      const t = timerAt.get(m);
      if (t) timerCount.set(t.ref, { n: (timerCount.get(t.ref)?.n ?? 0) + 1, source: t.source, note: t.note });
    }
    if (union === 0) continue;
    const inSlot = prompts.filter((p) => {
      const m = minuteOfDay(new Date(p.ts));
      return m >= s && m < s + SLOT;
    });
    const sessions = new Map<string, Slot['sessions'][number]>();
    for (const p of inSlot) {
      const e = sessions.get(p.session) ?? { session: p.session, title: p.title, cwd: p.cwd, prompts: [] };
      e.prompts.push(p.text);
      sessions.set(p.session, e);
    }
    const workspaces = [
      ...new Set(
        inp.heartbeats
          .filter((h) => h.focused && h.workspace && Math.floor(minuteOfDay(new Date(h.ts)) / SLOT) * SLOT === s)
          .map((h) => h.workspace!),
      ),
    ];
    const top = [...timerCount.entries()].sort((a, b) => b[1].n - a[1].n)[0];
    const hh = String(Math.floor(s / 60)).padStart(2, '0');
    const mm = String(s % 60).padStart(2, '0');
    slots.push({
      start: `${hh}:${mm}`,
      minutes: union,
      meetingMinutes,
      workMinutes,
      meeting,
      sessions: [...sessions.values()],
      workspaces,
      ...(top ? { timerTask: top[0], timerSource: top[1].source } : {}),
      ...(top?.[1].note ? { timerNote: top[1].note } : {}),
    });
  }
  return { slots, mode, flags };
}
