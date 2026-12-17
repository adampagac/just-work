import { taskNumber } from '../integrations/taskUrl';
import { Issue } from '../types';

/** What a task picker option is found by besides its title: project path, #iid and the number people see. */
export const searchKey = (i?: Issue) => (i ? `${i.project} #${i.iid} ${taskNumber(i)}` : '');

/**
 * Webview script: every `select[data-search]` gets a search box above it. Words match anywhere in the option
 * (title, t-number, project, #iid), case and accents ignored; the best match is preselected, Enter keeps it.
 */
export const TASK_SEARCH_JS = `
(() => {
  const norm = (s) => s.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
  document.querySelectorAll('select[data-search]').forEach((sel) => {
    const q = document.createElement('input');
    q.type = 'search';
    q.placeholder = 'Search tasks…';
    q.className = 'tsearch';
    sel.before(q);
    const opts = [...sel.options].map((o) => ({ o, t: norm(o.text + ' ' + (o.dataset.q || '')) }));
    q.addEventListener('input', () => {
      const words = norm(q.value).split(/\\s+/).filter(Boolean);
      let first, shown = 0;
      for (const { o, t } of opts) {
        const hit = words.every((w) => t.includes(w));
        o.hidden = !hit;
        if (hit) shown++;
        if (hit && !first && o.value) first = o;
      }
      if (first) sel.value = first.value;
      if (words.length) sel.size = Math.max(2, Math.min(8, shown));
      else sel.removeAttribute('size');
    });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel.focus(); }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      sel.removeAttribute('size');
      sel.focus();
    });
    sel.addEventListener('keydown', (e) => { if (e.key === 'Enter' && sel.size) { e.preventDefault(); sel.removeAttribute('size'); } });
    sel.addEventListener('click', () => { if (sel.size) sel.removeAttribute('size'); });
  });
})();
`;
