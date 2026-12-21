// What the line-number column draws, and how big: around the cursor, the
// caret's line is largest and the lines near it shrink and fade with
// distance (in lines of the file, so skipped blank lines count); "always"
// draws every line at one calm size.

export interface PlacedLine {
  line: number;
  // px from the top of the column's layer to the middle of the row.
  y: number;
}

export interface ShownLine {
  line: number;
  y: number;
  scale: number;
  opacity: number;
  current: boolean;
}

// File lines shown either side of the caret's line.
export const WINDOW = 10;

const MIN_SCALE = 0.62;
const MAX_OPACITY = 0.9;
const MIN_OPACITY = 0.12;
const ALWAYS_OPACITY = 0.45;
const ALWAYS_CURRENT_OPACITY = 0.85;
// Rows closer than this are one row on screen.
const SAME_ROW_PX = 2;

// Size and strength at `d` lines from the caret's line: drops quickly near
// it, then levels off (ease-out).
export function falloff(d: number): { scale: number; opacity: number } {
  const t = Math.min(1, Math.max(0, d / WINDOW));
  const e = 1 - (1 - t) * (1 - t);
  return {
    scale: 1 - (1 - MIN_SCALE) * e,
    opacity: MAX_OPACITY - (MAX_OPACITY - MIN_OPACITY) * e,
  };
}

// Two numbers on one screen row (a code fence and the code's first line):
// keep the later, which is the line the text on that row is on. One line
// named twice (a list and its first item start on the same line): keep the
// later row, the innermost block's.
function oneperRow(placed: PlacedLine[]): PlacedLine[] {
  const out: PlacedLine[] = [];
  for (const p of placed) {
    const last = out[out.length - 1];
    if (last && (Math.abs(p.y - last.y) <= SAME_ROW_PX || p.line === last.line)) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}

export function shownLines(placed: PlacedLine[], caretLine: number | null, mode: 'cursor' | 'always'): ShownLine[] {
  const rows = oneperRow(placed);
  if (mode === 'always') {
    return rows.map((p) => {
      const current = p.line === caretLine;
      return { ...p, scale: 1, opacity: current ? ALWAYS_CURRENT_OPACITY : ALWAYS_OPACITY, current };
    });
  }
  if (caretLine === null) return [];
  const out: ShownLine[] = [];
  for (const p of rows) {
    const d = Math.abs(p.line - caretLine);
    if (d > WINDOW) continue;
    out.push({ ...p, ...falloff(d), current: d === 0 });
  }
  return out;
}
