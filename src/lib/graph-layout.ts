// A small force-directed layout for the graph view: nodes push each other
// apart, links pull their ends together, and the result settles inside a
// box. Deterministic (it starts on a circle, no randomness), so a test can
// pin its properties.

export interface Point {
  x: number;
  y: number;
}

export function layoutGraph(
  count: number,
  edges: ReadonlyArray<readonly [number, number]>,
  opts: { width?: number; height?: number; iterations?: number } = {},
): Point[] {
  const width = opts.width ?? 1000;
  const height = opts.height ?? 700;
  const iterations = opts.iterations ?? 200;
  if (count === 0) return [];
  if (count === 1) return [{ x: width / 2, y: height / 2 }];

  // Sorted: the same graph gives the same picture whatever order its edges
  // arrived in.
  edges = [...edges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const k = Math.sqrt((width * height) / count);
  const radius = Math.min(width, height) * 0.3;
  const pos: Point[] = Array.from({ length: count }, (_, i) => {
    const a = (2 * Math.PI * i) / count;
    return { x: width / 2 + Math.cos(a) * radius, y: height / 2 + Math.sin(a) * radius };
  });
  const disp: Point[] = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
  let temp = width / 10;

  for (let it = 0; it < iterations; it++) {
    for (const d of disp) {
      d.x = 0;
      d.y = 0;
    }
    // Everything pushes everything apart.
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.01) {
          // Exactly on each other: nudge deterministically.
          dx = 0.1;
          dy = 0.1;
          dist = Math.hypot(dx, dy);
        }
        const force = (k * k) / dist;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        disp[i].x += fx;
        disp[i].y += fy;
        disp[j].x -= fx;
        disp[j].y -= fy;
      }
    }
    // Links pull their ends together.
    for (const [a, b] of edges) {
      if (a === b || pos[a] === undefined || pos[b] === undefined) continue;
      const dx = pos[a].x - pos[b].x;
      const dy = pos[a].y - pos[b].y;
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const force = (dist * dist) / k;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      disp[a].x -= fx;
      disp[a].y -= fy;
      disp[b].x += fx;
      disp[b].y += fy;
    }
    for (let i = 0; i < count; i++) {
      const d = Math.hypot(disp[i].x, disp[i].y);
      if (d > 0.0001) {
        pos[i].x += (disp[i].x / d) * Math.min(d, temp);
        pos[i].y += (disp[i].y / d) * Math.min(d, temp);
      }
      // Inside the box.
      pos[i].x = Math.max(20, Math.min(width - 20, pos[i].x));
      pos[i].y = Math.max(20, Math.min(height - 20, pos[i].y));
    }
    temp = Math.max(1, temp * 0.97);
  }
  return pos;
}
