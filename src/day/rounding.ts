import { Entry } from '../types';

/**
 * Rounds the total to `unit` minutes, then hands out units by largest remainder,
 * so the rounded entries always add up to the rounded total.
 */
export function allocate(minutes: number[], unit = 15): number[] {
  const total = minutes.reduce((a, b) => a + b, 0);
  if (total <= 0) return minutes.map(() => 0);
  const units = Math.round(total / unit);
  const quotas = minutes.map((m) => (m / total) * units);
  const floors = quotas.map(Math.floor);
  let rest = units - floors.reduce((a, b) => a + b, 0);
  const order = quotas
    .map((q, i) => ({ i, frac: q - Math.floor(q) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (rest-- <= 0) break;
    floors[i]++;
  }
  return floors.map((u) => u * unit);
}

/** Rounded minutes per entry: measured entries share the rounded measured total; manual and prep entries count as entered. */
export function rounded(entries: Entry[]): Map<string, number> {
  const exact = (e: Entry) => e.kind === 'manual' || e.kind === 'prep' || !!e.fixed;
  const auto = entries.filter((e) => !exact(e) && !e.struck);
  const alloc = allocate(auto.map((e) => e.minutes));
  const out = new Map<string, number>();
  auto.forEach((e, i) => out.set(e.key, alloc[i]));
  for (const e of entries) if (exact(e) && !e.struck) out.set(e.key, e.minutes);
  for (const e of entries) if (e.struck) out.set(e.key, 0);
  return out;
}
