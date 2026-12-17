import { minuteOfDay, localHM } from '../time';
import { Heartbeat, Meeting, Prompt } from '../types';

export interface TimelineData {
  meetings: Meeting[];
  heartbeats: Heartbeat[];
  prompts: Prompt[];
  intervals: { from: string; to: string; title: string; source: string }[];
  personalPathPatterns: string[];
  /** Same rule as the day totals (consolidate.ts): a focused minute counts only within idleMinutes of real activity. */
  idleMinutes: number;
}

const START = 6 * 60;
const SPAN = 16 * 60; // 06:00–22:00
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const pct = (m: number) => `${Math.max(0, Math.min(100, ((m - START) / SPAN) * 100)).toFixed(2)}%`;
const width = (a: number, b: number) => `${Math.max(0.3, ((Math.min(b, START + SPAN) - Math.max(a, START)) / SPAN) * 100).toFixed(2)}%`;
const bar = (a: number, b: number, cls: string, label: string, tip: string) =>
  `<div class="bar ${cls}" style="left:${pct(a)};width:${width(a, b)}" title="${esc(tip)}">${esc(label)}</div>`;

/** Merges a sorted set of minutes into [from, to) runs, bridging gaps up to `gap` minutes. */
function runs(minutes: number[], gap = 2): [number, number][] {
  const out: [number, number][] = [];
  for (const m of [...new Set(minutes)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && m - last[1] <= gap) last[1] = m + 1;
    else out.push([m, m + 1]);
  }
  return out;
}

const lane = (name: string, content: string) => `<div class="lane"><div class="name">${esc(name)}</div><div class="track">${content}</div></div>`;

/** HTML fragment (no scripts) with an hour axis and one lane per source. */
export function renderTimeline(d: TimelineData): string {
  const personal = d.personalPathPatterns.map((p) => new RegExp(p));
  const hours = Array.from({ length: 17 }, (_, i) => `<div class="hour" style="left:${pct(START + i * 60)}">${String(6 + i).padStart(2, '0')}</div>`).join('');
  const lanes: string[] = [];

  lanes.push(
    lane(
      'Calendar',
      d.meetings
        .map((m) => {
          const a = minuteOfDay(new Date(m.start));
          const b = minuteOfDay(new Date(m.end)) || 24 * 60;
          const cls = m.personal ? 'personal' : m.attended ? 'meeting' : 'skipped';
          return bar(a, b, cls, m.summary, `${localHM(new Date(m.start))}–${localHM(new Date(m.end))} ${m.summary}${m.attended ? '' : ' (not attended)'}`);
        })
        .join(''),
    ),
  );

  lanes.push(
    lane(
      'Timer',
      d.intervals
        .map((iv) => {
          const a = minuteOfDay(new Date(iv.from));
          const b = minuteOfDay(new Date(iv.to)) || a + 1;
          return bar(a, b, `timer-${iv.source}`, iv.title, `${localHM(new Date(iv.from))}–${localHM(new Date(iv.to))} ${iv.title} (${iv.source})`);
        })
        .join(''),
    ),
  );

  // A window that keeps focus with nobody at it (lid closed, Mac awake) is not focus: same idle rule as the totals.
  const byMinute = new Map<number, Heartbeat>();
  for (const h of d.heartbeats) {
    const m = minuteOfDay(new Date(h.ts));
    const prev = byMinute.get(m);
    if (!prev || (h.focused && !prev.focused) || (h.active && !prev.active)) byMinute.set(m, h);
  }
  const byWorkspace = new Map<string, number[]>();
  let lastActive = -Infinity;
  for (const m of [...byMinute.keys()].sort((a, b) => a - b)) {
    const h = byMinute.get(m)!;
    if (!h.focused) continue;
    if (h.active) lastActive = m;
    if (m - lastActive > d.idleMinutes) continue;
    const k = h.workspace ?? '(no folder)';
    byWorkspace.set(k, [...(byWorkspace.get(k) ?? []), m]);
  }
  for (const [ws, mins] of byWorkspace) {
    lanes.push(lane(`Focus · ${ws}`, runs(mins).map(([a, b]) => bar(a, b, 'focus', '', `${ws} ${b - a} min`)).join('')));
  }

  const bySession = new Map<string, Prompt[]>();
  for (const p of d.prompts) {
    if (personal.some((r) => r.test(p.cwd))) continue;
    bySession.set(p.session, [...(bySession.get(p.session) ?? []), p]);
  }
  for (const [, ps] of bySession) {
    const ticks = ps
      .map((p) => {
        const m = minuteOfDay(new Date(p.ts));
        return `<div class="tick" style="left:${pct(m)}" title="${esc(localHM(new Date(p.ts)) + ' ' + p.text)}"></div>`;
      })
      .join('');
    lanes.push(lane(`Claude · ${ps[0].title ?? ps[0].session.slice(0, 8)}`, ticks));
  }

  return `<div class="timeline"><div class="axis"><div class="name"></div><div class="track">${hours}</div></div>${lanes.join('')}</div>`;
}

export const TIMELINE_CSS = `
.timeline{font-size:11px;margin:8px 0 16px}
.lane,.axis{display:flex;align-items:center;min-height:22px;border-bottom:1px solid var(--vscode-panel-border)}
.name{width:180px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.8;padding-right:8px}
.track{position:relative;flex-grow:1;height:20px}
.hour{position:absolute;top:2px;opacity:.6;transform:translateX(-50%)}
.bar{position:absolute;top:3px;height:14px;border-radius:3px;overflow:hidden;white-space:nowrap;font-size:10px;line-height:14px;padding:0 3px;box-sizing:border-box;color:#fff}
.meeting{background:#2471a3}.skipped{background:repeating-linear-gradient(45deg,#555 0 4px,#333 4px 8px);opacity:.7}.personal{background:#555;opacity:.6}
.focus{background:#1e8449}.timer-manual{background:#b9770e}.timer-auto{background:#7d6608}.timer-meeting{background:#2471a3}
.tick{position:absolute;top:4px;width:2px;height:12px;background:#d97757}
`;
