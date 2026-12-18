// The editor's line-number column: keeps a line map for the document (via
// the tracker), finds the caret's line, measures where the rows it needs
// sit, and hands the numbers to draw to `onLines`. Only rows that can show
// are measured: the caret's ±WINDOW lines, or in "always" the ones near
// the visible part of the page.

import type { Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import type { LineMap } from './line-map';
import { createLineTracker, type LineTrackerOptions } from './line-tracker';
import { shownLines, WINDOW, type PlacedLine, type ShownLine } from '../line-numbers-layout';

// Rows this far outside the visible band are still drawn, so scrolling
// doesn't show them popping in.
const BAND_MARGIN = 600;

export interface LineColumnOptions {
  view: EditorView;
  // The file as it is on disk, or null when not known.
  diskText: string | null;
  mode: () => 'cursor' | 'always';
  // The middle of the row at `pos`, in the column's px, or null when it
  // can't be measured.
  rowY: (pos: number) => number | null;
  // The visible part of the page, in the column's px.
  band: () => { top: number; bottom: number };
  onLines: (lines: ShownLine[]) => void;
  // How a re-measure waits for the next frame (coalescing bursts).
  frame?: (fn: () => void) => void;
  schedule?: LineTrackerOptions['schedule'];
}

export interface LineColumn {
  transaction(tr: Transaction): void;
  // Measure again (scroll, resize, mode change).
  refresh(): void;
  destroy(): void;
}

// The line of the last entry at or before `head`.
export function caretLineAt(map: LineMap, head: number): number | null {
  if (map.length === 0) return null;
  let lo = 0;
  let hi = map.length - 1;
  if (map[0].pos > head) return map[0].line;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (map[mid].pos <= head) lo = mid;
    else hi = mid - 1;
  }
  return map[lo].line;
}

function defaultFrame(fn: () => void) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fn);
  else setTimeout(fn, 0);
}

export function createLineColumn(o: LineColumnOptions): LineColumn {
  const frame = o.frame ?? defaultFrame;
  let destroyed = false;
  let pending = false;
  const tracker = createLineTracker({
    doc: o.view.state.doc,
    diskText: o.diskText,
    onChange: () => refresh(),
    schedule: o.schedule,
  });

  function place(map: LineMap, from: number, to: number): PlacedLine[] {
    const out: PlacedLine[] = [];
    for (let i = from; i <= to; i++) {
      const y = o.rowY(map[i].pos);
      if (y !== null) out.push({ line: map[i].line, y });
    }
    return out;
  }

  // The first entry whose row is at or below `y` (rows go down the page
  // in document order).
  function firstBelow(map: LineMap, y: number): number {
    let lo = 0;
    let hi = map.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const my = o.rowY(map[mid].pos);
      if (my !== null && my < y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function measure() {
    pending = false;
    if (destroyed) return;
    const map = tracker.map();
    const caret = caretLineAt(map, o.view.state.selection.head);
    if (o.mode() === 'always') {
      const band = o.band();
      const from = firstBelow(map, band.top - BAND_MARGIN);
      let to = from - 1;
      while (to + 1 < map.length) {
        const y = o.rowY(map[to + 1].pos);
        if (y !== null && y > band.bottom + BAND_MARGIN) break;
        to++;
      }
      o.onLines(shownLines(place(map, from, to), caret, 'always'));
      return;
    }
    if (caret === null) {
      o.onLines([]);
      return;
    }
    // Lines never go down along the map: find the window's start by halving.
    let from = 0;
    let hi = map.length;
    while (from < hi) {
      const mid = (from + hi) >> 1;
      if (map[mid].line < caret - WINDOW) from = mid + 1;
      else hi = mid;
    }
    let to = from;
    while (to < map.length && map[to].line <= caret + WINDOW) to++;
    o.onLines(shownLines(place(map, from, to - 1), caret, 'cursor'));
  }

  function refresh() {
    if (pending || destroyed) return;
    pending = true;
    frame(measure);
  }

  return {
    transaction(tr) {
      if (destroyed) return;
      if (tr.docChanged) tracker.docChanged(tr.doc, tr.mapping);
      refresh();
    },
    refresh,
    destroy() {
      destroyed = true;
      tracker.destroy();
    },
  };
}
