import { describe, it, expect } from 'vitest';
import { layoutGraph } from '../../src/lib/graph-layout';

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('layoutGraph', () => {
  it('nothing, and one node', () => {
    expect(layoutGraph(0, [])).toEqual([]);
    expect(layoutGraph(1, [], { width: 400, height: 300 })).toEqual([{ x: 200, y: 150 }]);
  });

  it('stays inside the box, with real numbers', () => {
    const n = 40;
    const edges = Array.from({ length: n }, (_, i) => [i, (i * 7 + 3) % n] as [number, number]);
    const pos = layoutGraph(n, edges, { width: 800, height: 600 });
    expect(pos).toHaveLength(n);
    for (const p of pos) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
      expect(p.x).toBeGreaterThanOrEqual(20);
      expect(p.x).toBeLessThanOrEqual(780);
      expect(p.y).toBeGreaterThanOrEqual(20);
      expect(p.y).toBeLessThanOrEqual(580);
    }
  });

  it('pulls linked nodes together', () => {
    const pos = layoutGraph(3, [[0, 1]], { width: 600, height: 600 });
    expect(dist(pos[0], pos[1])).toBeLessThan(dist(pos[0], pos[2]));
    expect(dist(pos[0], pos[1])).toBeLessThan(dist(pos[1], pos[2]));
  });

  it('is deterministic', () => {
    const edges: Array<[number, number]> = [[0, 1], [1, 2], [2, 3], [3, 0]];
    expect(layoutGraph(5, edges)).toEqual(layoutGraph(5, edges));
  });
});
