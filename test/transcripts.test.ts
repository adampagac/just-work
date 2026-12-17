import { describe, expect, it } from 'vitest';
import { isTypedPrompt, parseSession } from '../src/collect/transcripts';

// Synthetic records in the Claude Code transcript shape (no real session content).
const at = (h: number, m: number) => new Date(2026, 9, 21, h, m).toISOString();
const lines = [
  { type: 'custom-title', customTitle: 'adr-notes' },
  { type: 'user', timestamp: at(8, 36), cwd: '/w/shop', message: { content: 'Review the merge request against house rules' } },
  { type: 'user', timestamp: at(9, 25), cwd: '/w/shop', message: { content: 'Another Claude session sent a message: <agent-message> [Subagent hand-back]' } },
  { type: 'user', timestamp: at(9, 26), cwd: '/w/shop', message: { content: '<command-name>/rename</command-name>' } },
  { type: 'user', timestamp: at(9, 27), cwd: '/w/shop', message: { content: [{ type: 'tool_result', content: 'x' }] } },
  { type: 'user', timestamp: at(9, 28), cwd: '/w/shop', isSidechain: true, message: { content: 'subagent prompt' } },
  { type: 'assistant', timestamp: at(9, 29), message: { content: [{ type: 'text', text: 'answer' }] } },
  { type: 'user', timestamp: new Date(2026, 9, 20, 23, 0).toISOString(), cwd: '/w/shop', message: { content: 'previous day prompt' } },
  { type: 'user', timestamp: at(11, 57), cwd: '/w/shop', message: { content: 'Finish all fixes' } },
]
  .map((l) => JSON.stringify(l))
  .join('\n');

describe('transcript parser', () => {
  it('keeps only prompts the user typed on that local day', () => {
    const p = parseSession(lines + '\n{torn', 'abc', '2026-10-21');
    expect(p.map((x) => x.text)).toEqual(['Review the merge request against house rules', 'Finish all fixes']);
    expect(p.every((x) => x.title === 'adr-notes' && x.session === 'abc')).toBe(true);
  });

  it('drops hand-backs, wrappers, tool results and sidechains', () => {
    expect(isTypedPrompt({ type: 'user', message: { content: 'Another Claude session sent a message: x' } })).toBe(false);
    expect(isTypedPrompt({ type: 'user', message: { content: '  <system-reminder>' } })).toBe(false);
    expect(isTypedPrompt({ type: 'user', isSidechain: true, message: { content: 'x' } })).toBe(false);
    expect(isTypedPrompt({ type: 'user', message: { content: 'real prompt' } })).toBe(true);
  });
});
