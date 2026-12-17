import { execFileSync } from 'child_process';

/**
 * Dates as the computer is set: the region of macOS (AppleLocale, e.g. en_US, sk_SK, en_SK),
 * elsewhere the system default. VS Code's display language is not used: it says which language the menus are in,
 * not how the person writes dates. Text written to GitLab or Everhour keeps YYYY-MM-DD (the team reads it in other locales).
 */
let locale: string | undefined;

export function systemLocale(): string {
  if (locale) return locale;
  let l: string | undefined;
  if (process.platform === 'darwin') {
    try {
      l = execFileSync('defaults', ['read', '-g', 'AppleLocale'], { encoding: 'utf8', timeout: 1000 }).trim();
    } catch {
      l = undefined;
    }
  }
  l = (l || Intl.DateTimeFormat().resolvedOptions().locale).split('@')[0].replace(/_/g, '-');
  try {
    locale = Intl.getCanonicalLocales(l)[0];
  } catch {
    locale = 'en-GB';
  }
  return locale;
}

/** Tests: a fixed locale; undefined reads the system again. */
export const setLocaleForTests = (l: string | undefined) => void (locale = l);

const noon = (date: string) => new Date(`${date}T12:00:00`);
const dayDiff = (date: string, now: Date) => Math.round((noon(date).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime()) / 86_400_000);
const cap = (s: string) => s.charAt(0).toLocaleUpperCase(systemLocale()) + s.slice(1);

/** "Tue, Nov 10" / "ut 10. 11." — the year only when it is not this year. For sentences. */
export function dayLabel(date: string, now = new Date()): string {
  const d = noon(date);
  return d.toLocaleDateString(systemLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

/** "Today", "Yesterday", "Tomorrow" in the locale's language, else dayLabel. For headings and lists. */
export function dayName(date: string, now = new Date()): string {
  const diff = dayDiff(date, now);
  if (Math.abs(diff) <= 1) return cap(new Intl.RelativeTimeFormat(systemLocale(), { numeric: 'auto' }).format(diff, 'day'));
  return dayLabel(date, now);
}

/** "Nov 3 – 16" — an iteration or any span of days. */
export function dayRange(from: string, to: string, now = new Date()): string {
  const a = noon(from);
  const b = noon(to);
  if (isNaN(a.getTime()) || isNaN(b.getTime())) return ''; // an iteration without dates (GitLab leaves them empty)
  const f = new Intl.DateTimeFormat(systemLocale(), {
    day: 'numeric',
    month: 'short',
    ...(a.getFullYear() !== now.getFullYear() || b.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
  return (f as Intl.DateTimeFormat & { formatRange?: (x: Date, y: Date) => string }).formatRange?.(a, b) ?? `${f.format(a)} – ${f.format(b)}`;
}
