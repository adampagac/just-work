import { describe, expect, it } from 'vitest';
import { claudeCandidates, mergeFallbacks, preselectProjects, splitList } from '../src/setup/pure';

describe('setup helpers', () => {
  it('looks for claude where the login shell says first, then the usual places, without duplicates or aliases', () => {
    const c = claudeCandidates('/Users/m', ['/opt/homebrew/bin/claude', "alias claude='claude --x'", '']);
    expect(c[0]).toBe('/opt/homebrew/bin/claude');
    expect(c).toEqual([
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      '/Users/m/.claude/local/claude',
      '/Users/m/.npm-global/bin/claude',
      '/Users/m/.local/bin/claude',
    ]);
  });

  it('keeps earlier fallback purposes, takes new ones, drops unchosen fallbacks', () => {
    const merged = mergeFallbacks(
      [
        { ref: 'g/p#2', purpose: 'customer meetings' },
        { ref: 'g/p#3', purpose: 'internal meetings' },
      ],
      ['g/p#2', 'g/p#4'],
      { 'g/p#4': ' project management ' },
    );
    expect(merged).toEqual([
      { ref: 'g/p#2', purpose: 'customer meetings' },
      { ref: 'g/p#4', purpose: 'project management' },
    ]);
  });

  it('pre-selects the projects already configured', () => {
    expect([...preselectProjects(['a/b', 'A/C', 'x/y'], ['a/c', 'a/b'])]).toEqual(['a/b', 'A/C']);
  });

  it('splits a comma list', () => {
    expect(splitList(' github/me/personal, /finances ,, ')).toEqual(['github/me/personal', '/finances']);
  });
});
