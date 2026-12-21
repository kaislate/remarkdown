// Where on screen (viewport y) a line number for the entry at `pos` should
// sit: the middle of its row.
//
// Most entries are inside text, and the caret's own measure is the row. An
// entry just before a block (a code fence, a callout's `[!type]` line, a
// formula or front matter shown as one piece) has no row of text there:
// coordsAtPos gives the block's top edge, so the number is placed against
// what the block draws instead.

import type { EditorView } from 'prosemirror-view';

// A block this many text lines tall or less is one row: its number sits at
// its middle. A taller one gets the number beside its first line.
const ONE_ROW_LINES = 2;

function lineHeight(view: EditorView): number {
  const lh = parseFloat(getComputedStyle(view.dom).lineHeight);
  return Number.isFinite(lh) && lh > 0 ? lh : 24;
}

export function rowMiddle(view: EditorView, pos: number): number {
  const node = view.state.doc.nodeAt(pos);
  const dom = node?.isBlock ? view.nodeDOM(pos) : null;
  if (node && dom instanceof HTMLElement) {
    const r = dom.getBoundingClientRect();
    // A callout's `[!type]` line is its header row.
    const header = dom.querySelector('.callout-header');
    if (header) {
      const h = header.getBoundingClientRect();
      return (h.top + h.bottom) / 2;
    }
    // A code fence: in the space above the first line of code.
    if (node.type.name === 'code_block' && node.attrs.language !== 'mermaid') {
      const first = view.coordsAtPos(pos + 1, 1);
      if (first.top > r.top) return (r.top + first.top) / 2;
    }
    const lh = lineHeight(view);
    return r.height <= ONE_ROW_LINES * lh ? r.top + r.height / 2 : r.top + lh / 2;
  }
  const c = view.coordsAtPos(pos, 1);
  return (c.top + c.bottom) / 2;
}
