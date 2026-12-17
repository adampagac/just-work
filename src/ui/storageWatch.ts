import * as fs from 'fs';

/**
 * Files written often by activity capture, which have their own redraw triggers (focus changes, the timer store) or
 * do not show in the panel: a change to them does not redraw it.
 */
const NOISE = /(^|[\\/])(heartbeats-[^\\/]*\.jsonl|focus\.jsonl|prompts\.jsonl|last-active|calendar-errors\.jsonl|proposal\.json)$|(^|[\\/])locks([\\/]|$)/;

/** Whether a change to this file (relative to the storage folder) can change what the panel shows. */
export const affectsPanel = (rel: string | null | undefined) => !!rel && !NOISE.test(rel);

/**
 * Redraws the panel as soon as anything it shows changes on disk (after Close the day the
 * "Needs you" banner stayed until the 30 s tick). Covers every writer: the review, task links, reorder, colours,
 * and the other VS Code windows, which share the folder. Changes within 250 ms redraw once.
 */
export function watchStorage(root: string, onChange: () => void): { dispose(): void } {
  let t: NodeJS.Timeout | undefined;
  let w: fs.FSWatcher | undefined;
  try {
    fs.mkdirSync(root, { recursive: true });
    w = fs.watch(root, { recursive: true }, (_e, f) => {
      if (!affectsPanel(f ? String(f) : undefined)) return;
      clearTimeout(t);
      t = setTimeout(onChange, 250);
    });
    w.on('error', () => undefined); // a failed watch leaves the 30 s tick
  } catch {
    w = undefined;
  }
  return { dispose: () => (clearTimeout(t), w?.close()) };
}
