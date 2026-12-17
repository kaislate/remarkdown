import { describe, it, expect } from 'vitest';
import { collapseContext, diffLinesFor, summarizeDiff } from '../../src/lib/history-diff';

describe('history-diff', () => {
  it('marks added and removed lines between two versions', () => {
    const lines = diffLinesFor('one\ntwo\nthree\n', 'one\nTWO\nthree\nfour\n');
    expect(lines.some((l) => l.kind === 'remove' && l.text === 'two')).toBe(true);
    expect(lines.some((l) => l.kind === 'add' && l.text === 'TWO')).toBe(true);
    expect(lines.some((l) => l.kind === 'add' && l.text === 'four')).toBe(true);
    expect(lines.some((l) => l.kind === 'same' && l.text === 'one')).toBe(true);
    const summary = summarizeDiff(lines);
    expect(summary.added).toBe(2);
    expect(summary.removed).toBe(1);
  });

  it('reports no changes for identical text', () => {
    const lines = diffLinesFor('# Title\n\nBody\n', '# Title\n\nBody\n');
    expect(lines.every((l) => l.kind === 'same')).toBe(true);
    expect(summarizeDiff(lines)).toEqual({ added: 0, removed: 0 });
  });

  it('collapses distant unchanged lines but keeps context around changes', () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
    const after = before.replace('line 10', 'line ten');
    const collapsed = collapseContext(diffLinesFor(before, after)!, 2);
    const joined = collapsed.map((l) => l.text).join('\n');
    expect(joined).toContain('line ten');
    expect(joined).toContain('line 8');
    expect(joined).toContain('line 12');
    expect(collapsed.some((l) => l.text === 'line 1')).toBe(false);
    expect(joined).toMatch(/unchanged lines/);
  });
});

describe('diffLinesFor time limit', () => {
  it('gives up (null) on versions too different to compare in time', () => {
    const a = Array.from({ length: 4000 }, (_, i) => `a line ${i}`).join('\n');
    const b = Array.from({ length: 4000 }, (_, i) => `b line ${i}`).join('\n');
    expect(diffLinesFor(a, b, 1)).toBeNull();
  });
});
