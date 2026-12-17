import { describe, expect, it } from 'vitest';
import { leanSplit } from '../src/day/split';
import { TASK_SEARCH_JS } from '../src/ui/taskSearch';

// Just enough DOM for the webview script: one select with options, the search box it inserts.
function mount(options: { value: string; text: string; q?: string }[]) {
  const listeners: Record<string, (e: any) => void> = {};
  const input: any = { addEventListener: (k: string, f: any) => (listeners[k] = f) };
  const opts = options.map((o) => ({ value: o.value, text: o.text, dataset: { q: o.q }, hidden: false }));
  const sel: any = {
    options: opts,
    value: opts[0].value,
    size: 0,
    before: () => undefined,
    focus: () => undefined,
    addEventListener: () => undefined,
    removeAttribute: () => (sel.size = 0),
  };
  const document = { querySelectorAll: () => [sel], createElement: () => input };
  new Function('document', TASK_SEARCH_JS)(document);
  const type = (v: string) => {
    input.value = v;
    listeners.input({});
    return opts.filter((o) => !o.hidden).map((o) => o.value);
  };
  return { type, sel };
}

const TASKS = [
  { value: '', text: 'Task: decided at day close' },
  { value: '1', text: 't-450 — Fix the café checkout — crème brûlée price field', q: 'acme/projects/portal/docs #521' },
  { value: '2', text: 't-468 — Draft the naïve façade map across the platform', q: 'acme/projects/portal/docs #541' },
  { value: '3', text: 'Design review', q: 'acme/tools #12' },
];

describe('task picker search', () => {
  it('matches words anywhere, ignoring case and accents', () => {
    const { type, sel } = mount(TASKS);
    expect(type('creme brulee')).toEqual(['1']);
    expect(sel.value).toBe('1');
    expect(type('FACADE')).toEqual(['2']);
  });

  it('finds by #iid, t-number and project', () => {
    const { type } = mount(TASKS);
    expect(type('#541')).toEqual(['2']);
    expect(type('t-450')).toEqual(['1']);
    expect(type('tools')).toEqual(['3']);
  });

  it('an empty search shows everything again as a dropdown', () => {
    const { type, sel } = mount(TASKS);
    type('adw');
    expect(sel.size).toBe(2);
    expect(type('')).toEqual(['', '1', '2', '3']);
    expect(sel.size).toBe(0);
  });
});

describe('split effort', () => {
  it('reaches the claude call', () => {
    expect(leanSplit({ claudePath: 'claude', cwd: '/', splitEffort: 'low' }).lean?.effort).toBe('low');
  });
});
