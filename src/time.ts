const pad = (n: number) => String(n).padStart(2, '0');

export const localDate = (d: Date = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const localHM = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Minutes since local midnight. */
export const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

export const hm = (minutes: number) => `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;

/** Harvest-style duration: "1:30", "1.5" (hours) or "45m" → seconds. */
export function parseDuration(v: string): number | undefined {
  const t = String(v ?? '').trim();
  let m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m) return Number(m[1]) * 3600 + Number(m[2]) * 60;
  m = /^(\d+)\s*m$/i.exec(t);
  if (m) return Number(m[1]) * 60;
  if (/^\d+([.,]\d+)?$/.test(t)) return Math.round(parseFloat(t.replace(',', '.')) * 3600);
  return undefined;
}
