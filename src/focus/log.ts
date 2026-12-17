/** Focus layer: which Claude session or editor had the person's attention, recorded by the focused window. */
export type FocusEvent =
  | {
      ts: string;
      type: 'focus';
      key: string | null; // session:<id> | editor:<workspace> | null (nothing / away)
      title?: string;
      cwd?: string;
    }
  | { ts: string; type: 'prompt'; key: string; text: string }; // excerpt of a prompt typed in the focused session

export interface FocusInterval {
  key: string;
  title: string;
  cwd: string;
  from: string;
  to: string;
  running: boolean;
}

/** Consecutive focus events → intervals; the last one stays open until `end`. */
export function focusIntervals(events: FocusEvent[], end: string): FocusInterval[] {
  const out: FocusInterval[] = [];
  let cur: { key: string; title: string; cwd: string; from: string } | undefined;
  const close = (ts: string, running = false) => {
    if (cur && ts > cur.from) out.push({ ...cur, to: ts, running });
    cur = undefined;
  };
  for (const e of [...events].sort((a, b) => a.ts.localeCompare(b.ts))) {
    if (e.type !== 'focus' || (cur && e.key === cur.key)) continue;
    close(e.ts);
    if (e.key) cur = { key: e.key, title: e.title ?? e.key, cwd: e.cwd ?? '', from: e.ts };
  }
  close(end, true);
  return out;
}

export const isClaudeTerminal = (name: string) => /^[✳◑◐◒◓✻✶·*]\s|^claude(\.exe)?$/i.test(name.trim());

/** Session title shown in a Claude terminal name ("✳ ux-gaps-2" → "ux-gaps-2"); undefined for an unnamed session. */
export function titleFromTerminal(name: string): string | undefined {
  const t = name.trim().replace(/^[✳◑◐◒◓✻✶·*]\s*/, '');
  return /^claude( code|\.exe)?$/i.test(t) || !t ? undefined : t;
}
