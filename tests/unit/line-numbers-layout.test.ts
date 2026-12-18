import { describe, it, expect } from 'vitest';
import { falloff, shownLines, WINDOW, type PlacedLine } from '../../src/lib/line-numbers-layout';

const placed = (n: number): PlacedLine[] => Array.from({ length: n }, (_, i) => ({ line: i + 1, y: i * 24 }));

describe('shownLines', () => {
  it('around the cursor: the caret line and ten either side, largest in the middle', () => {
    const shown = shownLines(placed(40), 20, 'cursor');
    expect(shown.map((s) => s.line)).toEqual(Array.from({ length: 21 }, (_, i) => i + 10));
    const at = (l: number) => shown.find((s) => s.line === l)!;
    expect(at(20).current).toBe(true);
    expect(shown.filter((s) => s.current)).toHaveLength(1);
    for (let d = 1; d <= WINDOW; d++) {
      expect(at(20 + d).scale).toBeLessThan(at(20 + d - 1).scale);
      expect(at(20 - d).scale).toBeLessThan(at(20 - d + 1).scale);
    }
  });

  it('counts file lines, not rows: skipped blank lines use up the window', () => {
    const rows: PlacedLine[] = [{ line: 1, y: 0 }, { line: 3, y: 24 }, { line: 12, y: 48 }];
    expect(shownLines(rows, 1, 'cursor').map((s) => s.line)).toEqual([1, 3]);
  });

  it('always: every line', () => {
    const shown = shownLines(placed(40), 5, 'always');
    expect(shown).toHaveLength(40);
    expect(shown.every((s) => s.scale === 1)).toBe(true);
    expect(shown.find((s) => s.line === 5)!.current).toBe(true);
  });

  it('no caret around the cursor shows nothing', () => {
    expect(shownLines(placed(5), null, 'cursor')).toEqual([]);
  });

  it('one number per line: a repeated line keeps its later row', () => {
    const rows: PlacedLine[] = [{ line: 6, y: 0 }, { line: 6, y: 30 }, { line: 7, y: 60 }];
    expect(shownLines(rows, null, 'always').map((s) => [s.line, s.y])).toEqual([[6, 30], [7, 60]]);
  });

  it('collapses same-row entries, keeping the later line', () => {
    const rows: PlacedLine[] = [{ line: 1, y: 0 }, { line: 2, y: 1 }, { line: 3, y: 30 }];
    expect(shownLines(rows, null, 'always').map((s) => s.line)).toEqual([2, 3]);
  });
});

describe('falloff', () => {
  it('runs from full to faint', () => {
    expect(falloff(0)).toEqual({ scale: 1, opacity: 0.9 });
    expect(falloff(WINDOW).scale).toBeCloseTo(0.62, 2);
    expect(falloff(WINDOW).opacity).toBeCloseTo(0.12, 2);
    for (let d = 1; d <= WINDOW; d++) expect(falloff(d).scale).toBeLessThan(falloff(d - 1).scale);
  });
});
