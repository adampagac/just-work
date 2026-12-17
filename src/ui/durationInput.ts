/**
 * Duration entry without typing: − / + in 15-minute steps, arrow keys (Shift = 1 hour),
 * the mouse wheel on the focused field and one-click presets. Typing 1:30, 1.5 or 45m still works.
 * The field keeps its name/id, so the forms that read it stay as they are.
 */
const hm = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;

export const DURATION_PRESETS = [15, 30, 45, 60, 90, 120, 180, 240];

/** `attr` is the identifying attribute of the field: `name="duration"` or `id="dur"`. */
export function durationField(attr: string, minutes: number, opts: { title?: string; presets?: number[] } = {}): string {
  const presets = opts.presets ?? [];
  return `<span class="dpk"><button type="button" class="dstep" data-step="-15" title="15 min less (↓)" aria-label="15 minutes less">−</button><input ${attr} class="dur" inputmode="decimal" autocomplete="off" value="${hm(minutes)}" title="${opts.title ?? 'Duration: − / + or ↑ ↓ (Shift = 1 h), or type 1:30, 1.5, 45m'}"><button type="button" class="dstep" data-step="15" title="15 min more (↑)" aria-label="15 minutes more">+</button></span>${
    presets.length ? `<span class="dpre">${presets.map((m) => `<button type="button" class="dchip" data-min="${m}">${hm(m)}</button>`).join('')}</span>` : ''
  }`;
}

export const DURATION_CSS = `.dpk{display:inline-flex;align-items:stretch;gap:0}.dpk input.dur{width:58px;flex:0 0 58px;text-align:center;border-radius:0;font-variant-numeric:tabular-nums}
.dstep{min-width:24px;padding:0 6px;margin:0;border-radius:0;font-weight:600}.dpk .dstep:first-child{border-radius:3px 0 0 3px}.dpk .dstep:last-child{border-radius:0 3px 3px 0}
.dpre{display:inline-flex;flex-wrap:wrap;gap:3px;margin-left:6px;vertical-align:middle}.dchip{font-size:11px;padding:1px 6px;margin:0;border-radius:9px}`;

/** Webview script: wires every .dpk on the page (call once after the HTML is in place). */
export const DURATION_JS = `
(() => {
  const parse = (v) => { v = String(v || '').trim(); let m = /^(\\d{1,2}):(\\d{2})$/.exec(v); if (m) return +m[1] * 60 + +m[2];
    m = /^(\\d+)\\s*m$/i.exec(v); if (m) return +m[1]; if (/^\\d+([.,]\\d+)?$/.test(v)) return Math.round(parseFloat(v.replace(',', '.')) * 60); return null; };
  const fmt = (n) => Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0');
  const step = (inp, d) => { const cur = parse(inp.value) ?? 0; const next = d > 0 ? Math.floor(cur / 15) * 15 + d : Math.ceil(cur / 15) * 15 + d;
    inp.value = fmt(Math.min(24 * 60, Math.max(d > 0 ? d : 15, next))); inp.dispatchEvent(new Event('input', { bubbles: true })); };
  document.querySelectorAll('.dpk').forEach((box) => {
    const inp = box.querySelector('.dur');
    box.querySelectorAll('.dstep').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); step(inp, +b.dataset.step); inp.focus(); }));
    inp.addEventListener('keydown', (e) => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(inp, (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 60 : 15)); } });
    inp.addEventListener('wheel', (e) => { if (document.activeElement !== inp) return; e.preventDefault(); step(inp, e.deltaY < 0 ? 15 : -15); }, { passive: false });
    inp.addEventListener('blur', () => { const n = parse(inp.value); if (n) inp.value = fmt(n); });
    const pre = box.nextElementSibling;
    if (pre && pre.classList.contains('dpre')) pre.querySelectorAll('.dchip').forEach((c) => c.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); inp.value = fmt(+c.dataset.min); inp.focus(); }));
  });
})();`;
