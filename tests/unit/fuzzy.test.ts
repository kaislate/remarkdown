import { describe, it, expect } from 'vitest';
import { fuzzy } from '../../src/lib/fuzzy';

describe('fuzzy', () => {
  it('matches the query characters in order, anywhere', () => {
    expect(fuzzy('qs', 'Quick Switcher.svelte')).not.toBeNull();
    expect(fuzzy('swsw', 'Swipe the swaying swing')).not.toBeNull();
  });

  it('is case-insensitive and ignores spaces around the query', () => {
    expect(fuzzy('  ABC ', 'aBc.md')).not.toBeNull();
  });

  it('does not match out of order or missing characters', () => {
    expect(fuzzy('sq', 'Quick Switcher')).toBeNull();
    expect(fuzzy('quickz', 'Quick Switcher')).toBeNull();
  });

  it('an empty query matches everything, with no preference', () => {
    expect(fuzzy('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('ranks a word-start match above a scattered one, and a short name above a long one', () => {
    const start = fuzzy('nb', 'Notes/backlinks.md')!.score;
    const inside = fuzzy('nb', 'banana-bread.md')!.score;
    expect(start).toBeGreaterThan(inside);
    const short = fuzzy('md', 'a.md')!.score;
    const long = fuzzy('md', 'a very long name indeed, still.md')!.score;
    expect(short).toBeGreaterThan(long);
  });

  it('reports where it matched', () => {
    expect(fuzzy('bc', 'abcd')!.positions).toEqual([1, 2]);
  });
});
