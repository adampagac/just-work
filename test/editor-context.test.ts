import { describe, expect, it } from 'vitest';
import { consolidate, ConsolidateInput } from '../src/day/consolidate';
import { editorContext, editorKey, editorTitle } from '../src/focus/editorContext';

const W = '/Users/dev/code/acme/projects/portal';
const D = `${W}/docs/design`;

describe('editor context: the open file\'s nearest meaningful folder', () => {
  it('generic folders are skipped up to the nearest meaningful one', () => {
    expect(editorContext(`${D}/10-qa/03-temp/v01/login/login-flow/login-test.adoc`, W)?.name).toBe('login-flow');
    expect(editorContext(`${D}/02-architecture/architecture.adoc`, W)?.name).toBe('02-architecture');
    expect(editorContext(`${D}/02-architecture/03-temp/architecture/v2/reviews/r1.adoc`, W)?.name).toBe('architecture');
    expect(editorContext(`${D}/xx-temp/notes/t-559/review-checkout-2026-11-19/notes.md`, W)?.name).toBe('review-checkout-2026-11-19');
  });
  it('a meeting\'s post-processing files share one context', () => {
    const ev = `${W}/docs/kb/events/2026-11-18-checkpoint`;
    expect(editorContext(`${ev}/minutes.md`, W)).toEqual(editorContext(`${ev}/01-outputs/extraction.md`, W));
  });
  it('a file at the workspace root, outside it, or no file → the workspace itself', () => {
    expect(editorContext(`${W}/README.md`, W)).toBeUndefined();
    expect(editorContext('/tmp/x.md', W)).toBeUndefined();
    expect(editorContext(undefined, W)).toBeUndefined();
    expect(editorKey('portal', undefined)).toBe('editor:portal');
  });
  it('key carries the relative folder, title the folder name (long names shortened)', () => {
    const c = editorContext(`${D}/02-architecture/x.adoc`, W);
    expect(editorKey('portal', c)).toBe('editor:portal:docs/design/02-architecture');
    expect(editorTitle('portal', { rel: 'a', name: 'x'.repeat(60) }).length).toBeLessThanOrEqual('Editor · '.length + 48);
  });
});

describe('day close: editor presence split by context', () => {
  const t = (h: number, m: number) => new Date(2026, 10, 20, h, m).toISOString();
  const none: ConsolidateInput = { hand: [], discards: [], focus: [], heartbeats: [], meetings: [], prompts: [], assigns: {}, personalPathPatterns: [], idleMinutes: 5 };
  it('two folders → two editor units; heartbeats without a context (older data, Mail/Browser) keep the workspace unit', () => {
    const hb = (m: number, ctx?: { rel: string; name: string }) => ({ ts: t(10, m), window: 'w', workspace: 'portal', focused: true, active: true, ctx });
    const a = { rel: 'ld/meeting-a', name: 'meeting-a' };
    const b = { rel: 'ld/login', name: 'login' };
    const c = consolidate({ ...none, heartbeats: [hb(0, a), hb(1, a), hb(2, b), hb(3, b), hb(4)] });
    const keys = c.units.filter((u) => u.kind === 'editor').map((u) => u.key).sort();
    expect(keys).toEqual(['editor:portal', 'editor:portal:ld/login', 'editor:portal:ld/meeting-a']);
    expect(c.units.find((u) => u.key === 'editor:portal:ld/meeting-a')?.title).toBe('Editor · meeting-a');
  });
});
